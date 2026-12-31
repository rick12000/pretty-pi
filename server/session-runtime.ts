import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir,
  initTheme,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import type {
  ActiveToolExecution,
  ArgumentCompletionItem,
  AssistantDeltaEvent,
  ContextUsageInfo,
  DisplayMessage,
  ExtensionUiResponse,
  GlobalStreamEvent,
  ImageAttachmentInput,
  QueuedPromptItem,
  RunningSendBehavior,
  SessionRuntimeStatus,
  SessionStreamEvent,
  SessionStreamSnapshot,
  SessionSummary,
  SlashCommandItem,
  ThinkingLevel,
} from "../shared/contracts.js";
import { extractTextFromRawContent, THINKING_LEVELS } from "../shared/contracts.js";
import { applyAssistantDelta } from "../shared/streaming-reducer.js";
import { ExtensionUiHost } from "./extension-ui-host.js";
import {
  buildWebAccessOverrides,
  detectHarnessCapabilities,
  disableCommandGateForSession,
} from "./harness-capabilities.js";
import { ensurePiHttpDispatcher } from "./http-dispatcher.js";
import {
  getDefaultLocalModel,
  isAllowedLocalModel,
} from "./local-models.js";
import { getProjectTrustInfo, projectTrustReloadOptions } from "./security.js";
import {
  buildSessionTranscript,
  invalidateSessionFileCache,
  NO_COMMAND_GATE_CUSTOM_TYPE,
  NO_WEB_ACCESS_CUSTOM_TYPE,
  normalizeRawMessageToDisplay,
  parseTodoStateFromBranch,
  readNoCommandGateFlag,
  readNoWebAccessFlag,
  resolveSessionFilePath,
  TODO_STATE_ENTRY_TYPE,
} from "./session-store.js";
import { getAppSettings, recordRecentWorkspace, saveRoundDuration } from "./settings-store.js";

const MESSAGE_UPDATE_COALESCE_MS = 33;
const TOOL_UPDATE_COALESCE_MS = 150;
const REQUEST_ID_TTL_MS = 60_000;

export class RuntimeError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code?: string,
  ) {
    super(message);
  }
}

interface TrackedQueuedPrompt {
  id: string;
  behavior: RunningSendBehavior;
  text: string;
  images?: ImageContent[];
  createdAt: number;
}

type SessionListener = (event: SessionStreamEvent) => void;
type GlobalListener = (event: GlobalStreamEvent) => void;

function toSdkImages(images?: ImageAttachmentInput[]): ImageContent[] | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({
    type: "image" as const,
    data: img.data,
    mimeType: img.mimeType,
  }));
}

function extractToolUpdateText(partialResult: unknown): string {
  if (!partialResult || typeof partialResult !== "object") return "";
  const content = (partialResult as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (item && typeof item === "object" && (item as { type?: unknown }).type === "text") {
      const text = (item as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("\n");
}

function toContextUsage(session: AgentSession): ContextUsageInfo | null {
  try {
    const usage = session.getContextUsage();
    if (!usage) return null;
    return {
      tokens: usage.tokens,
      contextWindow: usage.contextWindow,
      percent: usage.percent,
    };
  } catch {
    return null;
  }
}

/**
 * Projects a Pi SDK `assistantMessageEvent` into our lean wire `AssistantDeltaEvent`,
 * matching `pi-web/lib/agent-event-wire.ts` (including extracting toolCall id/name
 * from `partial.content[contentIndex]` when omitted on start/delta).
 */
function toAssistantDeltaEvent(raw: unknown): AssistantDeltaEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const ev = raw as Record<string, unknown>;
  const type = ev.type;
  const contentIndex = typeof ev.contentIndex === "number" ? ev.contentIndex : -1;
  if (contentIndex < 0) return null;

  const extractToolMeta = (): { id?: string; toolName?: string } => {
    const partial = ev.partial as { content?: unknown } | undefined;
    if (!partial || !Array.isArray(partial.content)) return {};
    const block = partial.content[contentIndex];
    if (!block || typeof block !== "object") return {};
    const b = block as Record<string, unknown>;
    const id =
      typeof b.id === "string"
        ? b.id
        : typeof b.toolCallId === "string"
          ? b.toolCallId
          : undefined;
    const toolName =
      typeof b.name === "string"
        ? b.name
        : typeof b.toolName === "string"
          ? b.toolName
          : undefined;
    return { id, toolName };
  };

  switch (type) {
    case "thinking_start":
      return { type: "thinking_start", contentIndex };
    case "thinking_delta":
      return typeof ev.delta === "string"
        ? { type: "thinking_delta", contentIndex, delta: ev.delta }
        : null;
    case "thinking_end":
      return typeof ev.content === "string"
        ? { type: "thinking_end", contentIndex, content: ev.content }
        : null;
    case "text_start":
      return { type: "text_start", contentIndex };
    case "text_delta":
      return typeof ev.delta === "string"
        ? { type: "text_delta", contentIndex, delta: ev.delta }
        : null;
    case "text_end":
      return typeof ev.content === "string"
        ? { type: "text_end", contentIndex, content: ev.content }
        : null;
    case "toolcall_start": {
      const meta = extractToolMeta();
      return {
        type: "toolcall_start",
        contentIndex,
        id: typeof ev.id === "string" ? ev.id : meta.id,
        toolName: typeof ev.toolName === "string" ? ev.toolName : meta.toolName,
      };
    }
    case "toolcall_delta": {
      if (typeof ev.delta !== "string") return null;
      const meta = extractToolMeta();
      return {
        type: "toolcall_delta",
        contentIndex,
        delta: ev.delta,
        id: typeof ev.id === "string" ? ev.id : meta.id,
        toolName: typeof ev.toolName === "string" ? ev.toolName : meta.toolName,
      };
    }
    case "toolcall_end": {
      const tc = ev.toolCall as Record<string, unknown> | undefined;
      if (!tc || typeof tc !== "object") return null;
      const toolCallId =
        typeof tc.id === "string"
          ? tc.id
          : typeof tc.toolCallId === "string"
            ? tc.toolCallId
            : `tc-${contentIndex}`;
      const toolName =
        typeof tc.name === "string"
          ? tc.name
          : typeof tc.toolName === "string"
            ? tc.toolName
            : "tool";
      const input =
        tc.arguments && typeof tc.arguments === "object" && !Array.isArray(tc.arguments)
          ? (tc.arguments as Record<string, unknown>)
          : tc.input && typeof tc.input === "object" && !Array.isArray(tc.input)
            ? (tc.input as Record<string, unknown>)
            : {};
      return {
        type: "toolcall_end",
        contentIndex,
        toolCall: { toolCallId, toolName, input },
      };
    }
    default:
      return null;
  }
}

type CoalesceableDelta = Extract<
  AssistantDeltaEvent,
  { type: "thinking_delta" | "text_delta" | "toolcall_delta" }
>;

function isCoalesceableDelta(delta: AssistantDeltaEvent): delta is CoalesceableDelta {
  return (
    delta.type === "thinking_delta" ||
    delta.type === "text_delta" ||
    delta.type === "toolcall_delta"
  );
}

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
  private startedAt: number | null = null;
  private lastError: string | undefined;
  private lastTodosKey = "null";
  private liveMsgCounter = 0;
  private currentAssistantMsgId: string | null = null;
  private unsubscribeSdk: (() => void) | null = null;
  private deltaWindowTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDelta: { messageId: string; delta: CoalesceableDelta } | null = null;
  private promptAdmissionTail: Promise<void> = Promise.resolve();
  private toolUpdateTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingToolOutputs = new Map<string, string>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private extensionsBound = false;
  private bindingPromise: Promise<void> | null = null;
  private alive = true;
  private closing = false;
  private everExistedOnDisk = false;
  private lastKnownDiskMtimeMs = 0;
  private lastKnownDiskSize = -1;
  private internalWriteDepth = 0;
  private compactionWriteActive = false;
  private fileWatcher: fs.FSWatcher | null = null;
  private fileWatchDebounce: ReturnType<typeof setTimeout> | null = null;
  private readonly onRuntimeChange: () => void;
  private readonly onSessionsChanged: (reason: string) => void;
  private readonly onDisposeSelf: () => void;
  private readonly onExternalDiskChange: () => void;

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
    this.onExternalDiskChange = callbacks.onExternalDiskChange;

    this.ui = new ExtensionUiHost({
      isAlive: () => this.isAlive(),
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
    if (this.ephemeral) return;
    const file = this.sessionFile;
    if (!file) return;
    try {
      const stat = fs.statSync(file);
      this.everExistedOnDisk = true;
      this.lastKnownDiskMtimeMs = stat.mtimeMs;
      this.lastKnownDiskSize = stat.size;
      if (this.listeners.size > 0 && !this.fileWatcher) {
        this.startFileWatcher();
      }
    } catch {
      // file not created on disk yet
    }
  }

  /**
   * Returns true if another process (e.g. the `pi` CLI in a terminal) modified
   * this session's `.jsonl` file on disk while this LiveSession is idle.
   */
  hasExternalDiskChange(): boolean {
    if (
      this.ephemeral ||
      !this.isAlive() ||
      this.isRunning() ||
      this.internalWriteDepth > 0 ||
      this.compactionWriteActive
    ) {
      return false;
    }
    const file = this.sessionFile;
    if (!file) return false;
    try {
      const stat = fs.statSync(file);
      this.everExistedOnDisk = true;
      if (this.lastKnownDiskSize === -1) return true;
      return stat.mtimeMs !== this.lastKnownDiskMtimeMs || stat.size !== this.lastKnownDiskSize;
    } catch {
      return false;
    }
  }

  private startFileWatcher(): void {
    if (this.ephemeral || this.fileWatcher || !this.isAlive()) return;
    const file = this.sessionFile;
    if (!file || !fs.existsSync(file)) return;
    try {
      const watcher = fs.watch(file, { persistent: false }, () => {
        if (!this.isAlive() || this.isRunning()) return;
        if (this.fileWatchDebounce) clearTimeout(this.fileWatchDebounce);
        this.fileWatchDebounce = setTimeout(() => {
          this.fileWatchDebounce = null;
          if (!this.isAlive() || this.isRunning()) return;
          if (this.hasExternalDiskChange()) {
            this.onExternalDiskChange();
          }
        }, 350);
        this.fileWatchDebounce.unref?.();
      });
      watcher.on("error", () => this.stopFileWatcher());
      this.fileWatcher = watcher;
    } catch {
      // fs.watch unavailable for this file
    }
  }

  private stopFileWatcher(): void {
    if (this.fileWatchDebounce) {
      clearTimeout(this.fileWatchDebounce);
      this.fileWatchDebounce = null;
    }
    if (this.fileWatcher) {
      try {
        this.fileWatcher.close();
      } catch {
        // ignore
      }
      this.fileWatcher = null;
    }
  }

  isDeletedOnDisk(): boolean {
    if (this.ephemeral) return false;
    const file = this.sessionFile;
    if (!file) return false;
    if (fs.existsSync(file)) {
      this.everExistedOnDisk = true;
      return false;
    }
    return this.everExistedOnDisk;
  }

  getTransientSummary(): SessionSummary | null {
    if (this.ephemeral) return null;
    const file = this.sessionFile;
    if (file && fs.existsSync(file)) {
      this.everExistedOnDisk = true;
      return null;
    }
    // If the session previously existed on disk and was deleted externally (e.g. via pi CLI),
    // never resurface it as a "New conversation" ghost row.
    if (this.everExistedOnDisk) return null;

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
    const rawTitle = (name || firstMessage || "New conversation").replace(/\s+/g, " ").trim();
    const title = rawTitle.length > 72 ? `${rawTitle.slice(0, 71)}…` : rawTitle;
    return {
      id: this.id,
      path: file,
      cwd,
      projectName: path.basename(cwd.replace(/[\\/]+$/, "")) || cwd || "Workspace",
      name,
      title,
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
    this.startFileWatcher();
    if (!alreadySubscribed) {
      listener({ type: "snapshot", snapshot: this.getSnapshot() });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopFileWatcher();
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
        release();
        void this.runCompaction(customInstructions);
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

      // Idle session: enforce local model check and concurrency limit
      const currentModel = this.getModel();
      if (currentModel && !isAllowedLocalModel(currentModel.provider, currentModel.id)) {
        throw new RuntimeError(
          `Model ${currentModel.provider}/${currentModel.id} is not an allowed local loopback model.`,
          403,
          "non_local_model",
        );
      }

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
            if (!this.ephemeral && !this.everExistedOnDisk) {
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
    const idx = this.queuedPrompts.findIndex((q) => q.id === queueId);
    if (idx === -1) return this.getQueuedPromptItems();

    const remaining = this.queuedPrompts.filter((q) => q.id !== queueId);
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
      } catch {
        this.queuedPrompts = this.queuedPrompts.filter((q) => q.id !== item.id);
      }
    }

    const items = this.getQueuedPromptItems();
    this.emit({ type: "queue_updated", queuedPrompts: items });
    this.broadcastRuntime();
    return items;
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
      // next message starts on a clean AgentSession instance.
      this.pendingPromptCount = 0;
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
    this.startedAt = null;
    this.broadcastRuntime();
  }

  async runCompaction(customInstructions?: string): Promise<void> {
    if (this.isRunning()) {
      throw new RuntimeError("Cannot compact while agent is running", 409);
    }
    await this.waitForExtensions();
    this.lastError = undefined;
    this.startedAt = Date.now();
    this.broadcastRuntime();
    try {
      await this.session.compact(customInstructions);
    } catch (err) {
      // session.compact() already emits compaction_end with errorMessage for non-abort failures
      const msg = err instanceof Error ? err.message : String(err);
      if (!/abort|cancel/i.test(msg) && !this.ui.getNotices().some((n) => n.message.includes(msg))) {
        this.ui.pushNotice(`Compaction failed: ${msg}`, "warning");
      }
    } finally {
      this.compactionWriteActive = false;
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
    if (!isAllowedLocalModel(provider, modelId)) {
      throw new RuntimeError(
        `Model "${provider}/${modelId}" is not an allowed local loopback model.`,
        403,
        "non_local_model",
      );
    }
    const found = this.session.modelRuntime.getModel(provider, modelId);
    if (!found) {
      throw new RuntimeError(`Model "${provider}/${modelId}" not found in Pi registry.`, 404);
    }
    this.internalWriteDepth++;
    try {
      await this.session.setModel(found);
      if (!this.ephemeral) {
        this.syncDiskWatermark();
        invalidateSessionFileCache(this.sessionFile);
      }
      this.emitStateChanged();
    } finally {
      this.internalWriteDepth = Math.max(0, this.internalWriteDepth - 1);
    }
  }

  setThinkingLevel(level: ThinkingLevel): void {
    if (!(THINKING_LEVELS as readonly string[]).includes(level)) {
      throw new RuntimeError(`Invalid thinking level: ${level}`, 400);
    }
    this.internalWriteDepth++;
    try {
      this.session.setThinkingLevel(level);
      if (!this.ephemeral) {
        this.syncDiskWatermark();
        invalidateSessionFileCache(this.sessionFile);
      }
      this.emitStateChanged();
    } finally {
      this.internalWriteDepth = Math.max(0, this.internalWriteDepth - 1);
    }
  }

  rename(name: string): void {
    if (this.ephemeral) {
      throw new RuntimeError("Anonymous sessions cannot be renamed", 409, "ephemeral_session");
    }
    this.internalWriteDepth++;
    try {
      this.session.setSessionName(name.trim());
      this.syncDiskWatermark();
      invalidateSessionFileCache(this.sessionFile);
      this.onSessionsChanged("rename");
    } finally {
      this.internalWriteDepth = Math.max(0, this.internalWriteDepth - 1);
    }
  }

  async navigateTree(targetId: string): Promise<{ cancelled: boolean; editorText?: string }> {
    if (this.isRunning()) {
      throw new RuntimeError("Cannot switch branch while agent is running", 409);
    }
    await this.waitForExtensions();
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

  async dispose(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.stopFileWatcher();
    if (this.ephemeralDisconnectTimer) {
      clearTimeout(this.ephemeralDisconnectTimer);
      this.ephemeralDisconnectTimer = null;
    }
    this.ephemeralRoundDurations.clear();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.deltaWindowTimer) clearTimeout(this.deltaWindowTimer);
    for (const timer of this.toolUpdateTimers.values()) clearTimeout(timer);
    this.toolUpdateTimers.clear();
    this.pendingToolOutputs.clear();
    this.ui.dispose();
    this.unsubscribeSdk?.();
    this.unsubscribeSdk = null;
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
          this.sendAssistantDelta(msgId, delta);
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
        this.scheduleToolUpdateBroadcast(event.toolCallId, partialOutput);
        break;
      }
      case "tool_execution_end": {
        this.clearToolUpdateTimer(event.toolCallId);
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
        this.compactionWriteActive = true;
        this.broadcastRuntime();
        this.emitStateChanged();
        break;
      }
      case "compaction_end": {
        this.compactionWriteActive = false;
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
    const next: TrackedQueuedPrompt[] = [];
    const available = [...this.queuedPrompts];

    const takeMatch = (behavior: RunningSendBehavior, text: string): TrackedQueuedPrompt => {
      const idx = available.findIndex((q) => q.behavior === behavior && q.text === text);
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

  /**
   * Mirrors `pi-web/lib/agent-event-stream.ts`:
   * - `*_start` / `*_end` flush any buffered delta and emit immediately (0ms).
   * - The first `*_delta` after a quiet window emits immediately (0ms first-token latency)
   *   and opens a 33ms coalescing window for rapid subsequent tokens of the same block.
   */
  private sendAssistantDelta(messageId: string, delta: AssistantDeltaEvent): void {
    if (!isCoalesceableDelta(delta)) {
      this.flushPendingDelta();
      this.emit({ type: "message_delta", messageId, delta });
      return;
    }

    if (!this.deltaWindowTimer) {
      this.emit({ type: "message_delta", messageId, delta });
      this.deltaWindowTimer = setTimeout(() => this.endDeltaWindow(), MESSAGE_UPDATE_COALESCE_MS);
      return;
    }

    if (
      this.pendingDelta &&
      this.pendingDelta.messageId === messageId &&
      this.pendingDelta.delta.type === delta.type &&
      this.pendingDelta.delta.contentIndex === delta.contentIndex
    ) {
      this.pendingDelta = {
        messageId,
        delta: {
          ...this.pendingDelta.delta,
          ...delta,
          delta: this.pendingDelta.delta.delta + delta.delta,
        } as CoalesceableDelta,
      };
      return;
    }

    this.flushPendingDelta();
    this.pendingDelta = { messageId, delta };
  }

  private endDeltaWindow(): void {
    this.deltaWindowTimer = null;
    if (!this.pendingDelta) return;
    const item = this.pendingDelta;
    this.pendingDelta = null;
    this.emit({ type: "message_delta", messageId: item.messageId, delta: item.delta });
    this.deltaWindowTimer = setTimeout(() => this.endDeltaWindow(), MESSAGE_UPDATE_COALESCE_MS);
  }

  private flushPendingDelta(): void {
    if (this.deltaWindowTimer) {
      clearTimeout(this.deltaWindowTimer);
      this.deltaWindowTimer = null;
    }
    if (this.pendingDelta) {
      const item = this.pendingDelta;
      this.pendingDelta = null;
      this.emit({ type: "message_delta", messageId: item.messageId, delta: item.delta });
    }
  }

  private scheduleToolUpdateBroadcast(toolCallId: string, partialOutput: string): void {
    this.pendingToolOutputs.set(toolCallId, partialOutput);
    if (this.toolUpdateTimers.has(toolCallId)) return;
    const timer = setTimeout(() => {
      this.toolUpdateTimers.delete(toolCallId);
      const output = this.pendingToolOutputs.get(toolCallId);
      this.pendingToolOutputs.delete(toolCallId);
      if (output !== undefined) {
        this.emit({ type: "tool_execution_update", toolCallId, partialOutput: output });
      }
    }, TOOL_UPDATE_COALESCE_MS);
    this.toolUpdateTimers.set(toolCallId, timer);
  }

  private clearToolUpdateTimer(toolCallId: string): void {
    const timer = this.toolUpdateTimers.get(toolCallId);
    if (timer) clearTimeout(timer);
    this.toolUpdateTimers.delete(toolCallId);
    this.pendingToolOutputs.delete(toolCallId);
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
        `Maximum concurrent runs (${maxRuns}) reached for the local Llama server. Wait for an active run to finish or raise the limit in Settings.`,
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

  async ensureSession(sessionId: string): Promise<LiveSession> {
    const reloadInflight = this.reloadLocks.get(sessionId);
    if (reloadInflight) return reloadInflight;

    const existing = this.getLiveSession(sessionId);
    if (existing) {
      if (!existing.hasExternalDiskChange()) return existing;
      return this.reloadExternalSession(sessionId);
    }

    const inflight = this.startLocks.get(sessionId);
    if (inflight) return inflight;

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
    const cwd = path.resolve(options.cwd);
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
    const live = this.liveSessions.get(sessionId);
    if (live) {
      await live.dispose();
    }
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
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
    });

    if (effectiveNoCommandGate) {
      disableCommandGateForSession(services);
    }

    // Resolve an allowed local model (never fall back to a cloud provider)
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
          const freshHeader = fresh.getHeader();
          if (freshFile && freshHeader) {
            fs.mkdirSync(path.dirname(freshFile), { recursive: true });
            const hdr = parentFile ? { ...freshHeader, parentSession: parentFile } : freshHeader;
            fs.writeFileSync(freshFile, `${JSON.stringify(hdr)}\n`, "utf8");
          }
          if (effectiveNoWebAccess) {
            fresh.appendCustomEntry(NO_WEB_ACCESS_CUSTOM_TYPE, { disabled: true });
          }
          if (effectiveNoCommandGate) {
            fresh.appendCustomEntry(NO_COMMAND_GATE_CUSTOM_TYPE, { disabled: true });
          }
          if (setup) await setup(fresh);
          if (!freshFile) return null;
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
