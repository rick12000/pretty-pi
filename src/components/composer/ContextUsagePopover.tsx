import { ArrowDown, ArrowUp, Layers, Minimize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ContextUsageInfo } from "@shared/contracts";
import { formatTokens } from "../../lib/format";

export interface SessionTokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

interface Props {
  contextUsage: ContextUsageInfo | null;
  sessionTokens: SessionTokenTotals;
  fallbackContextWindow: number;
  canCompact: boolean;
  onCompact: () => Promise<void>;
}

export function ContextUsagePopover({
  contextUsage,
  sessionTokens,
  fallbackContextWindow,
  canCompact,
  onCompact,
}: Props) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOpen = hovered || pinned;

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setHovered(false);
        setPinned(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHovered(false);
        setPinned(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  if (!contextUsage && sessionTokens.total <= 0) return null;

  const ctxTokens = contextUsage?.tokens ?? null;
  const ctxWindow = contextUsage?.contextWindow ?? fallbackContextWindow;
  const ctxPercent =
    contextUsage?.percent ??
    (ctxTokens !== null && ctxWindow > 0 ? (ctxTokens / ctxWindow) * 100 : null);
  const clampedPercent = ctxPercent !== null ? Math.min(100, Math.max(0, ctxPercent)) : 0;
  const barColor =
    clampedPercent >= 90
      ? "bg-[var(--danger)]"
      : clampedPercent >= 75
        ? "bg-[var(--steer)]"
        : "bg-[var(--accent)]";

  return (
    <div
      ref={containerRef}
      className="relative shrink-0"
      onMouseEnter={() => {
        if (hoverTimerRef.current) {
          clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
        setHovered(true);
      }}
      onMouseLeave={() => {
        if (pinned) return;
        hoverTimerRef.current = setTimeout(() => setHovered(false), 140);
      }}
    >
      <button
        type="button"
        onClick={() => {
          const next = !pinned;
          setPinned(next);
          setHovered(next);
        }}
        aria-expanded={isOpen}
        aria-label="Context and token usage details"
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
          isOpen
            ? "bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-strong)]"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border-transparent"
        }`}
      >
        <Layers className="w-3 h-3" />
        <span>
          {ctxPercent !== null ? `${Math.round(ctxPercent)}%` : formatTokens(ctxTokens ?? sessionTokens.total)}
        </span>
      </button>

      {isOpen && (
        <div className="absolute left-0 bottom-full pb-2 z-50">
          <div
            className="w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-3 text-xs"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="font-medium text-[var(--text-primary)]">Context window</span>
              <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                {ctxPercent !== null ? `${ctxPercent.toFixed(1)}%` : "—"}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-hover)] overflow-hidden mb-1.5">
              <div
                className={`h-full rounded-full transition-all ${barColor}`}
                style={{ width: `${clampedPercent}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
              <span>{ctxTokens !== null ? ctxTokens.toLocaleString() : "0"} used</span>
              <span>{ctxWindow > 0 ? `${ctxWindow.toLocaleString()} max` : "—"}</span>
            </div>

            <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-1">
              <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)] mb-1">
                Session tokens
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                  <ArrowUp className="w-3 h-3 text-[var(--text-muted)]" />
                  Sent (input)
                </span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {sessionTokens.input.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                  <ArrowDown className="w-3 h-3 text-[var(--text-muted)]" />
                  Generated (output)
                </span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {sessionTokens.output.toLocaleString()}
                </span>
              </div>
              {sessionTokens.cacheRead > 0 && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[var(--text-secondary)]">Cache read</span>
                  <span className="font-mono tabular-nums text-[var(--text-primary)]">
                    {sessionTokens.cacheRead.toLocaleString()}
                  </span>
                </div>
              )}
              {sessionTokens.cacheWrite > 0 && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[var(--text-secondary)]">Cache write</span>
                  <span className="font-mono tabular-nums text-[var(--text-primary)]">
                    {sessionTokens.cacheWrite.toLocaleString()}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--border-subtle)]/60">
                <span className="font-medium text-[var(--text-secondary)]">Total</span>
                <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                  {sessionTokens.total.toLocaleString()}
                </span>
              </div>
            </div>

            <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                disabled={!canCompact}
                onClick={() => {
                  setHovered(false);
                  setPinned(false);
                  void onCompact();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Minimize2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Compact context</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
