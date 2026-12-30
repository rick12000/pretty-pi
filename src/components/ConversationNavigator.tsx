import { memo, useCallback, useEffect, useState } from "react";
import type { TurnAnchor } from "./TranscriptView";

interface Props {
  turns: readonly TurnAnchor[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  turnElementMapRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
}

function formatClock(ts: number): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export const ConversationNavigator = memo(function ConversationNavigator({
  turns,
  scrollContainerRef,
  turnElementMapRef,
}: Props) {
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const computeActiveTurn = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || turns.length === 0) return;

    const containerRect = container.getBoundingClientRect();
    const anchorY = containerRect.top + Math.min(120, containerRect.height * 0.25);

    let bestIndex = 0;
    for (let i = 0; i < turns.length; i++) {
      const el = turnElementMapRef.current.get(turns[i].messageId);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top <= anchorY) {
        bestIndex = i;
      } else {
        break;
      }
    }

    // If scrolled all the way to the bottom, highlight the latest turn
    const remaining = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (remaining < 32 && turns.length > 0) {
      bestIndex = turns.length - 1;
    }

    setActiveIndex(bestIndex);
  }, [turns, scrollContainerRef, turnElementMapRef]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    computeActiveTurn();

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        computeActiveTurn();
      });
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [computeActiveTurn, scrollContainerRef]);

  const jumpToTurn = (turn: TurnAnchor) => {
    const el = turnElementMapRef.current.get(turn.messageId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveIndex(turn.turnIndex);
  };

  if (turns.length === 0) return null;

  const hoveredTurn = hoveredIndex !== null ? turns[hoveredIndex] : null;

  return (
    <nav
      aria-label="Conversation turn navigator"
      className="pointer-events-none absolute right-3.5 inset-y-0 z-20 hidden sm:flex flex-col items-center justify-center py-6 select-none"
    >
      <div
        className="pointer-events-auto flex flex-col items-center gap-1.5 max-h-[75%] overflow-y-auto py-2 px-1"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {turns.map((turn, idx) => {
          const isActive = idx === activeIndex;
          const isHovered = idx === hoveredIndex;
          return (
            <button
              key={turn.messageId}
              type="button"
              onClick={() => jumpToTurn(turn)}
              onMouseEnter={() => setHoveredIndex(idx)}
              onFocus={() => setHoveredIndex(idx)}
              onBlur={() => setHoveredIndex(null)}
              aria-label={`Jump to turn ${idx + 1}: ${turn.preview}`}
              aria-current={isActive ? "step" : undefined}
              className="group relative flex items-center justify-center w-6 h-3.5 rounded-sm focus:outline-none"
            >
              <span
                className={`block rounded-full transition-all duration-150 ${
                  isActive
                    ? "w-4 h-1.5 bg-[var(--accent)]"
                    : isHovered
                      ? "w-3.5 h-1.5 bg-[var(--text-secondary)]"
                      : "w-2 h-1 bg-[var(--text-muted)]/45 group-hover:bg-[var(--text-secondary)]"
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Hover preview popover */}
      {hoveredTurn && (
        <div
          className="pointer-events-none absolute right-9 top-1/2 -translate-y-1/2 z-30 w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-3"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="flex items-center justify-between text-[10.5px] font-mono text-[var(--text-muted)] mb-1">
            <span>
              Turn {hoveredTurn.turnIndex + 1} / {turns.length}
            </span>
            <span>{formatClock(hoveredTurn.timestamp)}</span>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-primary)] line-clamp-4 m-0">
            {hoveredTurn.preview}
          </p>
        </div>
      )}
    </nav>
  );
});
