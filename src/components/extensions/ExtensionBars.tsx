import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Info,
  ListTodo,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ExtensionNotice, ExtensionWidgetItem, TodoSnapshot } from "@shared/contracts";
import { AnsiView } from "../markdown/AnsiView";

export function TodoListBar({ todos }: { todos: TodoSnapshot | null }) {
  const allCompleted = Boolean(
    todos && todos.totalCount > 0 && todos.completedCount === todos.totalCount,
  );
  const [expanded, setExpanded] = useState(!allCompleted);
  const prevAllCompletedRef = useRef(allCompleted);

  useEffect(() => {
    if (allCompleted && !prevAllCompletedRef.current) setExpanded(false);
    else if (!allCompleted && prevAllCompletedRef.current) setExpanded(true);
    prevAllCompletedRef.current = allCompleted;
  }, [allCompleted]);

  if (!todos || todos.tasks.length === 0) return null;

  const activeTask = todos.tasks.find((t) => t.status === "in_progress");
  const completedIds = new Set(
    todos.tasks.filter((t) => t.status === "completed").map((t) => t.id),
  );
  const pct = todos.totalCount > 0 ? Math.round((todos.completedCount / todos.totalCount) * 100) : 0;

  return (
    <div className="mb-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)]/60 transition-colors"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        )}
        <ListTodo
          className={`w-3.5 h-3.5 shrink-0 ${
            allCompleted ? "text-[var(--success)]" : "text-[var(--accent)]"
          }`}
        />
        <span className="font-medium text-[var(--text-primary)] shrink-0">Todos</span>
        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
          {todos.completedCount}/{todos.totalCount}
        </span>
        {!expanded && activeTask && (
          <span className="text-[11.5px] text-[var(--text-secondary)] truncate min-w-0 ml-1">
            {activeTask.activeForm || activeTask.subject}
          </span>
        )}
        <div className="ml-auto w-16 h-1 rounded-full bg-[var(--bg-canvas)] overflow-hidden shrink-0">
          <div
            className={`h-full transition-all duration-300 ${
              allCompleted ? "bg-[var(--success)]" : "bg-[var(--accent)]"
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </button>

      {expanded && (
        <ul className="m-0 px-3 pt-1 pb-2.5 space-y-1 max-h-48 overflow-y-auto border-t border-[var(--border-subtle)]/70 list-none">
          {todos.tasks.map((task) => {
            const isBlocked =
              task.status === "pending" &&
              Boolean(task.blockedBy?.some((id) => !completedIds.has(id)));
            const label =
              task.status === "in_progress" ? task.activeForm || task.subject : task.subject;
            return (
              <li key={task.id} className="flex items-start gap-2 text-xs leading-snug py-0.5">
                {task.status === "completed" ? (
                  <Check className="w-3.5 h-3.5 text-[var(--success)] shrink-0 mt-0.5" />
                ) : task.status === "in_progress" ? (
                  <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0 mt-0.5">
                    <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse-dot" />
                  </span>
                ) : (
                  <Circle className="w-3.5 h-3.5 text-[var(--text-muted)]/70 shrink-0 mt-0.5" />
                )}
                <span
                  className={`flex-1 min-w-0 break-words ${
                    task.status === "completed"
                      ? "text-[var(--text-muted)] line-through"
                      : task.status === "in_progress"
                        ? "text-[var(--text-primary)] font-medium"
                        : "text-[var(--text-secondary)]"
                  }`}
                >
                  {label}
                </span>
                {isBlocked && (
                  <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0 mt-0.5">
                    blocked
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ExtensionWidgetsBar({
  widgets,
  placement,
}: {
  widgets: ExtensionWidgetItem[];
  placement: "aboveEditor" | "belowEditor";
}) {
  const filtered = widgets.filter((w) => w.placement === placement && w.lines.length > 0);
  if (filtered.length === 0) return null;

  return (
    <div className={placement === "aboveEditor" ? "mb-2 space-y-1.5" : "mt-2 space-y-1.5"}>
      {filtered.map((w) => (
        <div
          key={w.key}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs overflow-x-auto"
        >
          <AnsiView text={w.lines.join("\n")} className="text-[11.5px] leading-snug" />
        </div>
      ))}
    </div>
  );
}

export function NoticeStack({
  notices,
  onDismiss,
}: {
  notices: ExtensionNotice[];
  onDismiss: (id: string) => void;
}) {
  if (notices.length === 0) return null;
  const visible = notices.slice(-4);
  return (
    <div className="fixed top-4 right-4 z-40 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)]">
      {visible.map((n) => (
        <div
          key={n.id}
          className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs shadow-lg backdrop-blur-sm ${
            n.level === "error"
              ? "bg-[var(--bg-elevated)] border-[var(--danger)]/50 text-[var(--text-primary)]"
              : n.level === "warning"
                ? "bg-[var(--bg-elevated)] border-[var(--steer)]/50 text-[var(--text-primary)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-primary)]"
          }`}
        >
          {n.level === "error" || n.level === "warning" ? (
            <AlertTriangle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                n.level === "error" ? "text-[var(--danger)]" : "text-[var(--steer)]"
              }`}
            />
          ) : (
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-[var(--accent)]" />
          )}
          <div className="flex-1 min-w-0 break-words leading-snug">{n.message}</div>
          <button
            type="button"
            onClick={() => onDismiss(n.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
