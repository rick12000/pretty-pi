import fs from "node:fs";
import path from "node:path";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir,
  initTheme,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  GlobalStreamEvent,
  SessionRuntimeStatus,
  SessionStreamSnapshot,
  SessionSummary,
  ThinkingLevel,
} from "../../shared/contracts.js";
import { THINKING_LEVELS } from "../../shared/contracts.js";
import {
  buildWebAccessOverrides,
  createCommandGateExtensionsOverride,
  detectHarnessCapabilities,
} from "../harness-capabilities.js";
import { ensurePiHttpDispatcher } from "../http-dispatcher.js";
import {
  assertLoopbackModel,
  getDefaultLocalModel,
  isAllowedLocalModel,
} from "../local-models.js";
import {
  assertSafeDirectoryPath,
  getProjectTrustInfo,
  projectTrustReloadOptions,
} from "../security.js";
import {
  invalidateSessionFileCache,
  NO_COMMAND_GATE_CUSTOM_TYPE,
  NO_WEB_ACCESS_CUSTOM_TYPE,
  readNoCommandGateFlag,
  readNoWebAccessFlag,
  resolveSessionFilePath,
  writeUnflushedSession,
} from "../sessions/session-files.js";
import { parseTodoStateFromBranch } from "../sessions/todo-state.js";
import { buildSessionTranscript } from "../sessions/transcript.js";
import { getAppSettings, recordRecentWorkspace } from "../settings-store.js";
import { RuntimeError } from "../errors.js";
import { LiveSession, type SessionListener } from "./live-session.js";

export type GlobalListener = (event: GlobalStreamEvent) => void;

export class SessionRuntimeManager {
  private liveSessions = new Map<string, LiveSession>();
  private startLocks = new Map<string, Promise<LiveSession>>();
  private reloadLocks = new Map<string, Promise<LiveSession>>();
  private sessionSubscribers = new Map<
    string,
    Map<SessionListener, { unsub: () => void; onDisconnect?: (err?: unknown) => void }>
  >();
  private reloadingIds = new Set<string>();
  private globalListeners = new Set<GlobalListener>();

  private closeSubscribers(sessionId: string, err?: unknown): void {
    const subs = this.sessionSubscribers.get(sessionId);
    if (!subs) return;
    const entries = [...subs.entries()];
    this.sessionSubscribers.delete(sessionId);
    for (const [, entry] of entries) {
      try {
        entry.unsub();
      } catch {
        // ignore
      }
      try {
        entry.onDisconnect?.(err);
      } catch {
        // ignore
      }
    }
  }

  getLiveSession(sessionId: string): LiveSession | undefined {
    const live = this.liveSessions.get(sessionId);
    if (!live?.isAlive()) return undefined;
    if (live.isDeletedOnDisk() && !live.isRunning()) {
      void live.dispose();
      return undefined;
    }
    return live;
  }

  getRuntimeStatus(sessionId: string): SessionRuntimeStatus {
    const live = this.getLiveSession(sessionId);
    if (!live) {
      return {
        state: "idle",
        startedAt: null,
        queuedSteeringCount: 0,
        queuedFollowUpCount: 0,
      };
    }
    return live.getRuntimeStatus();
  }

  getAllRuntimeStatuses(): Record<string, SessionRuntimeStatus> {
    const map: Record<string, SessionRuntimeStatus> = {};
    for (const [id, live] of this.liveSessions) {
      if (!live.isAlive() || live.ephemeral) continue;
      const status = live.getRuntimeStatus();
      if (status.state !== "idle" || status.queuedSteeringCount > 0 || status.queuedFollowUpCount > 0) {
        map[id] = status;
      }
    }
    return map;
  }

  getTransientSummaries(): SessionSummary[] {
    const items: SessionSummary[] = [];
    for (const live of [...this.liveSessions.values()]) {
      if (!live.isAlive() || live.ephemeral) continue;
      if (live.isDeletedOnDisk() && !live.isRunning()) {
        void live.dispose();
        continue;
      }
      const summary = live.getTransientSummary();
      if (summary) items.push(summary);
    }
    return items;
  }

  getActiveRunCount(): number {
    let count = 0;
    for (const live of this.liveSessions.values()) {
      if (live.isAlive() && live.isRunning()) count++;
    }
    return count;
  }

  checkConcurrencyAllowance(): void {
    const maxRuns = getAppSettings().maxConcurrentRuns;
    if (maxRuns > 0 && this.getActiveRunCount() >= maxRuns) {
      throw new RuntimeError(
        `Maximum concurrent runs (${maxRuns}) reached for the local model server. Wait for an active run to finish or raise the limit in Settings.`,
        429,
        "concurrency_limit",
      );
    }
  }

  subscribeGlobal(listener: GlobalListener): () => void {
    this.globalListeners.add(listener);
    try {
      listener({
        type: "init",
        runtimes: this.getAllRuntimeStatuses(),
      });
    } catch {
      // ignore
    }
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  notifySessionsChanged(reason: string, sessionId?: string): void {
    this.emitGlobal({ type: "sessions_changed", reason, sessionId });
  }

  private emitGlobal(event: GlobalStreamEvent): void {
    for (const listener of [...this.globalListeners]) {
      try {
        listener(event);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Waits for any in-flight boot, reload, or disposal of `sessionId` to settle
   * so two AgentSession instances can never own the same JSONL file at once.
   */
  async awaitSessionSettled(sessionId: string): Promise<void> {
    for (;;) {
      const start = this.startLocks.get(sessionId);
      if (start) {
        await start.catch(() => {});
        continue;
      }
      const reload = this.reloadLocks.get(sessionId);
      if (reload) {
        await reload.catch(() => {});
        continue;
      }
      const existing = this.liveSessions.get(sessionId);
      if (existing && !existing.isAlive()) {
        await existing.dispose().catch(() => {});
        continue;
      }
      return;
    }
  }

  async ensureSession(sessionId: string): Promise<LiveSession> {
    await this.awaitSessionSettled(sessionId);

    const existing = this.getLiveSession(sessionId);
    if (existing) {
      if (!existing.hasExternalDiskChange()) return existing;
      return this.reloadExternalSession(sessionId);
    }

    const filePath = resolveSessionFilePath(sessionId);
    if (!filePath) {
      throw new RuntimeError(`Session ${sessionId} not found`, 404);
    }

    const promise = this.bootSession({ sessionFile: filePath }).finally(() => {
      this.startLocks.delete(sessionId);
    });
    this.startLocks.set(sessionId, promise);
    return promise;
  }

  /**
   * Subscribes an SSE client to a session across live reloads (e.g. when an
   * external `pi` terminal process appends to the `.jsonl` file on disk).
   */
  subscribeSession(
    sessionId: string,
    listener: SessionListener,
    onError?: (err: unknown) => void,
  ): () => void {
    let subs = this.sessionSubscribers.get(sessionId);
    if (!subs) {
      subs = new Map();
      this.sessionSubscribers.set(sessionId, subs);
    }
    let closed = false;
    subs.set(listener, { unsub: () => {}, onDisconnect: onError });

    void this.ensureSession(sessionId)
      .then((live) => {
        if (closed) return;
        const currentSubs = this.sessionSubscribers.get(sessionId);
        const entry = currentSubs?.get(listener);
        if (!currentSubs || !entry) return;
        entry.unsub = live.subscribe(listener);
      })
      .catch((err) => {
        if (!closed) {
          const currentSubs = this.sessionSubscribers.get(sessionId);
          currentSubs?.delete(listener);
          if (currentSubs && currentSubs.size === 0) this.sessionSubscribers.delete(sessionId);
          onError?.(err);
        }
      });

    return () => {
      if (closed) return;
      closed = true;
      const currentSubs = this.sessionSubscribers.get(sessionId);
      if (!currentSubs) return;
      const entry = currentSubs.get(listener);
      currentSubs.delete(listener);
      if (currentSubs.size === 0) this.sessionSubscribers.delete(sessionId);
      entry?.unsub();
    };
  }

  /**
   * Reloads an idle session whose `.jsonl` file was modified externally (e.g. by
   * the Pi terminal CLI), updating both transcript and extension widgets (such as
   * `rpiv-todo`) and re-attaching all connected SSE subscribers seamlessly.
   */
  async reloadExternalSession(sessionId: string): Promise<LiveSession> {
    const existingReload = this.reloadLocks.get(sessionId);
    if (existingReload) return existingReload;

    const promise = (async () => {
      const oldLive = this.liveSessions.get(sessionId);
      if (oldLive && (oldLive.ephemeral || oldLive.isRunning())) return oldLive;

      const filePath = oldLive?.sessionFile || resolveSessionFilePath(sessionId);
      if (!filePath || !fs.existsSync(filePath)) {
        if (oldLive) return oldLive;
        throw new RuntimeError(`Session ${sessionId} not found`, 404);
      }

      invalidateSessionFileCache(filePath);

      // Push an immediate fast transcript refresh to active tabs while full
      // extension re-hydration boots in parallel.
      const subs = this.sessionSubscribers.get(sessionId);
      if (subs && subs.size > 0) {
        try {
          const quickMgr = SessionManager.open(filePath, path.dirname(filePath));
          const quickTranscript = buildSessionTranscript(quickMgr);
          const quickTodos = parseTodoStateFromBranch(quickMgr);
          const baseSnap = oldLive?.getSnapshot();
          if (baseSnap) {
            const quickSnap: SessionStreamSnapshot = {
              ...baseSnap,
              messages: quickTranscript.messages,
              leafId: quickTranscript.leafId,
              model: quickTranscript.model ?? baseSnap.model,
              thinkingLevel: quickTranscript.thinkingLevel,
              todos: quickTodos,
            };
            for (const listener of [...subs.keys()]) {
              try {
                listener({ type: "snapshot", snapshot: quickSnap });
              } catch {
                // ignore broken client
              }
            }
          }
        } catch {
          // ignore transient partial JSONL line while terminal writes
        }
      }

      // Mark reloading so onDisposeSelf keeps subscriber entries alive for re-attachment
      this.reloadingIds.add(sessionId);
      try {
        if (oldLive) {
          if (subs) {
            for (const entry of [...subs.values()]) {
              entry.unsub();
              entry.unsub = () => {};
            }
          }
          await oldLive.dispose();
        }

        const fresh = await this.bootSession({ sessionFile: filePath });
        await fresh.waitForExtensions();

        // Re-attach all still-connected SSE listeners to the fresh session (emits fresh snapshot)
        const activeSubs = this.sessionSubscribers.get(sessionId);
        if (activeSubs) {
          for (const [listener, entry] of [...activeSubs.entries()]) {
            entry.unsub();
            entry.unsub = fresh.subscribe(listener);
          }
        }

        this.notifySessionsChanged("external_disk_sync", sessionId);
        return fresh;
      } catch (err) {
        // Close stranded SSE clients so EventSource reconnects cleanly instead of hanging dead
        this.closeSubscribers(sessionId, err);
        throw err;
      } finally {
        this.reloadingIds.delete(sessionId);
      }
    })().finally(() => {
      this.reloadLocks.delete(sessionId);
    });

    this.reloadLocks.set(sessionId, promise);
    return promise;
  }

  async createNewSession(options: {
    cwd: string;
    model?: { provider: string; id: string };
    thinkingLevel?: ThinkingLevel;
    ephemeral?: boolean;
    noWebAccess?: boolean;
    noCommandGate?: boolean;
  }): Promise<LiveSession> {
    const cwd = assertSafeDirectoryPath(options.cwd);
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new RuntimeError(`Directory does not exist: ${cwd}`, 400);
    }
    if (options.model && !isAllowedLocalModel(options.model.provider, options.model.id)) {
      throw new RuntimeError(
        `Model "${options.model.provider}/${options.model.id}" is not an allowed local loopback model.`,
        403,
      );
    }
    const ephemeral = options.ephemeral === true;
    const noWebAccess = options.noWebAccess !== false;
    const noCommandGate = options.noCommandGate !== false;
    if (!ephemeral) {
      recordRecentWorkspace(cwd);
    }
    const live = await this.bootSession({
      cwd,
      initialModel: options.model,
      thinkingLevel: options.thinkingLevel,
      ephemeral,
      noWebAccess,
      noCommandGate,
    });
    if (!ephemeral) {
      this.notifySessionsChanged("created", live.id);
    }
    return live;
  }

  async disposeSession(sessionId: string): Promise<void> {
    await this.awaitSessionSettled(sessionId);
    const live = this.liveSessions.get(sessionId);
    if (live) {
      await live.dispose();
    }
  }

  /**
   * Stops and disposes any live/booting/reloading session for `sessionId` and
   * returns the persisted file path (if non-ephemeral) for deletion.
   */
  async prepareDeleteSession(sessionId: string): Promise<{ wasEphemeral: boolean; filePath: string }> {
    await this.awaitSessionSettled(sessionId);
    const live = this.liveSessions.get(sessionId);
    const wasEphemeral = Boolean(live?.ephemeral);
    const filePath = !wasEphemeral ? (live?.sessionFile || resolveSessionFilePath(sessionId) || "") : "";
    if (live) {
      await live.stop();
      await live.dispose();
    }
    return { wasEphemeral, filePath };
  }

  hasRunningSessionForCwd(cwd: string): boolean {
    const target = path.resolve(cwd).toLowerCase();
    for (const s of this.liveSessions.values()) {
      if (s.isAlive() && s.isRunning() && path.resolve(s.cwd).toLowerCase() === target) {
        return true;
      }
    }
    return false;
  }

  async disposeSessionsForCwd(cwd: string): Promise<void> {
    const target = path.resolve(cwd).toLowerCase();
    const matches = [...this.liveSessions.values()].filter(
      (s) => s.isAlive() && !s.isRunning() && path.resolve(s.cwd).toLowerCase() === target,
    );
    await Promise.all(matches.map((s) => s.dispose()));
  }

  async shutdownAll(): Promise<void> {
    await Promise.allSettled([...this.liveSessions.values()].map((s) => s.dispose()));
    this.liveSessions.clear();
  }

  private async bootSession(options: {
    sessionFile?: string;
    cwd?: string;
    initialModel?: { provider: string; id: string };
    thinkingLevel?: ThinkingLevel;
    ephemeral?: boolean;
    noWebAccess?: boolean;
    noCommandGate?: boolean;
  }): Promise<LiveSession> {
    initTheme();
    await ensurePiHttpDispatcher();

    const agentDir = getAgentDir();
    const capabilities = detectHarnessCapabilities(agentDir);
    let sessionManager: SessionManager;

    if (options.sessionFile) {
      sessionManager = SessionManager.open(options.sessionFile, path.dirname(options.sessionFile));
    } else if (options.ephemeral) {
      const cwd = options.cwd ?? process.cwd();
      sessionManager = SessionManager.inMemory(cwd);
    } else {
      const cwd = options.cwd ?? process.cwd();
      sessionManager = SessionManager.create(cwd);
    }

    if (
      !options.sessionFile &&
      options.noWebAccess &&
      capabilities.webAccessControl.available
    ) {
      sessionManager.appendCustomEntry(NO_WEB_ACCESS_CUSTOM_TYPE, { disabled: true });
    }
    if (
      !options.sessionFile &&
      options.noCommandGate &&
      capabilities.commandGate.available
    ) {
      sessionManager.appendCustomEntry(NO_COMMAND_GATE_CUSTOM_TYPE, { disabled: true });
    }

    const effectiveNoWebAccess =
      capabilities.webAccessControl.available && readNoWebAccessFlag(sessionManager);
    const effectiveNoCommandGate =
      capabilities.commandGate.available && readNoCommandGateFlag(sessionManager);

    const sessionCwd = sessionManager.getCwd();
    const trustInfo = getProjectTrustInfo(sessionCwd, agentDir);
    const settingsManager = SettingsManager.create(sessionCwd, agentDir, {
      projectTrusted: trustInfo.trusted,
    });

    const trustReloadOptions = projectTrustReloadOptions(sessionCwd, agentDir);
    const services = await createAgentSessionServices({
      cwd: sessionCwd,
      agentDir,
      settingsManager,
      ...(effectiveNoCommandGate
        ? { resourceLoaderOptions: { extensionsOverride: createCommandGateExtensionsOverride() } }
        : {}),
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
    });

    // Resolve an allowed local model (fail closed — never fall back to a cloud provider)
    let chosenModel = options.initialModel
      ? services.modelRuntime.getModel(options.initialModel.provider, options.initialModel.id)
      : undefined;

    if (!chosenModel) {
      // Check saved model in session branch first
      const branch = sessionManager.getBranch();
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i];
        if (entry.type === "model_change" && isAllowedLocalModel(entry.provider, entry.modelId)) {
          chosenModel = services.modelRuntime.getModel(entry.provider, entry.modelId);
          if (chosenModel) break;
        }
      }
    }

    if (!chosenModel) {
      const def = getDefaultLocalModel(agentDir);
      if (def) {
        chosenModel = services.modelRuntime.getModel(def.provider, def.id);
      }
    }

    assertLoopbackModel(chosenModel, agentDir);

    // Restore saved thinking level from session branch when opening an existing session
    let savedThinking: ThinkingLevel | undefined;
    if (!options.thinkingLevel) {
      const branch = sessionManager.getBranch();
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i];
        if (
          entry.type === "thinking_level_change" &&
          (THINKING_LEVELS as readonly string[]).includes(entry.thinkingLevel)
        ) {
          savedThinking = entry.thinkingLevel as ThinkingLevel;
          break;
        }
      }
    }

    const defModel = getDefaultLocalModel(agentDir);
    const thinkingLevel = options.thinkingLevel ?? savedThinking ?? defModel?.thinkingLevel ?? "low";

    const customTools = effectiveNoWebAccess ? buildWebAccessOverrides(services) : undefined;
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager,
      ...(chosenModel ? { model: chosenModel } : {}),
      thinkingLevel,
      ...(customTools && customTools.length > 0 ? { customTools } : {}),
    });

    const live = new LiveSession(session, {
      onRuntimeChange: () => {
        if (live.ephemeral) return;
        this.emitGlobal({
          type: "runtime_status",
          sessionId: live.id,
          runtime: live.getRuntimeStatus(),
        });
      },
      onSessionsChanged: (reason) => {
        if (live.ephemeral) return;
        this.notifySessionsChanged(reason, live.id);
      },
      onDisposeSelf: () => {
        if (this.liveSessions.get(live.id) === live) {
          this.liveSessions.delete(live.id);
        }
        if (!this.reloadingIds.has(live.id)) {
          this.closeSubscribers(live.id);
        }
      },
      onExternalDiskChange: () => {
        if (live.ephemeral) return;
        void this.reloadExternalSession(live.id).catch(() => {});
      },
      onNewSessionFromExtension: async (parentFile, cwd, setup) => {
        try {
          if (live.ephemeral) {
            // Preserve anonymity, no-web-access, and command-gate state if an extension spawns a new session
            return await this.bootSession({
              cwd,
              ephemeral: true,
              noWebAccess: effectiveNoWebAccess,
              noCommandGate: effectiveNoCommandGate,
            });
          }
          const dir = parentFile ? path.dirname(parentFile) : undefined;
          const fresh = SessionManager.create(cwd, dir);
          const freshFile = fresh.getSessionFile();
          if (!freshFile || !fresh.getHeader()) return null;
          if (effectiveNoWebAccess) {
            fresh.appendCustomEntry(NO_WEB_ACCESS_CUSTOM_TYPE, { disabled: true });
          }
          if (effectiveNoCommandGate) {
            fresh.appendCustomEntry(NO_COMMAND_GATE_CUSTOM_TYPE, { disabled: true });
          }
          if (setup) await setup(fresh);
          // Write header + all appended entries in one pass AFTER setup() so
          // restrictions and setup state persist even without conversation messages
          // and never collide with SessionManager's `wx` flush.
          if (!fs.existsSync(freshFile)) {
            writeUnflushedSession(fresh, freshFile, parentFile ? { parentSession: parentFile } : undefined);
          }
          invalidateSessionFileCache(freshFile);
          const created = await this.bootSession({ sessionFile: freshFile });
          this.notifySessionsChanged("created", created.id);
          return created;
        } catch {
          return null;
        }
      },
    });

    this.liveSessions.set(live.id, live);
    return live;
  }
}

