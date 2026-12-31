import { Brain, ChevronDown, Eye, Search, Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LocalModelInfo } from "@shared/contracts";

interface Props {
  models: LocalModelInfo[];
  favoriteModels: string[];
  currentModel: { provider: string; id: string } | null;
  currentModelInfo: LocalModelInfo | null;
  onSelectModel: (provider: string, id: string) => Promise<void>;
  onToggleFavoriteModel: (modelKey: string) => void;
}

export function ModelPicker({
  models,
  favoriteModels,
  currentModel,
  currentModelInfo,
  onSelectModel,
  onToggleFavoriteModel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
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

  const favoriteSet = useMemo(() => new Set(favoriteModels), [favoriteModels]);
  const { favorited, regular } = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
      : models;
    const favs: LocalModelInfo[] = [];
    const rest: LocalModelInfo[] = [];
    for (const m of filtered) {
      if (favoriteSet.has(`${m.provider}/${m.id}`)) favs.push(m);
      else rest.push(m);
    }
    return { favorited: favs, regular: rest };
  }, [models, filter, favoriteSet]);

  const renderRow = (m: LocalModelInfo, isFav: boolean) => {
    const key = `${m.provider}/${m.id}`;
    const selected = currentModel?.provider === m.provider && currentModel?.id === m.id;
    return (
      <div
        key={key}
        className={`flex items-center gap-1 rounded-lg transition-colors ${
          selected
            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
            : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavoriteModel(key);
          }}
          aria-label={`${isFav ? "Remove" : "Add"} ${m.id} ${isFav ? "from" : "to"} favorites`}
          className={`pl-2 pr-1 py-1.5 transition-colors shrink-0 ${
            isFav
              ? "text-[var(--steer)] hover:opacity-80"
              : "text-[var(--text-muted)]/55 hover:text-[var(--steer)]"
          }`}
        >
          <Star className={`w-3.5 h-3.5 ${isFav ? "fill-current" : ""}`} />
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            void onSelectModel(m.provider, m.id);
          }}
          className="flex-1 min-w-0 flex items-center justify-between gap-2 pr-2.5 py-1.5 text-left text-xs"
        >
          <span className="font-mono text-[11.5px] font-medium truncate">{m.id}</span>
          <span className="flex items-center gap-1.5 shrink-0 text-[10px] text-[var(--text-muted)]">
            {m.vision && <Eye className="w-3 h-3 text-[var(--accent)]" />}
            {m.reasoning && <Brain className="w-3 h-3" />}
            <span className="font-mono">{Math.round(m.contextWindow / 1024)}k</span>
          </span>
        </button>
      </div>
    );
  };

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setFilter("");
        }}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors max-w-[190px]"
      >
        <span className="truncate font-mono text-[11.5px]">
          {currentModel?.id || "Select model"}
        </span>
        {currentModelInfo?.vision && (
          <Eye className="w-3 h-3 text-[var(--accent)] shrink-0" aria-label="Vision model" />
        )}
        <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
      </button>

      {open && (
        <div
          className="absolute left-0 bottom-full mb-2 z-50 w-72 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] overflow-hidden"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <div className="p-2 border-b border-[var(--border-subtle)]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const top = favorited[0] ?? regular[0];
                    if (top) {
                      e.preventDefault();
                      setOpen(false);
                      void onSelectModel(top.provider, top.id);
                    }
                  }
                }}
                placeholder="Filter local Llama models..."
                className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            {favorited.length > 0 && (
              <>
                <div className="px-2 pt-1 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Favorites
                </div>
                {favorited.map((m) => renderRow(m, true))}
              </>
            )}
            {favorited.length > 0 && regular.length > 0 && (
              <>
                <div className="my-1.5 border-t border-[var(--border-subtle)]" />
                <div className="px-2 pt-0.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  All Models
                </div>
              </>
            )}
            {regular.map((m) => renderRow(m, false))}
            {favorited.length === 0 && regular.length === 0 && (
              <div className="py-4 text-center text-xs text-[var(--text-muted)]">
                No matching local models
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
