import { Check, TerminalSquare, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ExtensionUiRequest, ExtensionUiResponse } from "@shared/contracts";
import { AnsiView } from "../ui/AnsiView";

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
  const inputQueueRef = useRef<{ requestId: string; pending: string[]; inflight: boolean }>({
    requestId: "",
    pending: [],
    inflight: false,
  });

  const enqueueCustomInput = (requestId: string, inputs: string[]) => {
    const q = inputQueueRef.current;
    if (q.requestId !== requestId) {
      q.requestId = requestId;
      q.pending = [];
      q.inflight = false;
    }
    q.pending.push(...inputs);
    if (q.inflight) return;
    const drain = async () => {
      q.inflight = true;
      try {
        while (q.pending.length > 0 && q.requestId === requestId) {
          const batch = q.pending.splice(0, q.pending.length);
          await onCustomInput(requestId, batch);
        }
      } finally {
        if (q.requestId === requestId) q.inflight = false;
      }
    };
    void drain();
  };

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
        enqueueCustomInput(request.id, [seq]);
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
                onClick={() => enqueueCustomInput(request.id, ["\r"])}
                className="px-2 py-0.5 rounded bg-[var(--success)] text-white text-[11px] font-medium hover:opacity-90"
              >
                Allow (Enter)
              </button>
              <button
                type="button"
                onClick={() => enqueueCustomInput(request.id, ["n"])}
                className="px-2 py-0.5 rounded bg-[var(--danger)] text-white text-[11px] font-medium hover:opacity-90"
              >
                Reject (n)
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => enqueueCustomInput(request.id, ["\x1b"])}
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
