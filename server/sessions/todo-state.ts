import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { TodoItem, TodoSnapshot } from "../../shared/contracts.js";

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
