import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { extractTextFromRawContent } from "../../shared/content.js";
import type {
  DisplayContentBlock,
  DisplayMessage,
  SiblingBranchInfo,
  ThinkingLevel,
} from "../../shared/contracts.js";
import { THINKING_LEVELS } from "../../shared/contracts.js";
import { getRoundDurations } from "../settings-store.js";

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
  const effectiveLeafId =
    requestedLeafId && manager.getEntry(requestedLeafId)
      ? requestedLeafId
      : manager.getLeafId();
  const branchEntries = effectiveLeafId
    ? manager.getBranch(effectiveLeafId)
    : manager.getBranch();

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
