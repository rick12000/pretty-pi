import fs from "node:fs";
import path from "node:path";
import {
  getAgentDir,
  SessionManager,
  type SessionEntry,
  type SessionHeader,
} from "@earendil-works/pi-coding-agent";
import type {
  DisplayContentBlock,
  DisplayMessage,
  SessionRuntimeStatus,
  SessionSearchResult,
  SessionSummary,
  SiblingBranchInfo,
  ThinkingLevel,
  TodoItem,
  TodoSnapshot,
} from "../shared/contracts.js";
import { extractTextFromRawContent, THINKING_LEVELS } from "../shared/contracts.js";
import { getArchivedSessionIds, getRoundDurations, removeArchivedSessionId } from "./settings-store.js";

const IDLE_RUNTIME: SessionRuntimeStatus = {
  state: "idle",
  startedAt: null,
  queuedSteeringCount: 0,
  queuedFollowUpCount: 0,
};

interface CachedFileMeta {
  mtimeMs: number;
  size: number;
  summary: Omit<SessionSummary, "archived" | "runtime">;
}

const fileMetaCache = new Map<string, CachedFileMeta>();
const sessionIdToPath = new Map<string, string>();
const missingSessionIds = new Map<string, number>();
const MISSING_SESSION_TTL_MS = 3_000;
const MAX_SEARCH_FILE_BYTES = 16 * 1024 * 1024;

export const NO_WEB_ACCESS_CUSTOM_TYPE = "pretty-pi:no-web-access";
export const NO_COMMAND_GATE_CUSTOM_TYPE = "pretty-pi:no-command-gate";
export const TODO_STATE_ENTRY_TYPE = "rpiv-todo-state";

const TODO_RAW_STATUSES = new Set(["pending", "in_progress", "completed", "deleted"]);

interface RawTodoTask {
  id: number;
  subject: string;
  activeForm?: string;
  status: "pending" | "in_progress" | "completed" | "deleted";
  blockedBy?: number[];
}

function isRawTodoDetails(value: unknown): value is { tasks: RawTodoTask[]; nextId: number } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.tasks) || !Number.isSafeInteger(v.nextId)) return false;
  for (const item of v.tasks) {
    if (!item || typeof item !== "object") return false;
    const t = item as Record<string, unknown>;
    if (!Number.isSafeInteger(t.id) || typeof t.subject !== "string") return false;
    if (!TODO_RAW_STATUSES.has(t.status as string)) return false;
    if (t.activeForm !== undefined && typeof t.activeForm !== "string") return false;
    if (
      t.blockedBy !== undefined &&
      (!Array.isArray(t.blockedBy) || !t.blockedBy.every((id) => Number.isSafeInteger(id)))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Replays `@juicesharp/rpiv-todo` task state strictly from a single session's branch
 * (avoiding the package's module-level `activeRenderSession` singleton).
 * Matches `rpiv-todo/state/replay.ts`: `rpiv-todo-state` custom entries take precedence
 * over `todo` toolResult details when present; last valid write wins.
 */
export function parseTodoStateFromBranch(
  manager: SessionManager,
  requestedLeafId?: string | null,
): TodoSnapshot | null {
  const effectiveLeafId =
    requestedLeafId && manager.getEntry(requestedLeafId)
      ? requestedLeafId
      : manager.getLeafId();
  const branchEntries = effectiveLeafId ? manager.getBranch(effectiveLeafId) : manager.getBranch();

  let fromEntries: RawTodoTask[] | undefined;
  let fromToolResults: RawTodoTask[] | undefined;

  for (const entry of branchEntries) {
    if (entry.type === "custom") {
      if (entry.customType === TODO_STATE_ENTRY_TYPE && isRawTodoDetails(entry.data)) {
        fromEntries = entry.data.tasks;
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const msg = entry.message as unknown as {
      role?: string;
      toolName?: string;
      details?: unknown;
    };
    if (msg?.role !== "toolResult" || msg.toolName !== "todo") continue;
    if (isRawTodoDetails(msg.details)) {
      fromToolResults = msg.details.tasks;
    }
  }

  const rawTasks = fromEntries ?? fromToolResults;
  if (!rawTasks) return null;

  const tasks: TodoItem[] = [];
  let completedCount = 0;
  for (const t of rawTasks) {
    if (t.status === "deleted") continue;
    if (t.status === "completed") completedCount++;
    const item: TodoItem = {
      id: t.id,
      subject: t.subject,
      status: t.status,
    };
    if (t.activeForm) item.activeForm = t.activeForm;
    if (t.blockedBy && t.blockedBy.length > 0) item.blockedBy = [...t.blockedBy];
    tasks.push(item);
  }

  if (tasks.length === 0) return null;
  return {
    tasks,
    totalCount: tasks.length,
    completedCount,
  };
}

function hasDisabledCustomEntry(manager: SessionManager, customType: string): boolean {
  for (const entry of manager.getEntries()) {
    if (
      entry.type === "custom" &&
      entry.customType === customType &&
      (entry.data as { disabled?: unknown } | undefined)?.disabled === true
    ) {
      return true;
    }
  }
  return false;
}

export function readNoWebAccessFlag(manager: SessionManager): boolean {
  return hasDisabledCustomEntry(manager, NO_WEB_ACCESS_CUSTOM_TYPE);
}

export function readNoCommandGateFlag(manager: SessionManager): boolean {
  return hasDisabledCustomEntry(manager, NO_COMMAND_GATE_CUSTOM_TYPE);
}

export function getSessionsRootDir(agentDir = getAgentDir()): string {
  return path.join(agentDir, "sessions");
}

function projectNameFromCwd(cwd: string): string {
  if (!cwd) return "Workspace";
  const cleaned = cwd.replace(/[\\/]+$/, "");
  const base = path.basename(cleaned);
  return base || cleaned;
}

export function normalizeRawMessageToDisplay(
  raw: Record<string, unknown>,
  entryId: string,
  parentId?: string | null,
): DisplayMessage {
  const role = String(raw.role || "assistant") as DisplayMessage["role"];
  const timestamp = typeof raw.timestamp === "number" ? raw.timestamp : Date.now();
  const blocks: DisplayContentBlock[] = [];

  if (typeof raw.content === "string") {
    if (raw.content.length > 0) blocks.push({ type: "text", text: raw.content });
  } else if (Array.isArray(raw.content)) {
    for (const item of raw.content) {
      if (!item || typeof item !== "object") continue;
      const b = item as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        blocks.push({ type: "text", text: b.text });
      } else if (b.type === "thinking" && typeof b.thinking === "string") {
        blocks.push({ type: "thinking", thinking: b.thinking });
      } else if (b.type === "image") {
        const mimeType = typeof b.mimeType === "string" ? b.mimeType : "image/png";
        const data = typeof b.data === "string" ? b.data : undefined;
        blocks.push({ type: "image", mimeType, data });
      } else if (b.type === "toolCall") {
        const toolCallId =
          typeof b.id === "string"
            ? b.id
            : typeof b.toolCallId === "string"
              ? b.toolCallId
              : `${entryId}-tc-${blocks.length}`;
        const toolName =
          typeof b.name === "string"
            ? b.name
            : typeof b.toolName === "string"
              ? b.toolName
              : "tool";
        const args =
          b.arguments && typeof b.arguments === "object" && !Array.isArray(b.arguments)
            ? (b.arguments as Record<string, unknown>)
            : b.input && typeof b.input === "object" && !Array.isArray(b.input)
              ? (b.input as Record<string, unknown>)
              : {};
        blocks.push({ type: "toolCall", toolCallId, toolName, input: args });
      }
    }
  }

  const msg: DisplayMessage = {
    id: entryId,
    parentId: parentId ?? null,
    role,
    timestamp,
    content: blocks,
  };

  if (typeof raw.toolCallId === "string") msg.toolCallId = raw.toolCallId;
  if (typeof raw.toolName === "string") msg.toolName = raw.toolName;
  if (typeof raw.isError === "boolean") msg.isError = raw.isError;
  if (raw.details && typeof raw.details === "object" && !Array.isArray(raw.details)) {
    msg.details = raw.details as Record<string, unknown>;
  }
  if (typeof raw.model === "string") msg.model = raw.model;
  if (typeof raw.provider === "string") msg.provider = raw.provider;
  if (typeof raw.stopReason === "string") msg.stopReason = raw.stopReason;
  if (typeof raw.errorMessage === "string") msg.errorMessage = raw.errorMessage;
  if (raw.usage && typeof raw.usage === "object") {
    const u = raw.usage as Record<string, unknown>;
    msg.usage = {
      input: typeof u.input === "number" ? u.input : 0,
      output: typeof u.output === "number" ? u.output : 0,
      cacheRead: typeof u.cacheRead === "number" ? u.cacheRead : 0,
      cacheWrite: typeof u.cacheWrite === "number" ? u.cacheWrite : 0,
      totalTokens: typeof u.totalTokens === "number" ? u.totalTokens : 0,
    };
  }
  if (typeof raw.command === "string") msg.command = raw.command;
  if (typeof raw.output === "string") msg.output = raw.output;
  if (typeof raw.exitCode === "number" || raw.exitCode === null) {
    msg.exitCode = raw.exitCode as number | null;
  }
  if (typeof raw.cancelled === "boolean") msg.cancelled = raw.cancelled;
  if (typeof raw.truncated === "boolean") msg.truncated = raw.truncated;
  if (typeof raw.summary === "string") msg.summary = raw.summary;
  if (typeof raw.tokensBefore === "number") msg.tokensBefore = raw.tokensBefore;
  if (typeof raw.fromHook === "boolean") msg.fromHook = raw.fromHook;
  if (typeof raw.customType === "string") msg.customType = raw.customType;
  if (typeof raw.display === "boolean") msg.display = raw.display;

  return msg;
}

function scanSessionFile(filePath: string): Omit<SessionSummary, "archived" | "runtime"> | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  const cached = fileMetaCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    sessionIdToPath.set(cached.summary.id, filePath);
    return cached.summary;
  }

  let content: string;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const lines = content.split(/\r?\n/);
  let header: SessionHeader | null = null;
  let sessionName: string | undefined;
  let firstMessage = "";
  let messageCount = 0;
  let lastActivityMs = stat.mtimeMs;
  let isSubagentOrHidden = false;

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (!header && entry.type === "session" && typeof entry.id === "string") {
      header = entry as unknown as SessionHeader;
      const headerMs = Date.parse(header.timestamp);
      if (!Number.isNaN(headerMs)) lastActivityMs = headerMs;
      continue;
    }

    if (entry.type === "custom" && typeof entry.customType === "string") {
      if (entry.customType.includes("subagent") && entry.customType.includes("meta")) {
        isSubagentOrHidden = true;
      }
      continue;
    }

    if (entry.type === "session_info" && typeof entry.name === "string" && entry.name.trim()) {
      sessionName = entry.name.trim();
      continue;
    }

    if (entry.type === "message" && entry.message && typeof entry.message === "object") {
      const m = entry.message as Record<string, unknown>;
      if (m.role === "system") continue;
      messageCount++;
      if (typeof m.timestamp === "number" && m.timestamp > lastActivityMs) {
        lastActivityMs = m.timestamp;
      } else if (typeof entry.timestamp === "string") {
        const ts = Date.parse(entry.timestamp);
        if (!Number.isNaN(ts) && ts > lastActivityMs) lastActivityMs = ts;
      }
      if (!firstMessage && m.role === "user") {
        const text = extractTextFromRawContent(m.content).trim();
        if (text) firstMessage = text.slice(0, 240);
      }
    }
  }

  if (!header || isSubagentOrHidden) return null;

  const cwd = typeof header.cwd === "string" ? header.cwd : "";
  const titleSource = sessionName || firstMessage || "Untitled conversation";
  const singleLineTitle = titleSource.replace(/\s+/g, " ").trim();
  const title = singleLineTitle.length > 72 ? `${singleLineTitle.slice(0, 71)}…` : singleLineTitle;

  const summary: Omit<SessionSummary, "archived" | "runtime"> = {
    id: header.id,
    path: filePath,
    cwd,
    projectName: projectNameFromCwd(cwd),
    name: sessionName,
    title,
    created: header.timestamp || new Date(stat.birthtimeMs).toISOString(),
    modified: new Date(lastActivityMs).toISOString(),
    messageCount,
    firstMessage: firstMessage || "(no messages)",
    parentSessionId: header.parentSession ? path.basename(header.parentSession, ".jsonl") : undefined,
  };

  fileMetaCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
  sessionIdToPath.set(summary.id, filePath);
  return summary;
}

function collectJsonlFiles(rootDir: string): string[] {
  const files: string[] = [];
  if (!fs.existsSync(rootDir)) return files;
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(full);
      }
    }
  }
  return files;
}

export function resolveSessionFilePath(sessionId: string, agentDir = getAgentDir()): string | null {
  const cached = sessionIdToPath.get(sessionId);
  if (cached && fs.existsSync(cached)) return cached;

  const missingAt = missingSessionIds.get(sessionId);
  if (missingAt && Date.now() - missingAt < MISSING_SESSION_TTL_MS) {
    return null;
  }

  const files = collectJsonlFiles(getSessionsRootDir(agentDir));
  for (const file of files) {
    const meta = scanSessionFile(file);
    if (meta && meta.id === sessionId) {
      missingSessionIds.delete(sessionId);
      return file;
    }
  }
  missingSessionIds.set(sessionId, Date.now());
  return null;
}

export function invalidateSessionFileCache(filePath?: string): void {
  missingSessionIds.clear();
  if (filePath) {
    fileMetaCache.delete(filePath);
  } else {
    fileMetaCache.clear();
  }
}

/**
 * Reads the summary for a single session in O(1) without scanning the whole
 * `~/.pi/agent/sessions/` tree.
 */
export function readSingleSessionSummary(
  sessionId: string,
  filePath: string,
  runtime: SessionRuntimeStatus,
  agentDir = getAgentDir(),
): SessionSummary | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const meta = scanSessionFile(filePath);
  if (!meta) return null;
  const archivedIds = getArchivedSessionIds(agentDir);
  return {
    ...meta,
    archived: archivedIds.has(sessionId),
    runtime,
  };
}

export function listAllSessions(
  runtimeLookup: (sessionId: string) => SessionRuntimeStatus,
  supplementalSessions: SessionSummary[] = [],
  agentDir = getAgentDir(),
): SessionSummary[] {
  const archivedIds = getArchivedSessionIds(agentDir);
  const files = collectJsonlFiles(getSessionsRootDir(agentDir));
  const presentFiles = new Set(files);
  for (const cachedPath of fileMetaCache.keys()) {
    if (!presentFiles.has(cachedPath)) fileMetaCache.delete(cachedPath);
  }
  for (const [id, cachedPath] of sessionIdToPath) {
    if (!presentFiles.has(cachedPath)) sessionIdToPath.delete(id);
  }
  const byId = new Map<string, SessionSummary>();

  for (const sup of supplementalSessions) {
    byId.set(sup.id, {
      ...sup,
      archived: archivedIds.has(sup.id),
      runtime: runtimeLookup(sup.id),
    });
  }

  for (const file of files) {
    const meta = scanSessionFile(file);
    if (!meta) continue;
    byId.set(meta.id, {
      ...meta,
      archived: archivedIds.has(meta.id),
      runtime: runtimeLookup(meta.id),
    });
  }

  return [...byId.values()].sort((a, b) => b.modified.localeCompare(a.modified));
}

export function searchSessions(query: string, agentDir = getAgentDir()): SessionSearchResult[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const files = collectJsonlFiles(getSessionsRootDir(agentDir));
  const results: SessionSearchResult[] = [];

  for (const file of files) {
    const meta = scanSessionFile(file);
    if (!meta) continue;

    if (
      meta.title.toLowerCase().includes(trimmed) ||
      meta.projectName.toLowerCase().includes(trimmed) ||
      meta.firstMessage.toLowerCase().includes(trimmed)
    ) {
      results.push({
        sessionId: meta.id,
        title: meta.title,
        cwd: meta.cwd,
        projectName: meta.projectName,
        modified: meta.modified,
        snippet: meta.firstMessage,
      });
      continue;
    }

    try {
      const stat = fs.statSync(file);
      if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
      const content = fs.readFileSync(file, "utf8");
      const lower = content.toLowerCase();
      const idx = lower.indexOf(trimmed);
      if (idx === -1) continue;
      // Find matching message text cleanly
      let snippet = meta.firstMessage;
      for (const line of content.split(/\r?\n/)) {
        if (!line.toLowerCase().includes(trimmed)) continue;
        try {
          const parsed = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
          if (parsed.type === "message" && parsed.message) {
            const text = extractTextFromRawContent(parsed.message.content);
            const pos = text.toLowerCase().indexOf(trimmed);
            if (pos !== -1) {
              const start = Math.max(0, pos - 40);
              const end = Math.min(text.length, pos + trimmed.length + 80);
              snippet = (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");
              break;
            }
          }
        } catch {
          // ignore
        }
      }
      results.push({
        sessionId: meta.id,
        title: meta.title,
        cwd: meta.cwd,
        projectName: meta.projectName,
        modified: meta.modified,
        snippet,
      });
    } catch {
      // ignore
    }
  }

  return results.sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 40);
}

/**
 * Builds the display transcript for a given branch of a SessionManager,
 * along with sibling branch indicators on branched user turns.
 */
export function buildSessionTranscript(
  manager: SessionManager,
  requestedLeafId?: string | null,
  ephemeralDurations?: ReadonlyMap<string, number>,
): {
  messages: DisplayMessage[];
  leafId: string | null;
  model: { provider: string; id: string } | null;
  thinkingLevel: ThinkingLevel;
} {
  const allEntries = manager.getEntries();
  const effectiveLeafId = requestedLeafId && manager.getEntry(requestedLeafId)
    ? requestedLeafId
    : manager.getLeafId();
  const branchEntries = effectiveLeafId
    ? manager.getBranch(effectiveLeafId)
    : manager.getBranch();

  // Compute children map to identify sibling user branches (< 1/2 >)
  const childrenByParent = new Map<string, SessionEntry[]>();
  for (const entry of allEntries) {
    const key = entry.parentId ?? "__root__";
    const list = childrenByParent.get(key) ?? [];
    list.push(entry);
    childrenByParent.set(key, list);
  }

  // Find latest descendant leaf for any given entry id (guarded against malformed cycles)
  const newestLeafFor = (startId: string): string => {
    const visited = new Set<string>();
    let curr = startId;
    for (;;) {
      if (visited.has(curr)) return curr;
      visited.add(curr);
      const children = childrenByParent.get(curr);
      if (!children || children.length === 0) return curr;
      curr = children[children.length - 1].id;
    }
  };

  let latestModel: { provider: string; id: string } | null = null;
  let latestThinking: ThinkingLevel = "low";
  const isPersisted = manager.isPersisted();
  const savedDurations = isPersisted ? getRoundDurations() : null;
  const messages: DisplayMessage[] = [];

  for (const entry of branchEntries) {
    if (entry.type === "model_change") {
      latestModel = { provider: entry.provider, id: entry.modelId };
      continue;
    }
    if (entry.type === "thinking_level_change") {
      if ((THINKING_LEVELS as readonly string[]).includes(entry.thinkingLevel)) {
        latestThinking = entry.thinkingLevel as ThinkingLevel;
      }
      continue;
    }
    if (entry.type === "compaction") {
      messages.push({
        id: entry.id,
        parentId: entry.parentId,
        role: "compactionSummary",
        timestamp: Date.parse(entry.timestamp) || Date.now(),
        content: [{ type: "text", text: entry.summary }],
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        fromHook: entry.fromHook,
      });
      continue;
    }
    if (entry.type === "branch_summary") {
      messages.push({
        id: entry.id,
        parentId: entry.parentId,
        role: "branchSummary",
        timestamp: Date.parse(entry.timestamp) || Date.now(),
        content: [{ type: "text", text: entry.summary }],
        summary: entry.summary,
      });
      continue;
    }
    if (entry.type === "custom_message") {
      if (entry.display === false) continue;
      const text = extractTextFromRawContent(entry.content);
      messages.push({
        id: entry.id,
        parentId: entry.parentId,
        role: "custom",
        timestamp: Date.parse(entry.timestamp) || Date.now(),
        content: text ? [{ type: "text", text }] : [],
        customType: entry.customType,
        display: entry.display,
      });
      continue;
    }
    if (entry.type === "message") {
      const raw = entry.message as unknown as Record<string, unknown>;
      if (raw.role === "system") continue;
      const display = normalizeRawMessageToDisplay(raw, entry.id, entry.parentId);

      // Attach sibling branch info if this user message has siblings under the same parent
      if (display.role === "user") {
        const siblings = (childrenByParent.get(entry.parentId ?? "__root__") ?? []).filter(
          (s) => s.type === "message" && s.message.role === "user",
        );
        if (siblings.length > 1) {
          const idx = siblings.findIndex((s) => s.id === entry.id);
          const siblingInfo: SiblingBranchInfo = {
            index: idx >= 0 ? idx : 0,
            total: siblings.length,
            branchLeafIds: siblings.map((s) => newestLeafFor(s.id)),
          };
          display.siblingBranches = siblingInfo;
        }
      }

      if (display.role === "assistant") {
        if (display.provider && display.model) {
          latestModel = { provider: display.provider, id: display.model };
        }
        const storedDuration = isPersisted
          ? savedDurations?.[entry.id]
          : ephemeralDurations?.get(entry.id);
        if (typeof storedDuration === "number") {
          display.durationMs = storedDuration;
        }
      }

      messages.push(display);
    }
  }

  return {
    messages,
    leafId: effectiveLeafId,
    model: latestModel,
    thinkingLevel: latestThinking,
  };
}

export function renameSessionOnDisk(filePath: string, newName: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const manager = SessionManager.open(filePath, path.dirname(filePath));
  manager.appendSessionInfo(newName.trim());
  invalidateSessionFileCache(filePath);
  return true;
}

export function deleteSessionOnDisk(sessionId: string, filePath: string, agentDir = getAgentDir()): boolean {
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  fileMetaCache.delete(filePath);
  sessionIdToPath.delete(sessionId);
  removeArchivedSessionId(sessionId, agentDir);
  return true;
}

/**
 * Forks a session file on disk up to `beforeEntryId` (exclusive — preserving the prompt
 * text so the user can edit/resubmit in the new fork) OR up to `atEntryId` (inclusive).
 * Never mutates the original session file.
 */
export function forkSessionOnDisk(options: {
  sourceFilePath: string;
  beforeEntryId?: string;
  atEntryId?: string;
  newName?: string;
}): {
  newSessionId: string;
  newSessionFile: string;
  restoredPromptText?: string;
} {
  const { sourceFilePath, beforeEntryId, atEntryId, newName } = options;
  const sessionDir = path.dirname(sourceFilePath);
  const manager = SessionManager.open(sourceFilePath, sessionDir);

  let targetLeafId: string | null = null;
  let restoredPromptText: string | undefined;

  if (beforeEntryId) {
    const entry = manager.getEntry(beforeEntryId);
    if (!entry) throw new Error(`Entry ${beforeEntryId} not found in session`);
    if (entry.type === "message" && entry.message.role === "user") {
      restoredPromptText = extractTextFromRawContent(entry.message.content);
    }
    targetLeafId = entry.parentId;
  } else if (atEntryId) {
    const entry = manager.getEntry(atEntryId);
    if (!entry) throw new Error(`Entry ${atEntryId} not found in session`);
    targetLeafId = entry.id;
  } else {
    targetLeafId = manager.getLeafId();
  }

  let newFile: string | undefined;
  if (targetLeafId) {
    newFile = manager.createBranchedSession(targetLeafId);
  } else {
    // Forking before the very first message: create an empty child session pointing to parentSession
    const header = manager.getHeader();
    const cwd = header?.cwd ?? process.cwd();
    const fresh = SessionManager.create(cwd, sessionDir);
    // Write header explicitly so the file exists immediately
    const freshHeader = fresh.getHeader();
    const freshFile = fresh.getSessionFile();
    if (!freshFile || !freshHeader) throw new Error("Failed to initialize forked session");
    fs.mkdirSync(path.dirname(freshFile), { recursive: true });
    const headerWithParent = { ...freshHeader, parentSession: sourceFilePath };
    fs.writeFileSync(freshFile, `${JSON.stringify(headerWithParent)}\n`, "utf8");
    const reopened = SessionManager.open(freshFile, sessionDir);
    if (newName?.trim()) reopened.appendSessionInfo(newName.trim());
    invalidateSessionFileCache(freshFile);
    sessionIdToPath.set(reopened.getSessionId(), freshFile);
    return {
      newSessionId: reopened.getSessionId(),
      newSessionFile: freshFile,
      restoredPromptText,
    };
  }

  if (!newFile) {
    throw new Error("Could not create forked session file");
  }

  if (newName?.trim()) {
    manager.appendSessionInfo(newName.trim());
  }

  const newSessionId = manager.getSessionId();
  invalidateSessionFileCache(newFile);
  sessionIdToPath.set(newSessionId, newFile);
  return {
    newSessionId,
    newSessionFile: newFile,
    restoredPromptText,
  };
}

export function getIdleRuntime(): SessionRuntimeStatus {
  return { ...IDLE_RUNTIME };
}
