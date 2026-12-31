import { Brain, ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import type { ThinkingLevel } from "@shared/contracts";
import { usePopoverDismiss } from "../../lib/ui-hooks";

interface Props {
  value: ThinkingLevel;
  options: readonly ThinkingLevel[];
  onSelect: (level: ThinkingLevel) => Promise<void>;
}

export function ThinkingPicker({ value, options, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  usePopoverDismiss(open, containerRef, () => setOpen(false));

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors"
      >
        <Brain className="w-3 h-3 text-[var(--accent)]" />
        <span className="capitalize text-[11.5px]">{value}</span>
        <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
      </button>

      {open && (
        <div
          className="absolute left-0 bottom-full mb-2 z-50 w-36 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-1"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          {options.map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => {
                setOpen(false);
                void onSelect(lvl);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs capitalize transition-colors ${
                value === lvl
                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{lvl}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
