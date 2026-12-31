export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export const THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

export const SAFE_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

export function isSafeRasterImageMimeType(mimeType: unknown): boolean {
  return typeof mimeType === "string" && SAFE_RASTER_IMAGE_MIMES.has(mimeType.toLowerCase());
}

export function extractTextFromRawContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("\n");
}

export type RunningSendBehavior = "queue" | "steer";
export type ThemePreference = "dark" | "light" | "system";

export interface ImageAttachmentInput {
  data: string;
  mimeType: string;
  name?: string;
}

export interface LocalModelInfo {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  vision: boolean;
  contextWindow: number;
  maxTokens: number;
  baseUrl: string;
  defaultThinking?: ThinkingLevel;
  supportedThinkingLevels: ThinkingLevel[];
}

export type SessionRuntimeState =
  | "idle"
  | "running"
  | "awaiting_input"
  | "compacting"
  | "error";

export interface SessionRuntimeStatus {
  state: SessionRuntimeState;
  startedAt: number | null;
  queuedSteeringCount: number;
  queuedFollowUpCount: number;
  lastError?: string;
}

export interface SessionSummary {
  id: string;
  path: string;
  cwd: string;
  projectName: string;
  name?: string;
  title: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  parentSessionId?: string;
  archived: boolean;
  ephemeral?: boolean;
  runtime: SessionRuntimeStatus;
}

export type DisplayContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; data?: string; mimeType: string; url?: string }
  | {
      type: "toolCall";
      toolCallId: string;
      toolName: string;
      input: Record<string, unknown>;
      rawInput?: string;
    };

export type AssistantDeltaEvent =
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; content: string }
  | { type: "text_start"; contentIndex: number }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "text_end"; contentIndex: number; content: string }
  | { type: "toolcall_start"; contentIndex: number; id?: string; toolName?: string }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; id?: string; toolName?: string }
  | {
      type: "toolcall_end";
      contentIndex: number;
      toolCall: { toolCallId: string; toolName: string; input: Record<string, unknown> };
    };

export interface MessageUsageInfo {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

export interface SiblingBranchInfo {
  index: number;
  total: number;
  branchLeafIds: string[];
}

export interface DisplayMessage {
  id: string;
  parentId?: string | null;
  role:
    | "user"
    | "assistant"
    | "toolResult"
    | "bashExecution"
    | "custom"
    | "compactionSummary"
    | "branchSummary";
  timestamp: number;
  content: DisplayContentBlock[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: Record<string, unknown>;
  model?: string;
  provider?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: MessageUsageInfo;
  command?: string;
  output?: string;
  exitCode?: number | null;
  cancelled?: boolean;
  truncated?: boolean;
  summary?: string;
  tokensBefore?: number;
  fromHook?: boolean;
  customType?: string;
  display?: boolean;
  siblingBranches?: SiblingBranchInfo;
  durationMs?: number;
}

export interface QueuedPromptItem {
  id: string;
  behavior: RunningSendBehavior;
  text: string;
  imageCount: number;
  createdAt: number;
}

export interface ActiveToolExecution {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  startedAt: number;
  partialOutput?: string;
  isError?: boolean;
}

export interface ContextUsageInfo {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface SlashCommandItem {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill" | "builtin";
  path?: string;
}

export interface ArgumentCompletionItem {
  value: string;
  label: string;
  description?: string;
}

export interface ExtensionWidgetItem {
  key: string;
  lines: string[];
  placement: "aboveEditor" | "belowEditor";
}

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  id: number;
  subject: string;
  activeForm?: string;
  status: TodoStatus;
  blockedBy?: number[];
}

export interface TodoSnapshot {
  tasks: TodoItem[];
  totalCount: number;
  completedCount: number;
}

export type ExtensionUiRequest =
  | {
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
      expiresAt?: number;
    }
  | {
      id: string;
      method: "confirm";
      title: string;
      message: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      id: string;
      method: "editor";
      title: string;
      prefill?: string;
    }
  | {
      id: string;
      method: "custom";
      lines: string[];
      fullscreen?: boolean;
    };

export type ExtensionUiResponse =
  | { id: string; value: string }
  | { id: string; confirmed: boolean }
  | { id: string; cancelled: true };

export interface ExtensionNotice {
  id: string;
  message: string;
  level: "info" | "warning" | "error";
  timestamp: number;
}

export interface ProjectTrustInfo {
  cwd: string;
  requiresTrust: boolean;
  trusted: boolean;
  decision: boolean | null;
  decisionPath?: string;
  inherited: boolean;
}

export interface SessionStreamSnapshot {
  sessionId: string;
  ephemeral?: boolean;
  noWebAccess?: boolean;
  noCommandGate?: boolean;
  messages?: DisplayMessage[];
  leafId?: string | null;
  runtime: SessionRuntimeStatus;
  streamingMessage: DisplayMessage | null;
  activeTools: ActiveToolExecution[];
  queuedPrompts: QueuedPromptItem[];
  pendingUiRequest: ExtensionUiRequest | null;
  extensionWidgets: ExtensionWidgetItem[];
  extensionHeader: string[] | null;
  todos?: TodoSnapshot | null;
  notices: ExtensionNotice[];
  model: { provider: string; id: string } | null;
  thinkingLevel: ThinkingLevel;
  contextUsage: ContextUsageInfo | null;
}

export interface SessionDetailResponse {
  session: SessionSummary;
  ephemeral?: boolean;
  noWebAccess?: boolean;
  noCommandGate?: boolean;
  messages: DisplayMessage[];
  leafId: string | null;
  model: { provider: string; id: string } | null;
  thinkingLevel: ThinkingLevel;
  contextUsage: ContextUsageInfo | null;
  todos?: TodoSnapshot | null;
  projectTrust: ProjectTrustInfo;
  runtimeSnapshot: SessionStreamSnapshot;
}

export type SessionStreamEvent =
  | { type: "snapshot"; snapshot: SessionStreamSnapshot }
  | { type: "runtime_status"; runtime: SessionRuntimeStatus }
  | { type: "message_start"; message: DisplayMessage }
  | { type: "message_delta"; messageId: string; delta: AssistantDeltaEvent }
  | { type: "message_end"; message: DisplayMessage }
  | { type: "transcript_reload"; reason: string; leafId: string | null }
  | { type: "tool_execution_start"; tool: ActiveToolExecution }
  | { type: "tool_execution_update"; toolCallId: string; partialOutput: string }
  | { type: "tool_execution_end"; toolCallId: string; isError: boolean; resultText?: string }
  | { type: "queue_updated"; queuedPrompts: QueuedPromptItem[] }
  | { type: "extension_ui_request"; request: ExtensionUiRequest }
  | { type: "extension_ui_closed"; id: string }
  | { type: "extension_notice"; notice: ExtensionNotice }
  | {
      type: "extension_displays";
      widgets: ExtensionWidgetItem[];
      header: string[] | null;
    }
  | { type: "todos_updated"; todos: TodoSnapshot | null }
  | {
      type: "state_changed";
      model: { provider: string; id: string } | null;
      thinkingLevel: ThinkingLevel;
      contextUsage: ContextUsageInfo | null;
    }
  | { type: "session_replaced"; newSessionId: string };

export type GlobalStreamEvent =
  | {
      type: "init";
      runtimes: Record<string, SessionRuntimeStatus>;
    }
  | { type: "runtime_status"; sessionId: string; runtime: SessionRuntimeStatus }
  | { type: "sessions_changed"; reason: string; sessionId?: string };

export interface AppSettings {
  defaultRunningBehavior: RunningSendBehavior;
  theme: ThemePreference;
  defaultCwd: string;
  idleTimeoutMinutes: number;
  maxConcurrentRuns: number;
  favoriteModels: string[];
}

/**
 * Optional, non-base-Pi capabilities detected on the user's local harness.
 * Native Pi SDK features are intentionally NOT gated here — only personal
 * extensions and community packages that may be absent on another machine.
 */
export interface HarnessCapabilities {
  webAccessControl: {
    available: boolean;
    hasExtension: boolean;
    packages: string[];
  };
  commandGate: {
    available: boolean;
  };
  compactionModel: {
    available: boolean;
    model?: string;
  };
}

export interface IntegrationsOverview {
  agentDir: string;
  piVersion: string;
  defaultProvider?: string;
  defaultModel?: string;
  capabilities: HarnessCapabilities;
  localExtensions: Array<{ name: string; path: string }>;
  packages: string[];
  skills: Array<{ name: string; path: string }>;
  trustedProjects: Array<{ path: string; decision: boolean }>;
}

export interface FileSuggestionItem {
  path: string;
  relativePath: string;
  isDir: boolean;
}

export interface DirectoryEntryItem {
  name: string;
  path: string;
}

export interface SendMessagePayload {
  message: string;
  images?: ImageAttachmentInput[];
  behavior?: RunningSendBehavior;
  requestId?: string;
}

export interface CreateSessionPayload {
  cwd: string;
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  ephemeral?: boolean;
  noWebAccess?: boolean;
  noCommandGate?: boolean;
}

export interface SessionSearchResult {
  sessionId: string;
  title: string;
  cwd: string;
  projectName: string;
  modified: string;
  snippet: string;
}
