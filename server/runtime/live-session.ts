import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  extractTextFromRawContent,
  folderLabelFromPath,
  formatSessionTitle,
} from "../../shared/content.js";
import type {
  ActiveToolExecution,
  ArgumentCompletionItem,
  DisplayMessage,
  ExtensionUiResponse,
  ImageAttachmentInput,
  QueuedPromptItem,
  RunningSendBehavior,
  SessionRuntimeStatus,
  SessionStreamEvent,
  SessionStreamSnapshot,
  SessionSummary,
  SlashCommandItem,
  ThinkingLevel,
} from "../../shared/contracts.js";
import { THINKING_LEVELS } from "../../shared/contracts.js";
import { applyAssistantDelta } from "../../shared/streaming-reducer.js";
import { ExtensionUiHost } from "../extension-ui-host.js";
import { assertLoopbackModel } from "../local-models.js";
import {
  invalidateSessionFileCache,
  readNoCommandGateFlag,
  readNoWebAccessFlag,
} from "../sessions/session-files.js";
import { parseTodoStateFromBranch, TODO_STATE_ENTRY_TYPE } from "../sessions/todo-state.js";
import { buildSessionTranscript, normalizeRawMessageToDisplay } from "../sessions/transcript.js";
import { getAppSettings, saveRoundDuration } from "../settings-store.js";
import { RuntimeError } from "../errors.js";
import { SessionDiskWatcher } from "./disk-watcher.js";
import {
  extractToolUpdateText,
  toAssistantDeltaEvent,
  toContextUsage,
  toSdkImages,
} from "./sdk-events.js";
import { StreamCoalescer } from "./stream-coalescer.js";

const REQUEST_ID_TTL_MS = 60_000;

interface TrackedQueuedPrompt {
  id: string;
  behavior: RunningSendBehavior;
  text: string;
  images?: ImageContent[];
  createdAt: number;
}

export type SessionListener = (event: SessionStreamEvent) => void;

export class LiveSession {
  readonly ui: ExtensionUiHost;
  readonly ephemeral: boolean;
  readonly noWebAccess: boolean;
  readonly noCommandGate: boolean;
  private ephemeralRoundDurations = new Map<string, number>();
  private ephemeralDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<SessionListener>();
  private streamingMessage: DisplayMessage | null = null;
  private activeTools = new Map<string, ActiveToolExecution>();
  private queuedPrompts: TrackedQueuedPrompt[] = [];
  private seenRequestIds = new Map<string, number>();
  private pendingPromptCount = 0;
  private pendingBashCount = 0;
  private pendingCompactionCount = 0;
  private suppressQueueEvents = false;
  private startedAt: number | null = null;
  private lastError: string | undefined;
  private lastTodosKey = "null";
  private liveMsgCounter = 0;
  private currentAssistantMsgId: string | null = null;
  private unsubscribeSdk: (() => void) | null = null;
  private promptAdmissionTail: Promise<void> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private extensionsBound = false;
  private bindingPromise: Promise<void> | null = null;
  private alive = true;
  private closing = false;
  private disposePromise: Promise<void> | null = null;
  private readonly coalescer: StreamCoalescer;
  private readonly disk: SessionDiskWatcher;
  private readonly onRuntimeChange: () => void;
  private readonly onSessionsChanged: (reason: string) => void;
  private readonly onDisposeSelf: () => void;

  constructor(
    public readonly session: AgentSession,
    callbacks: {
      onRuntimeChange: () => void;
      onSessionsChanged: (reason: string) => void;
      onDisposeSelf: () => void;
      onExternalDiskChange: () => void;
      onNewSessionFromExtension: (
        parentFile: string,
        cwd: string,
        setup?: (sm: SessionManager) => Promise<void>,
      ) => Promise<LiveSession | null>;
    },
  ) {
    this.onRuntimeChange = callbacks.onRuntimeChange;
    this.onSessionsChanged = callbacks.onSessionsChanged;
    this.onDisposeSelf = callbacks.onDisposeSelf;

    this.coalescer = new StreamCoalescer((event) => this.emit(event));
    this.disk = new SessionDiskWatcher({
      getFilePath: () => this.sessionFile,
      isEphemeral: () => this.ephemeral,
      isAlive: () => this.isAlive(),
      isRunning: () => this.isRunning(),
      hasSubscribers: () => this.listeners.size > 0,
      onExternalChange: callbacks.onExternalDiskChange,
    });

    this.ui = new ExtensionUiHost({
      isAlive: () => this.isAlive(),
      hasSubscribers: () => this.listeners.size > 0,
      onRequestOpened: (request) => {
        this.emit({ type: "extension_ui_request", request });
        this.broadcastRuntime();
      },
      onRequestClosed: (id) => {
        this.emit({ type: "extension_ui_closed", id });
        this.broadcastRuntime();
      },
      onNotice: (notice) => {
        this.emit({ type: "extension_notice", notice });
      },
      onDisplaysChanged: (displays) => {
        this.emit({ type: "extension_displays", ...displays });
      },
    });

    this.ephemeral = !this.session.sessionManager.isPersisted();
    this.noWebAccess = readNoWebAccessFlag(this.session.sessionManager);
    this.noCommandGate = readNoCommandGateFlag(this.session.sessionManager);
    this.unsubscribeSdk = this.session.subscribe((event) => this.handleSdkEvent(event));
    if (!this.ephemeral) {
      this.syncDiskWatermark();
    }
    this.bindingPromise = this.bindExtensions(callbacks.onNewSessionFromExtension);
    this.resetIdleTimer();
  }

  get id(): string {
    return this.session.sessionId;
  }

  get cwd(): string {
    return this.session.sessionManager.getCwd();
  }

  get sessionFile(): string {
    return this.session.sessionFile ?? this.session.sessionManager.getSessionFile() ?? "";
  }

  isAlive(): boolean {
    return this.alive && !this.closing;
  }

  isRunning(): boolean {
    if (!this.alive) return false;
    return (
      this.pendingPromptCount > 0 ||
      this.pendingBashCount > 0 ||
      this.pendingCompactionCount > 0 ||
      this.session.isStreaming ||
      this.session.isCompacting ||
      this.session.isRetrying ||
      this.session.isBashRunning
    );
  }

  getRuntimeStatus(): SessionRuntimeStatus {
    let state: SessionRuntimeStatus["state"] = "idle";

    if (this.session.isCompacting) {
      state = "compacting";
    } else if (this.isRunning() && this.ui.hasBlockingRequest()) {
      state = "awaiting_input";
    } else if (this.isRunning()) {
      state = "running";
    } else if (this.lastError) {
      state = "error";
    }

    let queuedSteeringCount = 0;
    let queuedFollowUpCount = 0;
    for (const q of this.queuedPrompts) {
      if (q.behavior === "steer") queuedSteeringCount++;
      else queuedFollowUpCount++;
    }

    return {
      state,
      startedAt: this.isRunning() ? this.startedAt : null,
      queuedSteeringCount,
      queuedFollowUpCount,
      ...(state === "error" && this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  getModel(): { provider: string; id: string } | null {
    const m = this.session.model;
    return m ? { provider: m.provider, id: m.id } : null;
  }

  getThinkingLevel(): ThinkingLevel {
    const lvl = this.session.thinkingLevel;
    return (THINKING_LEVELS as readonly string[]).includes(lvl) ? (lvl as ThinkingLevel) : "low";
  }

  getRoundDurationsMap(): ReadonlyMap<string, number> | undefined {
    return this.ephemeral ? this.ephemeralRoundDurations : undefined;
  }

  getSnapshot(): SessionStreamSnapshot {
    const transcript = buildSessionTranscript(
      this.session.sessionManager,
      undefined,
      this.getRoundDurationsMap(),
    );
    const todos = parseTodoStateFromBranch(this.session.sessionManager);
    this.lastTodosKey = JSON.stringify(todos);
    return {
      sessionId: this.id,
      ...(this.ephemeral ? { ephemeral: true } : {}),
      ...(this.noWebAccess ? { noWebAccess: true } : {}),
      ...(this.noCommandGate ? { noCommandGate: true } : {}),
      messages: transcript.messages,
      leafId: transcript.leafId,
      runtime: this.getRuntimeStatus(),
      streamingMessage: this.streamingMessage,
      activeTools: [...this.activeTools.values()],
      queuedPrompts: this.getQueuedPromptItems(),
      pendingUiRequest: this.ui.getActiveRequest(),
      extensionWidgets: this.ui.getWidgets(),
      extensionHeader: this.ui.getHeader(),
      todos,
      notices: this.ui.getNotices(),
      model: this.getModel(),
      thinkingLevel: this.getThinkingLevel(),
      contextUsage: toContextUsage(this.session),
    };
  }

  syncDiskWatermark(): void {
    this.disk.syncWatermark();
  }

  hasExternalDiskChange(): boolean {
    return this.disk.hasExternalChange();
  }

  isDeletedOnDisk(): boolean {
    return this.disk.isDeletedOnDisk();
  }

  getTransientSummary(): SessionSummary | null {
    if (this.ephemeral) return null;
    const file = this.sessionFile;
    if ((file && fs.existsSync(file)) || this.disk.hasEverExisted()) {
      if (file && fs.existsSync(file)) this.disk.isDeletedOnDisk();
      return null;
    }

    // Never leak an empty, unprompted runtime into the sidebar history before the first message is sent.
    const entries = this.session.sessionManager.getEntries();
    const firstUser = entries.find(
      (e) => e.type === "message" && e.message.role === "user",
    );
    if (!firstUser && !this.isRunning()) return null;

    const header = this.session.sessionManager.getHeader();
    const cwd = header?.cwd ?? this.cwd;
    const now = header?.timestamp ?? new Date().toISOString();
    const name = this.session.sessionManager.getSessionName();
    let firstMessage = "";
    if (firstUser && firstUser.type === "message" && firstUser.message.role === "user") {
      firstMessage = extractTextFromRawContent(firstUser.message.content).trim();
    }
    return {
      id: this.id,
      path: file,
      cwd,
      projectName: folderLabelFromPath(cwd),
      name,
      title: formatSessionTitle(name || firstMessage, "New conversation"),
      created: now,
      modified: now,
      messageCount: entries.filter((e) => e.type === "message" && e.message.role !== "system").length,
      firstMessage: firstMessage || "(no messages)",
      archived: false,
      runtime: this.getRuntimeStatus(),
    };
  }

  subscribe(listener: SessionListener): () => void {
    if (this.ephemeralDisconnectTimer) {
      clearTimeout(this.ephemeralDisconnectTimer);
      this.ephemeralDisconnectTimer = null;
    }
    const alreadySubscribed = this.listeners.has(listener);
    this.listeners.add(listener);
    this.resetIdleTimer();
    this.disk.start();
    if (!alreadySubscribed) {
      listener({ type: "snapshot", snapshot: this.getSnapshot() });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.disk.stop();
        if (this.ephemeral && this.isAlive()) {
          // Grace period so transient reconnects survive while closing/refreshing the tab wipes RAM cleanly
          this.ephemeralDisconnectTimer = setTimeout(() => {
            this.ephemeralDisconnectTimer = null;
            if (this.listeners.size === 0 && this.isAlive()) {
              void this.stop().finally(() => void this.dispose());
            }
          }, 2_000);
          this.ephemeralDisconnectTimer.unref?.();
        }
      }
      this.resetIdleTimer();
    };
  }

  async waitForExtensions(): Promise<void> {
    if (this.extensionsBound) return;
    if (this.bindingPromise) {
      await this.bindingPromise.catch(() => {});
    }
  }

  private async bindExtensions(
    onNewSessionFromExtension: (
      parentFile: string,
      cwd: string,
      setup?: (sm: SessionManager) => Promise<void>,
    ) => Promise<LiveSession | null>,
  ): Promise<void> {
    try {
      await this.session.bindExtensions({
        uiContext: this.ui.createContext(),
        mode: "tui",
        abortHandler: () => {
          void this.stop();
        },
        shutdownHandler: () => {
          void this.dispose();
        },
        onError: (err) => {
          const extName = err.extensionPath ? path.basename(err.extensionPath) : "extension";
          this.ui.pushNotice(`Extension "${extName}" (${err.event}): ${err.error}`, "error");
        },
        commandContextActions: {
          waitForIdle: () => this.session.waitForIdle(),
          newSession: async (options) => {
            if (this.isRunning()) return { cancelled: true };
            const next = await onNewSessionFromExtension(
              this.sessionFile,
              this.cwd,
              options?.setup,
            );
            if (!next) return { cancelled: true };
            this.emit({ type: "session_replaced", newSessionId: next.id });
            if (options?.withSession) {
              await options.withSession(next.session.createReplacedSessionContext());
            }
            return { cancelled: false };
          },
          fork: async () => ({ cancelled: true }),
          navigateTree: async (targetId, options) => {
            if (this.isRunning()) return { cancelled: true };
            const res = await this.session.navigateTree(targetId, options);
            if (!res.cancelled) {
              this.emit({
                type: "transcript_reload",
                reason: "navigate_tree",
                leafId: this.session.sessionManager.getLeafId(),
              });
            }
            return { cancelled: res.cancelled };
          },
          switchSession: async () => ({ cancelled: true }),
          reload: async () => {},
        },
      });
    } catch (err) {
      this.ui.pushNotice(
        `Extension binding failed: ${err instanceof Error ? err.message : String(err)}`,
        "warning",
      );
    } finally {
      this.extensionsBound = true;
    }
  }

  private getQueuedPromptItems(): QueuedPromptItem[] {
    return this.queuedPrompts.map((q) => ({
      id: q.id,
      behavior: q.behavior,
      text: q.text,
      imageCount: q.images?.length ?? 0,
      createdAt: q.createdAt,
    }));
  }

  private pruneRequestIds(): void {
    const cutoff = Date.now() - REQUEST_ID_TTL_MS;
    for (const [id, ts] of this.seenRequestIds) {
      if (ts < cutoff) this.seenRequestIds.delete(id);
    }
  }

  async submitMessage(options: {
    message: string;
    images?: ImageAttachmentInput[];
    behavior?: RunningSendBehavior;
    requestId?: string;
    checkConcurrency?: () => void;
  }): Promise<{
    accepted: boolean;
    duplicate?: boolean;
    disposition: "started" | "queued" | "steered" | "command";
    queuedItem?: QueuedPromptItem;
  }> {
    this.resetIdleTimer();
    const text = options.message;
    const sdkImages = toSdkImages(options.images);

    if (!text.trim() && (!sdkImages || sdkImages.length === 0)) {
      throw new RuntimeError("Message cannot be empty", 400);
    }

    let registeredRequestId: string | undefined;
    if (options.requestId) {
      this.pruneRequestIds();
      if (this.seenRequestIds.has(options.requestId)) {
        return { accepted: true, duplicate: true, disposition: "started" };
      }
      this.seenRequestIds.set(options.requestId, Date.now());
      registeredRequestId = options.requestId;
    }

    // Serialize prompt admission so rapid back-to-back submissions cannot race
    // between idle start and streaming queue insertion.
    const releaseAdmission = await this.acquirePromptAdmission();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseAdmission();
    };

    try {
      await this.waitForExtensions();

      // Handle !bash shortcut directly if idle
      if (text.trim().startsWith("!") && !this.isRunning()) {
        const excludeFromContext = text.trim().startsWith("!!");
        const cmd = text.trim().slice(excludeFromContext ? 2 : 1).trim();
        if (!cmd) throw new RuntimeError("Shell command cannot be empty", 400);
        this.lastError = undefined;
        this.pendingBashCount++;
        this.startedAt = Date.now();
        this.broadcastRuntime();
        release();
        void this.session
          .executeBash(cmd, undefined, { excludeFromContext })
          .catch((err) => {
            this.lastError = err instanceof Error ? err.message : String(err);
            this.ui.pushNotice(this.lastError, "error");
          })
          .finally(() => {
            this.pendingBashCount = Math.max(0, this.pendingBashCount - 1);
            if (!this.ephemeral) {
              this.syncDiskWatermark();
              invalidateSessionFileCache(this.sessionFile);
            }
            if (!this.isRunning()) {
              this.startedAt = null;
            }
            this.emit({
              type: "transcript_reload",
              reason: "bash_done",
              leafId: this.session.sessionManager.getLeafId(),
            });
            this.broadcastRuntime();
            if (!this.ephemeral) this.onSessionsChanged("bash_done");
          });
        return { accepted: true, disposition: "command" };
      }

      // Handle built-in /compact cleanly when invoked as a slash command
      const trimmed = text.trim();
      if (trimmed === "/compact" || trimmed.startsWith("/compact ")) {
        if (this.isRunning()) {
          throw new RuntimeError("Cannot compact while agent is running", 409);
        }
        const customInstructions = trimmed.slice("/compact".length).trim() || undefined;
        assertLoopbackModel(this.session.model);
        this.pendingCompactionCount++;
        this.startedAt = Date.now();
        this.lastError = undefined;
        this.broadcastRuntime();
        release();
        void this.runCompactionInternal(customInstructions);
        return { accepted: true, disposition: "command" };
      }

      // If currently running, route via Steer or Queue (followUp)
      if (this.isRunning()) {
        const behavior: RunningSendBehavior =
          options.behavior ?? getAppSettings().defaultRunningBehavior;
        const item: TrackedQueuedPrompt = {
          id: randomUUID(),
          behavior,
          text,
          images: sdkImages,
          createdAt: Date.now(),
        };

        // Extension commands (like /todos, /context) can still execute immediately via prompt()
        const isExtCmd = trimmed.startsWith("/") && this.isRegisteredExtensionCommand(trimmed);
        if (isExtCmd) {
          release();
          void this.session
            .prompt(text, { images: sdkImages, source: "interactive" })
            .catch((err) => {
              this.ui.pushNotice(err instanceof Error ? err.message : String(err), "error");
            });
          return { accepted: true, disposition: "command" };
        }

        // Push metadata BEFORE calling steer()/followUp() because the Pi SDK emits
        // `queue_update` synchronously during those calls; reconcileQueueFromSdk()
        // will match this entry and emit `queue_updated` once with zero duplicates.
        this.queuedPrompts.push(item);
        try {
          if (behavior === "steer") {
            await this.session.steer(text, sdkImages, { source: "interactive" });
          } else {
            await this.session.followUp(text, sdkImages, { source: "interactive" });
          }
        } catch (err) {
          this.queuedPrompts = this.queuedPrompts.filter((q) => q.id !== item.id);
          this.emit({ type: "queue_updated", queuedPrompts: this.getQueuedPromptItems() });
          this.broadcastRuntime();
          throw err;
        } finally {
          release();
        }

        return {
          accepted: true,
          disposition: behavior === "steer" ? "steered" : "queued",
          queuedItem: {
            id: item.id,
            behavior: item.behavior,
            text: item.text,
            imageCount: item.images?.length ?? 0,
            createdAt: item.createdAt,
          },
        };
      }

      // Idle session: enforce local model check and concurrency limit (fail closed)
      assertLoopbackModel(this.session.model);

      options.checkConcurrency?.();

      this.lastError = undefined;
      this.pendingPromptCount++;
      const runStartedAt = Date.now();
      const runStartLeafId = this.session.sessionManager.getLeafId();
      let runFailedOrAborted = false;
      this.startedAt = runStartedAt;
      this.broadcastRuntime();

      // Launch asynchronously on the persistent backend — survives browser disconnect!
      // Release prompt admission as soon as Pi accepts preflight (never hold for whole run).
      void this.session
        .prompt(text, {
          images: sdkImages,
          source: "interactive",
          preflightResult: () => {
            release();
            if (!this.ephemeral && !this.disk.hasEverExisted()) {
              this.onSessionsChanged("first_prompt");
            }
          },
        })
        .catch((err) => {
          runFailedOrAborted = true;
          release();
          const msg = err instanceof Error ? err.message : String(err);
          if (!/abort/i.test(msg)) {
            this.lastError = msg;
            this.ui.pushNotice(msg, "error");
          }
        })
        .finally(() => {
          release();
          this.flushPendingDelta();
          this.pendingPromptCount = Math.max(0, this.pendingPromptCount - 1);
          this.streamingMessage = null;
          this.currentAssistantMsgId = null;
          this.activeTools.clear();
          const leafId = this.session.sessionManager.getLeafId();
          const durationMs = Math.max(0, Date.now() - runStartedAt);
          if (!runFailedOrAborted && !this.lastError && leafId && leafId !== runStartLeafId) {
            if (this.ephemeral) {
              this.ephemeralRoundDurations.set(leafId, durationMs);
            } else {
              saveRoundDuration(leafId, durationMs);
            }
          }
          if (!this.ephemeral) {
            this.syncDiskWatermark();
            invalidateSessionFileCache(this.sessionFile);
          }
          this.emitStateChanged();
          this.emit({
            type: "transcript_reload",
            reason: "run_finished",
            leafId,
          });
          this.broadcastRuntime();
          if (!this.ephemeral) this.onSessionsChanged("run_finished");
          this.resetIdleTimer();
        });

      return { accepted: true, disposition: "started" };
    } catch (err) {
      if (registeredRequestId) {
        this.seenRequestIds.delete(registeredRequestId);
      }
      release();
      throw err;
    }
  }

  async removeQueuedPrompt(queueId: string): Promise<QueuedPromptItem[]> {
    const release = await this.acquirePromptAdmission();
    try {
      const idx = this.queuedPrompts.findIndex((q) => q.id === queueId);
      if (idx === -1) return this.getQueuedPromptItems();

      const remaining = this.queuedPrompts.filter((q) => q.id !== queueId);
      const reenqueueErrors: string[] = [];
      this.suppressQueueEvents = true;
      try {
        this.session.clearQueue();
        this.queuedPrompts = [];

        for (const item of remaining) {
          this.queuedPrompts.push(item);
          try {
            if (item.behavior === "steer") {
              await this.session.steer(item.text, item.images, { source: "interactive" });
            } else {
              await this.session.followUp(item.text, item.images, { source: "interactive" });
            }
          } catch (err) {
            this.queuedPrompts = this.queuedPrompts.filter((q) => q.id !== item.id);
            reenqueueErrors.push(err instanceof Error ? err.message : String(err));
          }
        }
      } finally {
        this.suppressQueueEvents = false;
      }

      if (reenqueueErrors.length > 0) {
        this.ui.pushNotice(
          `Could not re-queue ${reenqueueErrors.length} pending message(s): ${reenqueueErrors[0]}`,
          "warning",
        );
      }

      const items = this.getQueuedPromptItems();
      this.emit({ type: "queue_updated", queuedPrompts: items });
      this.broadcastRuntime();
      return items;
    } finally {
      release();
    }
  }

  async stop(): Promise<void> {
    this.flushPendingDelta();
    this.ui.cancelAllBlocking();
    if (this.session.isCompacting) {
      this.session.abortCompaction();
    }
    if (this.session.isBashRunning) {
      this.session.abortBash();
    }
    if (this.session.isRetrying) {
      this.session.abortRetry();
    }
    this.session.clearQueue();
    this.queuedPrompts = [];
    this.emit({ type: "queue_updated", queuedPrompts: [] });

    // Trigger immediate abort on the underlying agent loop
    try {
      this.session.agent.abort();
    } catch {
      // ignore
    }

    // Race session.abort() against a short deadline: third-party extension hooks
    // (e.g. a slow git checkpoint in turn_end) can ignore AbortSignal and block
    // waitForIdle() indefinitely. Never let Stop hang!
    let settledInTime = false;
    await Promise.race([
      this.session
        .abort()
        .catch(() => {})
        .then(() => {
          settledInTime = true;
        }),
      new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
    ]);

    this.streamingMessage = null;
    this.currentAssistantMsgId = null;
    this.activeTools.clear();
    this.lastError = undefined;

    if (!settledInTime) {
      // Force-reset wedged runtime so the UI returns to idle immediately and the
      // next message starts on a clean AgentSession instance (after disposal settles).
      this.pendingPromptCount = 0;
      this.pendingBashCount = 0;
      this.pendingCompactionCount = 0;
      this.startedAt = null;
      this.ui.pushNotice(
        "Stopped (an extension hook did not yield to abort; resetting session runtime).",
        "warning",
      );
      this.broadcastRuntime();
      void this.dispose();
      return;
    }

    this.pendingPromptCount = 0;
    this.pendingBashCount = 0;
    this.pendingCompactionCount = 0;
    this.startedAt = null;
    this.broadcastRuntime();
  }

  async runCompaction(customInstructions?: string): Promise<void> {
    const release = await this.acquirePromptAdmission();
    try {
      if (this.isRunning()) {
        throw new RuntimeError("Cannot compact while agent is running", 409);
      }
      assertLoopbackModel(this.session.model);
      this.pendingCompactionCount++;
      this.lastError = undefined;
      this.startedAt = Date.now();
      this.broadcastRuntime();
    } catch (err) {
      release();
      throw err;
    }
    release();
    await this.runCompactionInternal(customInstructions);
  }

  private async runCompactionInternal(customInstructions?: string): Promise<void> {
    try {
      await this.waitForExtensions();
      assertLoopbackModel(this.session.model);
      await this.session.compact(customInstructions);
    } catch (err) {
      // session.compact() already emits compaction_end with errorMessage for non-abort failures
      const msg = err instanceof Error ? err.message : String(err);
      if (!/abort|cancel/i.test(msg) && !this.ui.getNotices().some((n) => n.message.includes(msg))) {
        this.ui.pushNotice(`Compaction failed: ${msg}`, "warning");
      }
    } finally {
      this.pendingCompactionCount = Math.max(0, this.pendingCompactionCount - 1);
      this.disk.setCompactionWriteActive(false);
      if (!this.ephemeral) {
        this.syncDiskWatermark();
        invalidateSessionFileCache(this.sessionFile);
      }
      if (!this.isRunning()) {
        this.startedAt = null;
      }
      this.broadcastRuntime();
      this.emitStateChanged();
      if (!this.ephemeral) this.onSessionsChanged("compaction");
    }
  }

  async setModel(provider: string, modelId: string): Promise<void> {
    const found = this.session.modelRuntime.getModel(provider, modelId);
    if (!found) {
      throw new RuntimeError(`Model "${provider}/${modelId}" not found in Pi registry.`, 404);
    }
    assertLoopbackModel(found);
    this.disk.beginInternalWrite();
    try {
      await this.session.setModel(found);
      if (!this.ephemeral) {
        this.syncDiskWatermark();
        invalidateSessionFileCache(this.sessionFile);
      }
      this.emitStateChanged();
    } finally {
      this.disk.endInternalWrite();
    }
  }

  setThinkingLevel(level: ThinkingLevel): void {
    if (!(THINKING_LEVELS as readonly string[]).includes(level)) {
      throw new RuntimeError(`Invalid thinking level: ${level}`, 400);
    }
    this.disk.beginInternalWrite();
    try {
      this.session.setThinkingLevel(level);
      if (!this.ephemeral) {
        this.syncDiskWatermark();
        invalidateSessionFileCache(this.sessionFile);
      }
      this.emitStateChanged();
    } finally {
      this.disk.endInternalWrite();
    }
  }

  rename(name: string): void {
    if (this.ephemeral) {
      throw new RuntimeError("Anonymous sessions cannot be renamed", 409, "ephemeral_session");
    }
    this.disk.beginInternalWrite();
    try {
      this.session.setSessionName(name.trim());
      this.syncDiskWatermark();
      invalidateSessionFileCache(this.sessionFile);
      this.onSessionsChanged("rename");
    } finally {
      this.disk.endInternalWrite();
    }
  }

  async navigateTree(targetId: string): Promise<{ cancelled: boolean; editorText?: string }> {
    if (this.isRunning()) {
      throw new RuntimeError("Cannot switch branch while agent is running", 409);
    }
    await this.waitForExtensions();
    this.disk.beginInternalWrite();
    try {
      const res = await this.session.navigateTree(targetId, { summarize: false });
      if (!res.cancelled) {
        if (!this.ephemeral) {
          this.syncDiskWatermark();
          invalidateSessionFileCache(this.sessionFile);
        }
        this.emit({
          type: "transcript_reload",
          reason: "navigate_tree",
          leafId: this.session.sessionManager.getLeafId(),
        });
        this.emitTodosIfChanged();
        this.emitStateChanged();
        if (!this.ephemeral) this.onSessionsChanged("navigate_tree");
      }
      return { cancelled: res.cancelled, editorText: res.editorText };
    } finally {
      this.disk.endInternalWrite();
    }
  }

  async getSlashCommands(): Promise<SlashCommandItem[]> {
    await this.waitForExtensions();
    const items: SlashCommandItem[] = [
      { name: "compact", description: "Compact conversation context using compaction model", source: "builtin" },
    ];
    const seen = new Set(items.map((i) => i.name));

    try {
      for (const cmd of this.session.extensionRunner.getRegisteredCommands()) {
        if (seen.has(cmd.name)) continue;
        seen.add(cmd.name);
        items.push({
          name: cmd.name,
          description: cmd.description,
          source: "extension",
        });
      }
    } catch {
      // ignore
    }

    try {
      const prompts = this.session.resourceLoader.getPrompts?.()?.prompts ?? [];
      for (const p of prompts) {
        if (seen.has(p.name)) continue;
        seen.add(p.name);
        items.push({
          name: p.name,
          description: p.description,
          source: "prompt",
          path: p.filePath,
        });
      }
    } catch {
      // ignore
    }

    try {
      const skills = this.session.resourceLoader.getSkills?.()?.skills ?? [];
      for (const s of skills) {
        const cmdName = `skill:${s.name}`;
        if (seen.has(cmdName)) continue;
        seen.add(cmdName);
        items.push({
          name: cmdName,
          description: s.description,
          source: "skill",
          path: s.filePath,
        });
      }
    } catch {
      // ignore
    }

    return items.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getArgumentCompletions(commandName: string, prefix: string): Promise<ArgumentCompletionItem[]> {
    await this.waitForExtensions();
    try {
      const cmd = this.session.extensionRunner.getCommand(commandName);
      if (!cmd?.getArgumentCompletions) return [];
      const items = cmd.getArgumentCompletions(prefix);
      if (!Array.isArray(items)) return [];
      return items.slice(0, 30).map((item) => ({
        value: item.value,
        label: item.label,
        description: item.description,
      }));
    } catch {
      return [];
    }
  }

  answerExtensionUi(response: ExtensionUiResponse): boolean {
    return this.ui.resolveDialogResponse(response);
  }

  sendCustomUiInput(id: string, inputs: string[]): boolean {
    return this.ui.sendCustomInput(id, inputs);
  }

  resizeCustomUi(id: string, columns: number, rows?: number): void {
    this.ui.resizeCustom(id, columns, rows);
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.closing = true;
    this.disk.stop();
    if (this.ephemeralDisconnectTimer) {
      clearTimeout(this.ephemeralDisconnectTimer);
      this.ephemeralDisconnectTimer = null;
    }
    this.ephemeralRoundDurations.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.coalescer.dispose();
    this.ui.dispose();
    this.unsubscribeSdk?.();
    this.unsubscribeSdk = null;
    this.disposePromise = (async () => {
      try {
        await Promise.race([
          this.session.dispose?.() ?? Promise.resolve(),
          new Promise<void>((r) => setTimeout(r, 4_000)),
        ]);
      } catch {
        // ignore
      }
      this.alive = false;
      this.onDisposeSelf();
    })();
    return this.disposePromise;
  }

  private acquirePromptAdmission(): Promise<() => void> {
    const previous = this.promptAdmissionTail;
    let release!: () => void;
    this.promptAdmissionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(() => release);
  }

  private isRegisteredExtensionCommand(trimmed: string): boolean {
    const space = trimmed.indexOf(" ");
    const name = space === -1 ? trimmed.slice(1) : trimmed.slice(1, space);
    try {
      return Boolean(this.session.extensionRunner.getCommand(name));
    } catch {
      return false;
    }
  }

  private handleSdkEvent(event: AgentSessionEvent): void {
    switch (event.type) {
      case "agent_start": {
        this.startedAt ??= Date.now();
        this.lastError = undefined;
        this.broadcastRuntime();
        break;
      }
      case "turn_start": {
        this.broadcastRuntime();
        break;
      }
      case "auto_retry_start": {
        this.ui.pushNotice(
          `Retrying (${event.attempt}/${event.maxAttempts}): ${event.errorMessage}`,
          "warning",
        );
        this.broadcastRuntime();
        break;
      }
      case "auto_retry_end": {
        if (!event.success && event.finalError) {
          this.lastError = event.finalError;
          this.ui.pushNotice(`Retry failed: ${event.finalError}`, "error");
        }
        this.broadcastRuntime();
        break;
      }
      case "agent_end":
      case "agent_settled": {
        this.flushPendingDelta();
        this.streamingMessage = null;
        this.currentAssistantMsgId = null;
        if (!this.ephemeral) {
          this.syncDiskWatermark();
          invalidateSessionFileCache(this.sessionFile);
        }
        this.emitStateChanged();
        this.broadcastRuntime();
        break;
      }
      case "message_start": {
        this.flushPendingDelta();
        const raw = event.message as unknown as Record<string, unknown>;
        const role = String(raw.role || "");
        if (role === "assistant") {
          const msgId = `live-asst-${++this.liveMsgCounter}`;
          this.currentAssistantMsgId = msgId;
          const msg = normalizeRawMessageToDisplay(raw, msgId);
          this.streamingMessage = msg;
          this.emit({ type: "message_start", message: msg });
          this.broadcastRuntime();
        } else if (role === "user") {
          const msgId = `live-user-${++this.liveMsgCounter}`;
          const msg = normalizeRawMessageToDisplay(raw, msgId);
          this.emit({ type: "message_start", message: msg });
        }
        // toolResult is emitted once complete on message_end to avoid empty stubs
        break;
      }
      case "message_update": {
        const raw = event.message as unknown as Record<string, unknown>;
        if (String(raw.role || "") !== "assistant") break;

        if (!this.streamingMessage) {
          const msgId = this.currentAssistantMsgId ?? `live-asst-${++this.liveMsgCounter}`;
          this.currentAssistantMsgId = msgId;
          const initial = normalizeRawMessageToDisplay(raw, msgId);
          this.streamingMessage = { ...initial, content: [] };
          this.emit({ type: "message_start", message: this.streamingMessage });
        }

        const msgId = this.streamingMessage.id;
        const delta = toAssistantDeltaEvent(event.assistantMessageEvent);
        if (delta) {
          // Keep server-side streamingMessage in sync for reconnect snapshots
          this.streamingMessage = applyAssistantDelta(this.streamingMessage, delta);
          this.coalescer.sendAssistantDelta(msgId, delta);
        }
        break;
      }
      case "message_end": {
        this.flushPendingDelta();
        const raw = event.message as unknown as Record<string, unknown>;
        const role = String(raw.role || "");
        if (role === "assistant") {
          const msgId = this.currentAssistantMsgId ?? `live-asst-${++this.liveMsgCounter}`;
          this.currentAssistantMsgId = null;
          const msg = normalizeRawMessageToDisplay(raw, msgId);
          this.streamingMessage = null;
          // Only record actual provider errors as errors — never user-triggered aborts
          if (msg.stopReason === "error" && msg.errorMessage) {
            this.lastError = msg.errorMessage;
          }
          this.emit({ type: "message_end", message: msg });
          this.syncDiskWatermark();
          this.emitStateChanged();
          this.broadcastRuntime();
        } else if (role === "toolResult") {
          const tcId =
            typeof raw.toolCallId === "string" ? raw.toolCallId : String(++this.liveMsgCounter);
          const msg = normalizeRawMessageToDisplay(raw, `live-tool-${tcId}`);
          this.emit({ type: "message_end", message: msg });
          if (raw.toolName === "todo") {
            this.emitTodosIfChanged();
          }
          this.syncDiskWatermark();
          this.emitStateChanged();
        }
        break;
      }
      case "tool_execution_start": {
        this.flushPendingDelta();
        const tool: ActiveToolExecution = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args:
            event.args && typeof event.args === "object" && !Array.isArray(event.args)
              ? (event.args as Record<string, unknown>)
              : {},
          startedAt: Date.now(),
        };
        this.activeTools.set(event.toolCallId, tool);
        this.emit({ type: "tool_execution_start", tool });
        this.broadcastRuntime();
        break;
      }
      case "tool_execution_update": {
        const partialOutput = extractToolUpdateText(event.partialResult);
        const existing = this.activeTools.get(event.toolCallId);
        if (existing) {
          existing.partialOutput = partialOutput;
        }
        this.coalescer.scheduleToolUpdate(event.toolCallId, partialOutput);
        break;
      }
      case "tool_execution_end": {
        this.coalescer.clearToolUpdate(event.toolCallId);
        this.activeTools.delete(event.toolCallId);
        const resultText = extractToolUpdateText(event.result);
        this.emit({
          type: "tool_execution_end",
          toolCallId: event.toolCallId,
          isError: event.isError,
          resultText: resultText || undefined,
        });
        this.broadcastRuntime();
        break;
      }
      case "queue_update": {
        this.reconcileQueueFromSdk(event.steering, event.followUp);
        break;
      }
      case "compaction_start": {
        this.startedAt ??= Date.now();
        this.lastError = undefined;
        this.disk.setCompactionWriteActive(true);
        this.broadcastRuntime();
        this.emitStateChanged();
        break;
      }
      case "compaction_end": {
        this.disk.setCompactionWriteActive(false);
        if (!this.ephemeral) {
          this.syncDiskWatermark();
          invalidateSessionFileCache(this.sessionFile);
        }
        if (!this.isRunning()) {
          this.startedAt = null;
        }
        if (!event.aborted && event.errorMessage) {
          this.ui.pushNotice(event.errorMessage, "warning");
        }
        if (event.result) {
          this.emit({
            type: "transcript_reload",
            reason: "compaction",
            leafId: this.session.sessionManager.getLeafId(),
          });
        }
        this.emitTodosIfChanged();
        this.broadcastRuntime();
        this.emitStateChanged();
        if (!this.ephemeral && event.result) {
          this.onSessionsChanged("compaction");
        }
        break;
      }
      case "summarization_retry_scheduled": {
        this.ui.pushNotice(
          `Retrying compaction (${event.attempt}/${event.maxAttempts}): ${event.errorMessage}`,
          "warning",
        );
        this.broadcastRuntime();
        break;
      }
      case "entry_appended": {
        if (!this.ephemeral) {
          this.syncDiskWatermark();
        }
        if (event.entry.type === "custom" && event.entry.customType === TODO_STATE_ENTRY_TYPE) {
          this.emitTodosIfChanged();
        }
        break;
      }
      case "thinking_level_changed": {
        this.emitStateChanged();
        break;
      }
      case "session_info_changed": {
        if (!this.ephemeral) {
          this.syncDiskWatermark();
          invalidateSessionFileCache(this.sessionFile);
          this.onSessionsChanged("session_info_changed");
        }
        break;
      }
      default:
        break;
    }
  }

  private reconcileQueueFromSdk(steering: readonly string[], followUp: readonly string[]): void {
    if (this.suppressQueueEvents) return;
    const next: TrackedQueuedPrompt[] = [];
    const available = [...this.queuedPrompts];

    const takeMatch = (behavior: RunningSendBehavior, text: string): TrackedQueuedPrompt => {
      // 1. Exact match (common case when no skill/template/input-handler expanded the text)
      let idx = available.findIndex((q) => q.behavior === behavior && q.text === text);
      // 2. Fallback FIFO match by behavior so expanded prompts preserve their id and images
      if (idx === -1) {
        idx = available.findIndex((q) => q.behavior === behavior);
      }
      if (idx !== -1) return available.splice(idx, 1)[0];
      return {
        id: randomUUID(),
        behavior,
        text,
        createdAt: Date.now(),
      };
    };

    for (const s of steering) next.push(takeMatch("steer", s));
    for (const f of followUp) next.push(takeMatch("queue", f));

    this.queuedPrompts = next;
    this.emit({ type: "queue_updated", queuedPrompts: this.getQueuedPromptItems() });
    this.broadcastRuntime();
  }

  private flushPendingDelta(): void {
    this.coalescer.flushDelta();
  }

  private emitTodosIfChanged(): void {
    const todos = parseTodoStateFromBranch(this.session.sessionManager);
    const key = JSON.stringify(todos);
    if (key === this.lastTodosKey) return;
    this.lastTodosKey = key;
    this.emit({ type: "todos_updated", todos });
  }

  private emitStateChanged(): void {
    this.emit({
      type: "state_changed",
      model: this.getModel(),
      thinkingLevel: this.getThinkingLevel(),
      contextUsage: toContextUsage(this.session),
    });
  }

  private broadcastRuntime(): void {
    this.emit({ type: "runtime_status", runtime: this.getRuntimeStatus() });
    this.onRuntimeChange();
  }

  private emit(event: SessionStreamEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // One broken SSE client never stops others
      }
    }
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const timeoutMinutes = getAppSettings().idleTimeoutMinutes;
    if (!timeoutMinutes || timeoutMinutes <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      // Never dispose while active, awaiting user input, or actively watched by a tab
      if (this.isRunning() || this.ui.hasBlockingRequest() || this.listeners.size > 0) {
        this.resetIdleTimer();
        return;
      }
      void this.dispose();
    }, timeoutMinutes * 60_000);
    this.idleTimer.unref?.();
  }
}

