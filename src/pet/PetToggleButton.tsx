import { PawPrint } from "lucide-react";

interface Props {
  enabled: boolean;
  onToggle: () => void;
}

/** Single-click paw button to enable or disable the default mascot. */
export function PetToggleButton({ enabled, onToggle }: Props) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={enabled}
      aria-label={enabled ? "Hide mascot" : "Show mascot"}
      className={`inline-flex items-center justify-center w-8 h-7 rounded-lg transition-colors shrink-0 ${
        enabled
          ? "bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-soft)]/80"
          : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      <PawPrint className="w-3.5 h-3.5" />
    </button>
  );
}
