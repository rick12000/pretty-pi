import { ListEnd, X, Zap } from "lucide-react";
import type { QueuedPromptItem } from "@shared/contracts";

interface Props {
  items: QueuedPromptItem[];
  onRemove: (queueId: string) => void;
}

export function QueuedPromptsStrip({ items, onRemove }: Props) {
  if (items.length === 0) return null;
  return (
    <div className="mb-2 space-y-1">
      {items.map((item) => {
        const isSteer = item.behavior === "steer";
        return (
          <div
            key={item.id}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
              isSteer
                ? "bg-[var(--steer-soft)] border-[var(--steer)]/35"
                : "bg-[var(--accent-soft)] border-[var(--accent)]/35"
            }`}
          >
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                isSteer
                  ? "bg-[var(--steer)]/20 text-[var(--steer)]"
                  : "bg-[var(--accent)]/20 text-[var(--accent)]"
              }`}
            >
              {isSteer ? <Zap className="w-2.5 h-2.5" /> : <ListEnd className="w-2.5 h-2.5" />}
              {isSteer ? "Steer" : "Queued"}
            </span>
            <span className="truncate flex-1 text-[var(--text-primary)]">{item.text}</span>
            {item.imageCount > 0 && (
              <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                +{item.imageCount} img
              </span>
            )}
            <button
              type="button"
              onClick={() => onRemove(item.id)}
              aria-label="Remove pending message"
              className="p-0.5 rounded hover:bg-black/15 text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
