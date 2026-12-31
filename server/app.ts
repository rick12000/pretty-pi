import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type {
  AppSettings,
  CreateSessionPayload,
  ExtensionUiResponse,
  SendMessagePayload,
  SessionDetailResponse,
  ThinkingLevel,
} from "../shared/contracts.js";
import { detectHarnessCapabilities } from "./harness-capabilities.js";
import {
  getDefaultLocalModel,
  getIntegrationsOverview,
  listLocalModels,
} from "./local-models.js";
import {
  applySecurityHeaders,
  getProjectTrustInfo,
  isExistingPathWithinRoots,
  isLocalRequestAllowed,
  isSafeRasterImageMimeType,
  setProjectTrustDecision,
} from "./security.js";
import { RuntimeError, SessionRuntimeManager } from "./session-runtime.js";
import {
  buildSessionTranscript,
  deleteSessionOnDisk,
  forkSessionOnDisk,
  getIdleRuntime,
  invalidateSessionFileCache,
  listAllSessions,
  parseTodoStateFromBranch,
  readNoCommandGateFlag,
  readNoWebAccessFlag,
  readSingleSessionSummary,
  renameSessionOnDisk,
  resolveSessionFilePath,
  searchSessions,
} from "./session-store.js";
import {
  getAppSettings,
  getRecentWorkspaces,
  setSessionArchived,
  updateAppSettings,
} from "./settings-store.js";
import { listDirectories, searchWorkspaceFiles } from "./workspace-files.js";

const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB for image attachments
const SSE_HEARTBEAT_MS = 20_000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new RuntimeError("Request body too large", 413);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RuntimeError("Invalid JSON request body", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RuntimeError("Request body must be a JSON object", 400);
  }
  return parsed as T;
}

function initSse(res: ServerResponse): {
  send: (data: unknown) => void;
  close: () => void;
} {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");

  const heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      // client closed
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();

  return {
    send: (data: unknown) => {
      try {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch {
        // client closed
      }
    },
    close: () => {
      clearInterval(heartbeat);
      try {
        res.end();
      } catch {
        // ignore
      }
    },
  };
}

function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pParts = pathname.split("/").filter(Boolean);
  const tParts = pattern.split("/").filter(Boolean);
  if (pParts.length !== tParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < tParts.length; i++) {
    if (tParts[i].startsWith(":")) {
      params[tParts[i].slice(1)] = decodeURIComponent(pParts[i]);
    } else if (tParts[i] !== pParts[i]) {
      return null;
    }
  }
  return params;
}

export interface PrettyPiServerOptions {
  staticDir?: string;
  runtimeManager?: SessionRuntimeManager;
}

export function createPrettyPiServer(options: PrettyPiServerOptions = {}) {
  const runtime = options.runtimeManager ?? new SessionRuntimeManager();
  const staticDir = options.staticDir ?? path.resolve(process.cwd(), "dist");
  const activeSseClosers = new Set<() => void>();

  const buildSessionDetail = async (
    sessionId: string,
    requestedLeafId?: string | null,
  ): Promise<SessionDetailResponse> => {
    const live = runtime.getLiveSession(sessionId);
    const staleOnDisk = live ? live.hasExternalDiskChange() : false;
    let manager: SessionManager;
    let filePath = "";

    if (live && !staleOnDisk) {
      manager = live.session.sessionManager;
      filePath = live.sessionFile;
    } else {
      const resolved = live?.sessionFile || resolveSessionFilePath(sessionId);
      if (!resolved) throw new RuntimeError(`Session "${sessionId}" not found`, 404);
      filePath = resolved;
      invalidateSessionFileCache(resolved);
      manager = SessionManager.open(resolved, path.dirname(resolved));
      if (live && staleOnDisk) {
        // Trigger background reload of the stale idle LiveSession so widgets & SSE catch up too
        void runtime.reloadExternalSession(sessionId).catch(() => {});
      }
    }

    const liveSnapshot = live && !staleOnDisk ? live.getSnapshot() : null;
    let transcriptMessages = liveSnapshot?.messages ?? [];
    let transcriptLeafId = liveSnapshot?.leafId ?? null;
    let transcriptModel = liveSnapshot?.model ?? null;
    let transcriptThinking = liveSnapshot?.thinkingLevel ?? "low";
    let todos = liveSnapshot?.todos ?? null;

    if (!liveSnapshot) {
      const transcript = buildSessionTranscript(
        manager,
        requestedLeafId,
        live?.getRoundDurationsMap(),
      );
      transcriptMessages = transcript.messages;
      transcriptLeafId = transcript.leafId;
      transcriptModel = transcript.model;
      transcriptThinking = transcript.thinkingLevel;
      todos = parseTodoStateFromBranch(manager, requestedLeafId);
    } else if (requestedLeafId && requestedLeafId !== liveSnapshot.leafId) {
      const transcript = buildSessionTranscript(
        manager,
        requestedLeafId,
        live?.getRoundDurationsMap(),
      );
      transcriptMessages = transcript.messages;
      transcriptLeafId = transcript.leafId;
      todos = parseTodoStateFromBranch(manager, requestedLeafId);
    }

    const liveStatus = runtime.getRuntimeStatus(sessionId);
    const isEphemeral = Boolean(live?.ephemeral);
    const noWebAccess = live && !staleOnDisk ? live.noWebAccess : readNoWebAccessFlag(manager);
    const noCommandGate = live && !staleOnDisk ? live.noCommandGate : readNoCommandGateFlag(manager);
    const summary =
      !isEphemeral && filePath ? readSingleSessionSummary(sessionId, filePath, liveStatus) : null;
    const header = manager.getHeader();
    const cwd = header?.cwd ?? live?.cwd ?? "";
    const fallbackSummary = summary ?? {
      id: sessionId,
      path: isEphemeral ? "" : filePath,
      cwd,
      projectName: path.basename(cwd.replace(/[\\/]+$/, "")) || cwd || "Workspace",
      name: manager.getSessionName(),
      title: isEphemeral ? "Anonymous Chat" : manager.getSessionName() || "New conversation",
      created: header?.timestamp ?? new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount: transcriptMessages.length,
      firstMessage: "(no messages)",
      archived: false,
      ...(isEphemeral ? { ephemeral: true } : {}),
      runtime: liveStatus,
    };

    const snapshot =
      liveSnapshot ?? {
        sessionId,
        ...(noWebAccess ? { noWebAccess: true } : {}),
        ...(noCommandGate ? { noCommandGate: true } : {}),
        runtime: getIdleRuntime(),
        streamingMessage: null,
        activeTools: [],
        queuedPrompts: [],
        pendingUiRequest: null,
        extensionWidgets: [],
        extensionHeader: null,
        todos,
        notices: [],
        model: transcriptModel,
        thinkingLevel: transcriptThinking,
        contextUsage: null,
      };

    const defModel = getDefaultLocalModel();
    const effectiveModel =
      (live && !staleOnDisk ? live.getModel() : null) ??
      transcriptModel ??
      (defModel ? { provider: defModel.provider, id: defModel.id } : null);
    const effectiveThinking =
      (live && !staleOnDisk ? live.getThinkingLevel() : null) ?? transcriptThinking;

    return {
      session: fallbackSummary,
      ...(isEphemeral ? { ephemeral: true } : {}),
      ...(noWebAccess ? { noWebAccess: true } : {}),
      ...(noCommandGate ? { noCommandGate: true } : {}),
      messages: transcriptMessages,
      leafId: transcriptLeafId,
      model: effectiveModel,
      thinkingLevel: effectiveThinking,
      contextUsage: snapshot.contextUsage,
      todos,
      projectTrust: getProjectTrustInfo(cwd),
      runtimeSnapshot: snapshot,
    };
  };

  const handleApi = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    const method = req.method ?? "GET";
    const pathname = url.pathname;

    // 1. Health
    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        host: "127.0.0.1",
        activeRuns: runtime.getActiveRunCount(),
      });
      return;
    }

    // 2. Global SSE stream for multi-tab / multi-browser sync
    if (method === "GET" && pathname === "/api/events") {
      const sse = initSse(res);
      const unsubscribe = runtime.subscribeGlobal((event) => sse.send(event));
      const cleanup = () => {
        unsubscribe();
        sse.close();
        activeSseClosers.delete(cleanup);
      };
      activeSseClosers.add(cleanup);
      res.on("close", cleanup);
      return;
    }

    // 3. Local models (synchronous local read from ~/.pi/agent/models.json)
    if (method === "GET" && pathname === "/api/models") {
      const models = listLocalModels();
      const defaultModel = getDefaultLocalModel();
      sendJson(res, 200, { models, defaultModel });
      return;
    }

    // 4. Settings (+ detected optional harness capabilities in one round trip)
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
      const settings = updateAppSettings(patch);
      sendJson(res, 200, { settings });
      return;
    }

    // 5. Integrations overview
    if (method === "GET" && pathname === "/api/integrations") {
      sendJson(res, 200, getIntegrationsOverview());
      return;
    }

    // 6. Workspace trust
    if (method === "POST" && pathname === "/api/trust") {
      const body = await readJsonBody<{ cwd?: string; trusted?: boolean }>(req);
      if (!body.cwd || typeof body.trusted !== "boolean") {
        throw new RuntimeError("cwd and trusted boolean are required", 400);
      }
      const projectTrust = setProjectTrustDecision(body.cwd, body.trusted);
      await runtime.disposeSessionsForCwd(body.cwd);
      runtime.notifySessionsChanged("trust_changed");
      sendJson(res, 200, { projectTrust });
      return;
    }

    // 7. Directory browser
    if (method === "GET" && pathname === "/api/directories") {
      const requested = url.searchParams.get("path") ?? undefined;
      sendJson(res, 200, listDirectories(requested));
      return;
    }

    // 8. List / search / create sessions
    if (method === "GET" && pathname === "/api/sessions") {
      const sessions = listAllSessions(
        (id) => runtime.getRuntimeStatus(id),
        runtime.getTransientSummaries(),
      );
      sendJson(res, 200, { sessions });
      return;
    }
    if (method === "GET" && pathname === "/api/sessions/search") {
      const q = url.searchParams.get("q") ?? "";
      sendJson(res, 200, { results: searchSessions(q) });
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
      const detail = await buildSessionDetail(live.id);
      sendJson(res, 201, { session: detail.session, detail });
      return;
    }

    // 9. Per-session routes
    let params = matchPath(pathname, "/api/sessions/:id");
    if (params) {
      const sessionId = params.id;
      if (method === "GET") {
        const leafId = url.searchParams.get("leafId");
        const detail = await buildSessionDetail(sessionId, leafId);
        sendJson(res, 200, detail);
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
        const live = runtime.getLiveSession(sessionId);
        const wasEphemeral = Boolean(live?.ephemeral);
        const filePath = !wasEphemeral ? (live?.sessionFile || resolveSessionFilePath(sessionId)) : "";
        if (live) {
          await live.stop();
          await runtime.disposeSession(sessionId);
        }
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

    // Session SSE stream — send 200 headers immediately (never block EventSource on
    // cold extension loading) and subscribe via SessionRuntimeManager so external
    // disk reloads (e.g. terminal CLI writes) seamlessly push updated snapshots.
    params = matchPath(pathname, "/api/sessions/:id/events");
    if (params && method === "GET") {
      const sse = initSse(res);
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        unsubscribe = null;
        sse.close();
        activeSseClosers.delete(cleanup);
      };
      activeSseClosers.add(cleanup);
      res.on("close", cleanup);

      unsubscribe = runtime.subscribeSession(
        params.id,
        (event) => sse.send(event),
        () => cleanup(),
      );
      return;
    }

    // Send message (prompt / steer / follow-up)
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

    // Remove queued / steered message
    params = matchPath(pathname, "/api/sessions/:id/queue/:queueId");
    if (params && method === "DELETE") {
      const live = runtime.getLiveSession(params.id);
      if (!live) {
        sendJson(res, 200, { queuedPrompts: [] });
        return;
      }
      const queuedPrompts = await live.removeQueuedPrompt(params.queueId);
      sendJson(res, 200, { queuedPrompts });
      return;
    }

    // Stop active execution
    params = matchPath(pathname, "/api/sessions/:id/stop");
    if (params && method === "POST") {
      const live = runtime.getLiveSession(params.id);
      if (live) {
        await live.stop();
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // Set model
    params = matchPath(pathname, "/api/sessions/:id/model");
    if (params && method === "POST") {
      const body = await readJsonBody<{ provider?: string; id?: string }>(req);
      if (!body.provider || !body.id) throw new RuntimeError("provider and id are required", 400);
      const live = await runtime.ensureSession(params.id);
      await live.setModel(body.provider, body.id);
      sendJson(res, 200, { model: live.getModel(), thinkingLevel: live.getThinkingLevel() });
      return;
    }

    // Set thinking level
    params = matchPath(pathname, "/api/sessions/:id/thinking");
    if (params && method === "POST") {
      const body = await readJsonBody<{ thinkingLevel?: ThinkingLevel }>(req);
      if (!body.thinkingLevel) throw new RuntimeError("thinkingLevel is required", 400);
      const live = await runtime.ensureSession(params.id);
      live.setThinkingLevel(body.thinkingLevel);
      sendJson(res, 200, { thinkingLevel: live.getThinkingLevel() });
      return;
    }

    // Compact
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

    // Navigate in-session branch tree (also used for Edit & Resubmit)
    params = matchPath(pathname, "/api/sessions/:id/navigate");
    if (params && method === "POST") {
      const body = await readJsonBody<{ targetId?: string }>(req);
      if (!body.targetId) throw new RuntimeError("targetId is required", 400);
      const live = await runtime.ensureSession(params.id);
      const nav = await live.navigateTree(body.targetId);
      const detail = await buildSessionDetail(params.id);
      sendJson(res, 200, { ...nav, detail });
      return;
    }

    // Fork into a new standalone session file without mutating source
    params = matchPath(pathname, "/api/sessions/:id/fork");
    if (params && method === "POST") {
      const body = await readJsonBody<{
        beforeEntryId?: string;
        atEntryId?: string;
        newName?: string;
      }>(req);
      const live = runtime.getLiveSession(params.id);
      if (live?.ephemeral) {
        throw new RuntimeError("Anonymous sessions cannot be forked to disk.", 409, "ephemeral_session");
      }
      const sourceFilePath = live?.sessionFile || resolveSessionFilePath(params.id);
      if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
        throw new RuntimeError("Session has not been saved to disk yet; send a message before forking.", 409);
      }
      const safeAtEntryId =
        body.atEntryId && !body.atEntryId.startsWith("live-") ? body.atEntryId : undefined;
      const safeBeforeEntryId =
        body.beforeEntryId && !body.beforeEntryId.startsWith("live-")
          ? body.beforeEntryId
          : undefined;
      const forked = forkSessionOnDisk({
        sourceFilePath,
        beforeEntryId: safeBeforeEntryId,
        atEntryId: safeAtEntryId,
        newName: body.newName,
      });
      invalidateSessionFileCache(forked.newSessionFile);
      runtime.notifySessionsChanged("fork", forked.newSessionId);
      const detail = await buildSessionDetail(forked.newSessionId);
      sendJson(res, 201, {
        sessionId: forked.newSessionId,
        restoredPromptText: forked.restoredPromptText,
        detail,
      });
      return;
    }

    // Slash commands & argument completions
    params = matchPath(pathname, "/api/sessions/:id/commands");
    if (params && method === "GET") {
      const live = await runtime.ensureSession(params.id);
      const commands = await live.getSlashCommands();
      sendJson(res, 200, { commands });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/completions");
    if (params && method === "GET") {
      const command = url.searchParams.get("command") ?? "";
      const prefix = url.searchParams.get("prefix") ?? "";
      const live = await runtime.ensureSession(params.id);
      const items = await live.getArgumentCompletions(command, prefix);
      sendJson(res, 200, { items });
      return;
    }

    // Workspace file search for @ mentions
    params = matchPath(pathname, "/api/sessions/:id/files");
    if (params && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const live = runtime.getLiveSession(params.id);
      let cwd = live?.cwd ?? "";
      if (!cwd) {
        const filePath = resolveSessionFilePath(params.id);
        if (filePath) {
          cwd = SessionManager.open(filePath, path.dirname(filePath)).getCwd();
        }
      }
      sendJson(res, 200, { files: searchWorkspaceFiles(cwd, q) });
      return;
    }

    // Extension UI responses, custom UI keyboard inputs, and resize
    params = matchPath(pathname, "/api/sessions/:id/ui/response");
    if (params && method === "POST") {
      const body = await readJsonBody<ExtensionUiResponse>(req);
      if (typeof body.id !== "string" || !body.id) {
        throw new RuntimeError("id is required", 400);
      }
      const live = runtime.getLiveSession(params.id);
      const ok = live ? live.answerExtensionUi(body) : false;
      sendJson(res, 200, { ok });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/ui/input");
    if (params && method === "POST") {
      const body = await readJsonBody<{ id?: string; inputs?: string[] }>(req);
      if (!body.id || !Array.isArray(body.inputs)) {
        throw new RuntimeError("id and inputs[] are required", 400);
      }
      const live = runtime.getLiveSession(params.id);
      const ok = live ? live.sendCustomUiInput(body.id, body.inputs) : false;
      sendJson(res, 200, { ok });
      return;
    }
    params = matchPath(pathname, "/api/sessions/:id/ui/resize");
    if (params && method === "POST") {
      const body = await readJsonBody<{
        id?: string;
        columns?: number;
        rows?: number;
      }>(req);
      const live = runtime.getLiveSession(params.id);
      if (live && body.id && typeof body.columns === "number") {
        live.resizeCustomUi(body.id, body.columns, body.rows);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: `Unknown API endpoint: ${method} ${pathname}` });
  };

  const serveStatic = (res: ServerResponse, pathname: string): void => {
    if (!fs.existsSync(staticDir)) {
      applySecurityHeaders(res, true);
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Pretty Pi backend is running. Run the Vite dev client or `npm run build` first.");
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      applySecurityHeaders(res, false);
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    const safeRel = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
    const candidate = path.resolve(staticDir, safeRel);
    const hasExistingAsset = isExistingPathWithinRoots(candidate, [staticDir]);
    let isCandidateFile = false;
    if (hasExistingAsset) {
      try {
        isCandidateFile = fs.statSync(candidate).isFile();
      } catch {
        isCandidateFile = false;
      }
    }
    if (!isCandidateFile && path.extname(safeRel)) {
      applySecurityHeaders(res, false);
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const filePath = isCandidateFile ? candidate : path.join(staticDir, "index.html");

    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === ".html";
    applySecurityHeaders(res, isHtml);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Cache-Control": isHtml ? "no-cache" : "public, max-age=31536000, immutable",
    });
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  };

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? "/";
    let url: URL;
    try {
      url = new URL(rawUrl, `http://${req.headers.host || "127.0.0.1"}`);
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
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { error: message });
        }
      }
      return;
    }

    serveStatic(res, url.pathname);
  });

  // Disable Node's default 5-minute requestTimeout so long-lived SSE streams
  // and slow local inference turns are never forcibly terminated mid-stream.
  server.requestTimeout = 0;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const close = async () => {
    for (const closer of [...activeSseClosers]) closer();
    activeSseClosers.clear();
    await runtime.shutdownAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { server, runtime, close };
}
