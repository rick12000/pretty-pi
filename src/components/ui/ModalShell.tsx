import { X } from "lucide-react";
import { useEscapeKey } from "../../lib/ui-hooks";

interface Props {
  open: boolean;
  title: React.ReactNode;
  closeLabel?: string;
  maxWidthClass?: string;
  maxHeightClass?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function ModalShell({
  open,
  title,
  closeLabel = "Close",
  maxWidthClass = "max-w-lg",
  maxHeightClass = "max-h-[80vh]",
  onClose,
  children,
}: Props) {
  useEscapeKey(open, onClose);
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className={`w-full ${maxWidthClass} rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col ${maxHeightClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="text-sm font-semibold tracking-tight flex items-center gap-2">
            {title}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            aria-label={closeLabel}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
