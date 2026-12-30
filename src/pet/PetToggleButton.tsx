import { PawPrint } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  PET_ATLAS_COLS,
  PET_ATLAS_ROWS,
  PET_METADATA,
  PET_VARIANTS,
  type PetVariant,
} from "./pet-config";

interface Props {
  enabled: boolean;
  variant: PetVariant;
  onToggleEnabled: (enabled: boolean) => void;
  onSelectVariant: (variant: PetVariant) => void;
}

const THUMB_SIZE = 34;

export function PetToggleButton({
  enabled,
  variant,
  onToggleEnabled,
  onSelectVariant,
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Pet companions"
        className={`inline-flex items-center justify-center w-8 h-7 rounded-lg transition-colors ${
          enabled
            ? "bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-soft)]/80"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <PawPrint className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div
          className="absolute right-0 bottom-full mb-2 z-50 w-40 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-2 text-xs"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="flex items-center justify-between px-1.5 pb-2 mb-2 border-b border-[var(--border-subtle)]">
            <span className="font-medium text-[var(--text-primary)]">Pets</span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={enabled ? "Hide pet" : "Show pet"}
              onClick={() => onToggleEnabled(!enabled)}
              className={`relative inline-flex h-4.5 w-8 items-center rounded-full transition-colors ${
                enabled ? "bg-[var(--accent)]" : "bg-[var(--bg-hover)] border border-[var(--border-strong)]"
              }`}
            >
              <span
                className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                  enabled ? "translate-x-[17px]" : "translate-x-[3px]"
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {PET_VARIANTS.map((id) => {
              const meta = PET_METADATA[id];
              const selected = enabled && variant === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectVariant(id)}
                  aria-pressed={selected}
                  className={`flex flex-col items-center gap-1 py-1.5 px-1 rounded-lg border transition-colors ${
                    selected
                      ? "bg-[var(--accent-soft)] border-[var(--accent)]/45 text-[var(--text-primary)]"
                      : "bg-[var(--bg-surface)]/50 border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      width: `${THUMB_SIZE}px`,
                      height: `${THUMB_SIZE}px`,
                      backgroundImage: `url("${meta.atlas}")`,
                      backgroundRepeat: "no-repeat",
                      backgroundSize: `${PET_ATLAS_COLS * THUMB_SIZE}px ${PET_ATLAS_ROWS * THUMB_SIZE}px`,
                      backgroundPosition: "0px 0px",
                      imageRendering: "pixelated",
                    }}
                  />
                  <span className="text-[10.5px] font-medium leading-none">{meta.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
