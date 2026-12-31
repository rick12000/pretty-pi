import { Lock } from "lucide-react";

interface Props {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  disabled: boolean;
  locked: boolean;
  disabledLabel: string;
  enabledLabel: string;
  onToggle?: () => void;
}

export function CapabilityPill({
  icon: Icon,
  label,
  disabled,
  locked,
  disabledLabel,
  enabledLabel,
  onToggle,
}: Props) {
  const strikeBar = disabled && (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute left-1/2 top-1/2 w-[125%] h-[1.5px] -translate-x-1/2 -translate-y-1/2 -rotate-[18deg] ${
        locked ? "bg-[var(--text-muted)]/80" : "bg-[var(--text-muted)]/85"
      }`}
    />
  );

  if (locked) {
    return (
      <span
        aria-label={disabled ? disabledLabel : enabledLabel}
        className={`relative overflow-hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border cursor-default select-none shrink-0 ${
          disabled
            ? "border-[var(--border-subtle)]/70 text-[var(--text-muted)] opacity-60"
            : "bg-[var(--accent-soft)]/80 border-[var(--accent)]/35 text-[var(--accent-btn-text)]/90"
        }`}
      >
        <Icon className="w-3 h-3 shrink-0" />
        <span>{label}</span>
        <Lock className="w-2.5 h-2.5 opacity-70 shrink-0" />
        {strikeBar}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onToggle?.()}
      aria-pressed={!disabled}
      aria-label={disabled ? disabledLabel : enabledLabel}
      className={`relative overflow-hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors shrink-0 ${
        disabled
          ? "border-[var(--border-subtle)] text-[var(--text-muted)] opacity-65 hover:opacity-90 hover:bg-[var(--bg-hover)]"
          : "bg-[var(--accent-soft)] border-[var(--accent)]/45 text-[var(--accent-btn-text)] hover:opacity-90"
      }`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{label}</span>
      {strikeBar}
    </button>
  );
}
