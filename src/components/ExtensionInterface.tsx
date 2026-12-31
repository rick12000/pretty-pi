import { AlertTriangle, Check, ChevronDown, ChevronRight, Circle, Info, ListTodo, TerminalSquare, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  ExtensionNotice,
  ExtensionUiRequest,
  ExtensionUiResponse,
  ExtensionWidgetItem,
  TodoSnapshot,
} from "@shared/contracts";
import { AnsiView } from "./AnsiView";

function keyEventToTerminalSequence(e: React.KeyboardEvent): string | null {
  if (e.metaKey) return null;
  if (e.ctrlKey) {
    const k = e.key.toLowerCase();
    if (k.length === 1 && k >= "a" && k <= "z") {
      return String.fromCharCode(k.charCodeAt(0) - 96);
    }
    return null;
  }
  switch (e.key) {
    case "Enter":
      return "\r";
    case "Escape":
      return "\x1b";
    case "Tab":
      return e.shiftKey ? "\x1b[Z" : "\t";
    case "Backspace":
      return "\x7f";
    case "Delete":
      return "\x1b[3~";
    case "ArrowUp":
      return "\x1b[A";
    case "ArrowDown":
      return "\x1b[B";
    case "ArrowRight":
      return "\x1b[C";
    case "ArrowLeft":
      return "\x1b[D";
    case "Home":
      return "\x1b[H";
    case "End":
      return "\x1b[F";
    case "PageUp":
      return "\x1b[5~";
    case "PageDown":
      return "\x1b[6~";
    default:
      if (e.key.length === 1 && !e.altKey) return e.key;
      return null;
  }
}

interface BlockingProps {
  request: ExtensionUiRequest;
  onRespond: (response: ExtensionUiResponse) => Promise<void>;
  onCustomInput: (id: string, inputs: string[]) => Promise<void>;
  onCustomResize?: (id: string, columns: number, rows: number) => void;
}

export function ExtensionBlockingPanel({
  request,
  onRespond,
  onCustomInput,
  onCustomResize,
}: BlockingProps) {
  const [inputValue, setInputValue] = useState(
    request.method === "editor" ? request.prefill ?? "" : "",
  );
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const customBoxRef = useRef<HTMLDivElement | null>(null);
  const onCustomResizeRef = useRef(onCustomResize);
  onCustomResizeRef.current = onCustomResize;

  useEffect(() => {
    if (request.method === "editor") setInputValue(request.prefill ?? "");
    else if (request.method === "input") setInputValue("");
  }, [request.id, request.method]);

  useEffect(() => {
    if (request.method !== "custom") return;
    const el = customBoxRef.current;
    if (!el) return;
    el.focus();
    if (!onCustomResizeRef.current || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const cols = Math.max(40, Math.floor((el.clientWidth - 24) / 7.4));
      const rows = Math.max(12, Math.floor(280 / 18));
      onCustomResizeRef.current?.(request.id, cols, rows);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [request.id, request.method]);

  useEffect(() => {
    const expiresAt = "expiresAt" in request ? request.expiresAt : undefined;
    if (!expiresAt) {
      setRemainingSec(null);
      return;
    }
    const update = () => {
      setRemainingSec(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [request]);

  if (request.method === "confirm") {
    return (
      <div className="mb-3 rounded-xl border border-[var(--steer)]/45 bg-[var(--bg-elevated)] p-3.5 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">{request.title}</div>
            {request.message && (
              <p className="text-xs text-[var(--text-secondary)] mt-1 whitespace-pre-wrap m-0">
                {request.message}
              </p>
            )}
          </div>
          {remainingSec !== null && (
            <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
              {remainingSec}s
            </span>
          )}
        </div>
        <div className="mt-3 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => void onRespond({ id: request.id, confirmed: false })}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => void onRespond({ id: request.id, confirmed: true })}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Confirm</span>
          </button>
        </div>
      </div>
    );
  }

  if (request.method === "select") {
    return (
      <div className="mb-3 rounded-xl border border-[var(--steer)]/45 bg-[var(--bg-elevated)] p-3.5 shadow-lg">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-semibold text-[var(--text-primary)]">{request.title}</div>
          <div className="flex items-center gap-2">
            {remainingSec !== null && (
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {remainingSec}s
              </span>
            )}
            <button
              type="button"
              onClick={() => void onRespond({ id: request.id, cancelled: true })}
              className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="Cancel"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="space-y-1 max-h-56 overflow-y-auto">
          {request.options.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => void onRespond({ id: request.id, value: opt })}
              className="w-full text-left px-3 py-2 rounded-lg text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              {opt}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (request.method === "input" || request.method === "editor") {
    return (
      <form
        className="mb-3 rounded-xl border border-[var(--steer)]/45 bg-[var(--bg-elevated)] p-3.5 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault();
          void onRespond({ id: request.id, value: inputValue });
        }}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-semibold text-[var(--text-primary)]">{request.title}</div>
          {remainingSec !== null && (
            <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
              {remainingSec}s
            </span>
          )}
        </div>
        {request.method === "editor" ? (
          <textarea
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            rows={5}
            autoFocus
            className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-2.5 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
        ) : (
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={request.placeholder}
            autoFocus
            className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
        )}
        <div className="mt-2.5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => void onRespond({ id: request.id, cancelled: true })}
            className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]"
          >
            Submit
          </button>
        </div>
      </form>
    );
  }

  // Headless TUI custom() interactive component (command-gate, ask_user_question, /rewind, /context)
  const plainJoined = request.lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  const looksLikeCommandGate = /Enter\s+allow/i.test(plainJoined) && /reject/i.test(plainJoined);

  return (
    <div
      ref={customBoxRef}
      tabIndex={0}
      onKeyDown={(e) => {
        const seq = keyEventToTerminalSequence(e);
        if (!seq) return;
        e.preventDefault();
        e.stopPropagation();
        void onCustomInput(request.id, [seq]);
      }}
      className="mb-3 rounded-xl border border-[var(--steer)]/50 bg-[var(--bg-code)] overflow-hidden shadow-lg focus:outline-none focus:ring-2 focus:ring-[var(--steer)]/50"
    >
      <div className="px-3 py-1.5 bg-[var(--steer-soft)] border-b border-[var(--steer)]/25 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-[var(--steer)]">
          <TerminalSquare className="w-3.5 h-3.5" />
          <span>Interactive Extension Prompt</span>
        </div>
        <div className="flex items-center gap-1.5">
          {looksLikeCommandGate && (
            <>
              <button
                type="button"
                onClick={() => void onCustomInput(request.id, ["\r"])}
                className="px-2 py-0.5 rounded bg-[var(--success)] text-white text-[11px] font-medium hover:opacity-90"
              >
                Allow (Enter)
              </button>
              <button
                type="button"
                onClick={() => void onCustomInput(request.id, ["n"])}
                className="px-2 py-0.5 rounded bg-[var(--danger)] text-white text-[11px] font-medium hover:opacity-90"
              >
                Reject (n)
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void onCustomInput(request.id, ["\x1b"])}
            className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            Esc
          </button>
        </div>
      </div>
      <div className="p-3 max-h-72 overflow-y-auto text-xs leading-snug">
        <AnsiView text={request.lines.join("\n")} />
      </div>
      <div className="px-3 py-1 border-t border-[var(--border-subtle)] text-[10.5px] text-[var(--text-muted)]">
        Click inside or use keyboard directly (arrows, Enter, Space, Esc).
      </div>
    </div>
  );
}

export function TodoListBar({ todos }: { todos: TodoSnapshot | null }) {
  const allCompleted = Boolean(todos && todos.totalCount > 0 && todos.completedCount === todos.totalCount);
  const [expanded, setExpanded] = useState(!allCompleted);
  const prevAllCompletedRef = useRef(allCompleted);

  useEffect(() => {
    if (allCompleted && !prevAllCompletedRef.current) {
      setExpanded(false);
    } else if (!allCompleted && prevAllCompletedRef.current) {
      setExpanded(true);
    }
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
              task.status === "in_progress"
                ? task.activeForm || task.subject
                : task.subject;
            return (
              <li
                key={task.id}
                className="flex items-start gap-2 text-xs leading-snug py-0.5"
              >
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
