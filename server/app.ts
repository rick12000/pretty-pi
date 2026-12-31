import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  MAX_CONCURRENT_TABS,
  type AppSettings,
  type CreateSessionPayload,
  type ExtensionUiResponse,
  type SendMessagePayload,
  type ThinkingLevel,
} from "../shared/contracts.js";
import { detectHarnessCapabilities } from "./harness-capabilities.js";
import { initSse, matchPath, readJsonBody, sendJson, serveStaticFile } from "./http-utils.js";
import {
  getDefaultLocalModel,
  getIntegrationsOverview,
  listLocalModels,
} from "./local-models.js";
import { RuntimeError } from "./errors.js";
import { SessionRuntimeManager } from "./runtime/runtime-manager.js";
import {
  applySecurityHeaders,
  assertSafeDirectoryPath,
  isLocalRequestAllowed,
  isSafeRasterImageMimeType,
  setProjectTrustDecision,
} from "./security.js";
import { buildSessionDetail } from "./session-detail.js";
import {
  deleteSessionOnDisk,
  forkSessionOnDisk,
  invalidateSessionFileCache,
  listAllSessions,
  readSessionCwd,
  renameSessionOnDisk,
  resolveSessionFilePath,
  searchSessions,
} from "./sessions/session-files.js";
import {
  getAppSettings,
  getRecentWorkspaces,
  setSessionArchived,
  updateAppSettings,
} from "./settings-store.js";
import { listDirectories, searchWorkspaceFiles } from "./workspace-files.js";

export interface PrettyPiServerOptions {
  staticDir?: string;
  runtimeManager?: SessionRuntimeManager;
}

function resolveDefaultStaticDir(): string {
  // Support both source execution (`server/app.ts`) and compiled execution
  // (`dist-server/server/app.js`) regardless of the caller's process.cwd().
  const candidates = [
    path.resolve(import.meta.dirname, "..", "dist"),
    path.resolve(import.meta.dirname, "..", "..", "dist"),
    path.resolve(process.cwd(), "dist"),
  ];
  return candidates.find((dir) => fs.existsSync(dir)) ?? candidates[0];
}

interface TabStreamClient {
  setSession(sessionId: string | null): void;
  close(): void;
}

export function createPrettyPiServer(options: PrettyPiServerOptions = {}) {
  const runtime = options.runtimeManager ?? new SessionRuntimeManager();
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();
  const activeTabStreams = new Map<string, TabStreamClient>();

  const handleApi = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    const method = req.method ?? "GET";
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        host: "127.0.0.1",
        activeRuns: runtime.getActiveRunCount(),
        openTabs: activeTabStreams.size,
        maxTabs: MAX_CONCURRENT_TABS,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      if (activeTabStreams.size >= MAX_CONCURRENT_TABS) {
        sendJson(res, 429, {
          error: `You already have ${MAX_CONCURRENT_TABS} tabs of Pretty Pi open. Pretty Pi supports up to ${MAX_CONCURRENT_TABS} concurrent tabs. Please close an existing tab before opening a new one.`,
          code: "too_many_tabs",
          limit: MAX_CONCURRENT_TABS,
        });
        return;
      }

      const clientId = url.searchParams.get("clientId")?.trim() || randomUUID();
      const initialSessionId = url.searchParams.get("sessionId")?.trim() || null;

      // Replace a stale stream sharing the exact same clientId (e.g., quick reconnect)
      const prevClient = activeTabStreams.get(clientId);
      if (prevClient) {
        prevClient.close();
      }

      const sse = initSse(res);
      const unsubscribeGlobal = runtime.subscribeGlobal((event) => sse.send(event));
      let activeSessionId: string | null = null;
      let unsubscribeSession: (() => void) | null = null;
      let closed = false;

      const setSession = (nextSessionId: string | null) => {
        if (closed) return;
        const normalized = nextSessionId?.trim() || null;
        if (normalized === activeSessionId) return;
        unsubscribeSession?.();
        unsubscribeSession = null;
        activeSessionId = normalized;
        if (normalized) {
          unsubscribeSession = runtime.subscribeSession(
            normalized,
            (event) => sse.send({ type: "session_event", sessionId: normalized, event }),
            (err) => {
              if (activeSessionId === normalized) {
                sse.send({
                  type: "session_stream_error",
                  sessionId: normalized,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            },
          );
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribeSession?.();
        unsubscribeSession = null;
        unsubscribeGlobal();
        sse.close();
        if (activeTabStreams.get(clientId) === client) {
          activeTabStreams.delete(clientId);
        }
      };

      const client: TabStreamClient = { setSession, close };
      activeTabStreams.set(clientId, client);
      res.on("close", close);

      if (initialSessionId) {
        setSession(initialSessionId);
      }
      return;
    }

    if (method === "POST" && pathname === "/api/events/subscribe") {
      const body = await readJsonBody<{ clientId?: string; sessionId?: string | null }>(req);
      if (!body.clientId || typeof body.clientId !== "string") {
        throw new RuntimeError("clientId is required", 400);
      }
      if (body.sessionId !== undefined && body.sessionId !== null && typeof body.sessionId !== "string") {
        throw new RuntimeError("sessionId must be a string or null", 400);
      }
      const client = activeTabStreams.get(body.clientId);
      if (!client) {
        throw new RuntimeError("Event stream client not found", 404, "stream_not_found");
      }
      client.setSession(body.sessionId ?? null);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && pathname === "/api/models") {
      sendJson(res, 200, { models: listLocalModels(), defaultModel: getDefaultLocalModel() });
      return;
    }

    if (method === "GET" && pathname === "/api/settings") {
      sendJson(res, 200, {
        settings: getAppSettings(),
        recentWorkspaces: getRecentWorkspaces(),
        capabilities: detectHarnessCapabilities(),
      });
      return;
    }
    if (method === "PATCH" && pathname === "/api/settings") {
      const patch = await readJsonBody<Partial<AppSettings>>(req);
      sendJson(res, 200, { settings: updateAppSettings(patch) });
      return;
    }

    if (method === "GET" && pathname === "/api/integrations") {
      sendJson(res, 200, getIntegrationsOverview());
      return;
    }

    if (method === "POST" && pathname === "/api/trust") {
      const body = await readJsonBody<{ cwd?: string; trusted?: boolean }>(req);
      if (!body.cwd || typeof body.cwd !== "string" || typeof body.trusted !== "boolean") {
        throw new RuntimeError("cwd and trusted boolean are required", 400);
      }
      const safeCwd = assertSafeDirectoryPath(body.cwd);
      if (runtime.hasRunningSessionForCwd(safeCwd)) {
        throw new RuntimeError(
          "Stop active runs in this folder before changing its trust setting.",
          409,
          "session_running",
        );
      }
      const projectTrust = setProjectTrustDecision(safeCwd, body.trusted);
      await runtime.disposeSessionsForCwd(safeCwd);
      runtime.notifySessionsChanged("trust_changed");
      sendJson(res, 200, { projectTrust });
      return;
    }

    if (method === "GET" && pathname === "/api/directories") {
      sendJson(res, 200, listDirectories(url.searchParams.get("path") ?? undefined));
      return;
    }

    if (method === "GET" && pathname === "/api/sessions") {
      sendJson(res, 200, {
        sessions: await listAllSessions(
          (id) => runtime.getRuntimeStatus(id),
          runtime.getTransientSummaries(),
        ),
      });
      return;
    }
    if (method === "GET" && pathname === "/api/sessions/search") {
      sendJson(res, 200, { results: await searchSessions(url.searchParams.get("q") ?? "") });
      return;
    }
    if (method === "POST" && pathname === "/api/sessions") {
      const body = await readJsonBody<CreateSessionPayload>(req);
      if (body.cwd !== undefined && typeof body.cwd !== "string") {
        throw new RuntimeError("cwd must be a string", 400);
      }
      const cwd = body.cwd?.trim() || getAppSettings().defaultCwd;
      const live = await runtime.createNewSession({
        cwd,
        model: body.model,
        thinkingLevel: body.thinkingLevel,
        ephemeral: body.ephemeral === true,
        noWebAccess: body.noWebAccess !== false,
        noCommandGate: body.noCommandGate !== false,
      });
      const detail = await buildSessionDetail(runtime, live.id);
      sendJson(res, 201, { session: detail.session, detail });
      return;
    }

    let params = matchPath(pathname, "/api/sessions/:id");
    if (params) {
      const sessionId = params.id;
      if (method === "GET") {
        sendJson(res, 200, await buildSessionDetail(runtime, sessionId, url.searchParams.get("leafId")));
        return;
      }
      if (method === "PATCH") {
        const live = runtime.getLiveSession(sessionId);
        if (live?.ephemeral) {
          throw new RuntimeError("Anonymous sessions cannot be renamed or archived.", 409, "ephemeral_session");
        }
        const body = await readJsonBody<{ name?: string; archived?: boolean }>(req);
        if (body.name !== undefined) {
          if (typeof body.name !== "string" || !body.name.trim()) {
            throw new RuntimeError("Session name must be a non-empty string", 400);
          }
          if (live) {
            live.rename(body.name);
          } else {
            const filePath = resolveSessionFilePath(sessionId);
            if (!filePath) throw new RuntimeError("Session not found", 404);
            renameSessionOnDisk(filePath, body.name);
            runtime.notifySessionsChanged("rename", sessionId);
          }
        }
        if (typeof body.archived === "boolean") {
          setSessionArchived(sessionId, body.archived);
          runtime.notifySessionsChanged("archive", sessionId);
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === "DELETE") {
        const { wasEphemeral, filePath } = await runtime.prepareDeleteSession(sessionId);
        if (!wasEphemeral && filePath && fs.existsSync(filePath)) {
          deleteSessionOnDisk(sessionId, filePath);
        }
        if (!wasEphemeral) {
          runtime.notifySessionsChanged("delete", sessionId);
        }
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    params = matchPath(pathname, "/api/sessions/:id/messages");
    if (params && method === "POST") {
      const body = await readJsonBody<SendMessagePayload>(req);
      if (body.message !== undefined && typeof body.message !== "string") {
        throw new RuntimeError("message must be a string", 400);
      }
      if (body.behavior !== undefined && body.behavior !== "queue" && body.behavior !== "steer") {
        throw new RuntimeError("behavior must be 'queue' or 'steer'", 400);
      }
      if (body.images !== undefined && !Array.isArray(body.images)) {
        throw new RuntimeError("images must be an array", 400);
      }
      if (Array.isArray(body.images)) {
        if (body.images.length > 16) {
          throw new RuntimeError("Too many image attachments (max 16).", 400);
        }
        for (const img of body.images) {
          if (!img || !isSafeRasterImageMimeType(img.mimeType) || typeof img.data !== "string") {
            throw new RuntimeError(
              "Only PNG, JPEG, WebP, and GIF image attachments are allowed.",
              400,
              "invalid_image_type",
            );
          }
        }
      }
      const live = await runtime.ensureSession(params.id);
      const result = await live.submitMessage({
        message: body.message ?? "",
        images: body.images,
        behavior: body.behavior,
        requestId: body.requestId,
        checkConcurrency: () => runtime.checkConcurrencyAllowance(),
      });
      sendJson(res, 200, result);
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/queue/:queueId");
    if (params && method === "DELETE") {
      const live = runtime.getLiveSession(params.id);
      sendJson(res, 200, { queuedPrompts: live ? await live.removeQueuedPrompt(params.queueId) : [] });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/stop");
    if (params && method === "POST") {
      const live = runtime.getLiveSession(params.id);
      if (live) await live.stop();
      sendJson(res, 200, { ok: true });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/model");
    if (params && method === "POST") {
      const body = await readJsonBody<{ provider?: string; id?: string }>(req);
      if (!body.provider || !body.id) throw new RuntimeError("provider and id are required", 400);
      const live = await runtime.ensureSession(params.id);
      await live.setModel(body.provider, body.id);
      sendJson(res, 200, { model: live.getModel(), thinkingLevel: live.getThinkingLevel() });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/thinking");
    if (params && method === "POST") {
      const body = await readJsonBody<{ thinkingLevel?: ThinkingLevel }>(req);
      if (!body.thinkingLevel) throw new RuntimeError("thinkingLevel is required", 400);
      const live = await runtime.ensureSession(params.id);
      live.setThinkingLevel(body.thinkingLevel);
      sendJson(res, 200, { thinkingLevel: live.getThinkingLevel() });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/compact");
    if (params && method === "POST") {
      const body = await readJsonBody<{ customInstructions?: string }>(req);
      const live = await runtime.ensureSession(params.id);
      if (live.isRunning()) {
        throw new RuntimeError("Cannot compact while agent is running", 409);
      }
      void live.runCompaction(body.customInstructions).catch(() => {});
      sendJson(res, 200, { ok: true });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/navigate");
    if (params && method === "POST") {
      const body = await readJsonBody<{ targetId?: string }>(req);
      if (!body.targetId) throw new RuntimeError("targetId is required", 400);
      const live = await runtime.ensureSession(params.id);
      const nav = await live.navigateTree(body.targetId);
      sendJson(res, 200, { ...nav, detail: await buildSessionDetail(runtime, params.id) });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/fork");
    if (params && method === "POST") {
      const body = await readJsonBody<{ beforeEntryId?: string; atEntryId?: string; newName?: string }>(req);
      const live = runtime.getLiveSession(params.id);
      if (live?.ephemeral) {
        throw new RuntimeError("Anonymous sessions cannot be forked to disk.", 409, "ephemeral_session");
      }
      const sourceFilePath = live?.sessionFile || resolveSessionFilePath(params.id);
      if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
        throw new RuntimeError("Session has not been saved to disk yet; send a message before forking.", 409);
      }
      if (
        (body.beforeEntryId && body.beforeEntryId.startsWith("live-")) ||
        (body.atEntryId && body.atEntryId.startsWith("live-"))
      ) {
        throw new RuntimeError(
          "Message is still syncing to disk; wait a moment and try forking again.",
          409,
          "entry_not_persisted",
        );
      }
      const forked = forkSessionOnDisk({
        sourceFilePath,
        beforeEntryId: body.beforeEntryId || undefined,
        atEntryId: body.atEntryId || undefined,
        newName: body.newName,
      });
      invalidateSessionFileCache(forked.newSessionFile);
      runtime.notifySessionsChanged("fork", forked.newSessionId);
      sendJson(res, 201, {
        sessionId: forked.newSessionId,
        restoredPromptText: forked.restoredPromptText,
        detail: await buildSessionDetail(runtime, forked.newSessionId),
      });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/commands");
    if (params && method === "GET") {
      const live = await runtime.ensureSession(params.id);
      sendJson(res, 200, { commands: await live.getSlashCommands() });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/completions");
    if (params && method === "GET") {
      const live = await runtime.ensureSession(params.id);
      sendJson(res, 200, {
        items: await live.getArgumentCompletions(
          url.searchParams.get("command") ?? "",
          url.searchParams.get("prefix") ?? "",
        ),
      });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/files");
    if (params && method === "GET") {
      const live = runtime.getLiveSession(params.id);
      let cwd = live?.cwd ?? "";
      if (!cwd) {
        const filePath = resolveSessionFilePath(params.id);
        if (filePath) {
          cwd = readSessionCwd(filePath);
        }
      }
      sendJson(res, 200, { files: searchWorkspaceFiles(cwd, url.searchParams.get("q") ?? "") });
      return;
    }

    params = matchPath(pathname, "/api/sessions/:id/ui/response");
    if (params && method === "POST") {
      const body = await readJsonBody<ExtensionUiResponse>(req);
      if (typeof body.id !== "string" || !body.id) {
        throw new RuntimeError("id is required", 400);
      }
      const live = runtime.getLiveSession(params.id);
      sendJson(res, 200, { ok: live ? live.answerExtensionUi(body) : false });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/ui/input");
    if (params && method === "POST") {
      const body = await readJsonBody<{ id?: string; inputs?: string[] }>(req);
      if (!body.id || !Array.isArray(body.inputs)) {
        throw new RuntimeError("id and inputs[] are required", 400);
      }
      const live = runtime.getLiveSession(params.id);
      sendJson(res, 200, { ok: live ? live.sendCustomUiInput(body.id, body.inputs) : false });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/ui/resize");
    if (params && method === "POST") {
      const body = await readJsonBody<{ id?: string; columns?: number; rows?: number }>(req);
      const live = runtime.getLiveSession(params.id);
      if (live && body.id && typeof body.columns === "number") {
        live.resizeCustomUi(body.id, body.columns, body.rows);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: `Unknown API endpoint: ${method} ${pathname}` });
  };

  const server = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch {
      applySecurityHeaders(res, false);
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");

    if (!isLocalRequestAllowed(req, isApi)) {
      applySecurityHeaders(res, false);
      if (isApi) sendJson(res, 403, { error: "Forbidden: localhost same-origin requests only" });
      else {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden: localhost requests only");
      }
      return;
    }

    if (isApi) {
      applySecurityHeaders(res, false);
      try {
        await handleApi(req, res, url);
      } catch (err) {
        if (res.headersSent) {
          res.end();
          return;
        }
        if (err instanceof RuntimeError) {
          sendJson(res, err.statusCode, { error: err.message, code: err.code });
        } else {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    serveStaticFile(res, staticDir, url.pathname);
  });

  // Disable Node's default 5-minute requestTimeout so long-lived SSE streams
  // and slow local inference turns are never forcibly terminated mid-stream.
  server.requestTimeout = 0;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const close = async () => {
    for (const client of [...activeTabStreams.values()]) client.close();
    activeTabStreams.clear();
    await runtime.shutdownAll();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
  };

  return { server, runtime, close };
}
