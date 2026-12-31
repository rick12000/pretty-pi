import fs from "node:fs";
import path from "node:path";
import {
  getAgentDir,
  SessionManager,
  type SessionHeader,
} from "@earendil-works/pi-coding-agent";
import {
  extractTextFromRawContent,
  folderLabelFromPath,
  formatSessionTitle,
} from "../../shared/content.js";
import type {
  SessionRuntimeStatus,
  SessionSearchResult,
  SessionSummary,
} from "../../shared/contracts.js";
import {
  getArchivedSessionIds,
  removeArchivedSessionId,
} from "../settings-store.js";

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
  const summary: Omit<SessionSummary, "archived" | "runtime"> = {
    id: header.id,
    path: filePath,
    cwd,
    projectName: folderLabelFromPath(cwd),
    name: sessionName,
    title: formatSessionTitle(sessionName || firstMessage),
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
      if (!content.toLowerCase().includes(trimmed)) continue;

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
              snippet =
                (start > 0 ? "…" : "") +
                text.slice(start, end).replace(/\s+/g, " ") +
                (end < text.length ? "…" : "");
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

export function renameSessionOnDisk(filePath: string, newName: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const manager = SessionManager.open(filePath, path.dirname(filePath));
  manager.appendSessionInfo(newName.trim());
  invalidateSessionFileCache(filePath);
  return true;
}

export function deleteSessionOnDisk(
  sessionId: string,
  filePath: string,
  agentDir = getAgentDir(),
): boolean {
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
    const header = manager.getHeader();
    const cwd = header?.cwd ?? process.cwd();
    const fresh = SessionManager.create(cwd, sessionDir);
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
