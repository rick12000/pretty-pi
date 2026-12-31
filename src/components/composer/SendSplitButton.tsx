import { ArrowUp, Check, ChevronDown, CornerDownRight, Square, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RunningSendBehavior } from "@shared/contracts";

interface Props {
  isRunning: boolean;
  canSend: boolean;
  showStopOnly: boolean;
  behavior: RunningSendBehavior;
  onSubmit: () => void;
  onStop: () => Promise<void>;
  onChangeBehavior: (next: RunningSendBehavior) => void;
}

export function SendSplitButton({
  isRunning,
  canSend,
  showStopOnly,
  behavior,
  onSubmit,
  onStop,
  onChangeBehavior,
}: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (showStopOnly) {
    return (
      <button
        type="button"
        onClick={() => void onStop()}
        aria-label="Stop execution"
        className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/40 text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-colors"
      >
        <Square className="w-3.5 h-3.5 fill-current" />
      </button>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`inline-flex items-stretch h-8 rounded-lg transition-all ${
          isRunning && behavior === "steer"
            ? "bg-[var(--steer)] text-white"
            : canSend
              ? "pi-ice-send"
              : "pi-ice-surface border pi-ice-border"
        }`}
      >
        <button
          type="button"
          disabled={!canSend}
          onClick={onSubmit}
          aria-label={
            isRunning
              ? behavior === "steer"
                ? "Steer active run"
                : "Queue message"
              : "Send message"
          }
          className={`inline-flex items-center justify-center pl-2.5 pr-2 rounded-l-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
            isRunning && behavior === "steer"
              ? "hover:bg-black/10"
              : canSend
                ? "hover:bg-white/10"
                : ""
          }`}
        >
          <ArrowUp className="w-4 h-4 stroke-[2.25]" />
        </button>

        <span
          className={`w-px my-1.5 ${
            canSend || (isRunning && behavior === "steer") ? "bg-white/30" : "pi-ice-divider"
          }`}
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Send options"
          aria-expanded={open}
          className={`inline-flex items-center justify-center px-1.5 rounded-r-lg transition-colors ${
            isRunning && behavior === "steer" ? "hover:bg-black/10" : "hover:bg-white/15"
          }`}
        >
          <ChevronDown className="w-3 h-3" />
        </button>
      </div>

      {open && (
        <div
          className="absolute right-0 bottom-full mb-2 z-50 w-56 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-1.5 text-xs"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            While agent is running
          </div>
          <button
            type="button"
            onClick={() => {
              onChangeBehavior("queue");
              setOpen(false);
            }}
            className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
              behavior === "queue"
                ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <CornerDownRight className="w-3.5 h-3.5 mt-0.5 text-[var(--accent)] shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-medium leading-tight">Queue</div>
              <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                Send after current run finishes
              </div>
            </div>
            {behavior === "queue" && (
              <Check className="w-3.5 h-3.5 mt-0.5 text-[var(--accent)] shrink-0" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeBehavior("steer");
              setOpen(false);
            }}
            className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-left transition-colors mt-0.5 ${
              behavior === "steer"
                ? "bg-[var(--steer-soft)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Zap className="w-3.5 h-3.5 mt-0.5 text-[var(--steer)] shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-medium leading-tight">Steer</div>
              <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                Redirect at next interruption point
              </div>
            </div>
            {behavior === "steer" && (
              <Check className="w-3.5 h-3.5 mt-0.5 text-[var(--steer)] shrink-0" />
            )}
          </button>

          {isRunning && (
            <>
              <div className="my-1.5 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void onStop();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors"
              >
                <Square className="w-3 h-3 fill-current shrink-0" />
                <span className="font-medium">Stop execution</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
