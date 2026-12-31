import { useEffect, useState } from "react";
import { ArrowUp, Check, Folder, FolderOpen, X } from "lucide-react";
import type { DirectoryEntryItem } from "@shared/contracts";
import { api } from "../api";

interface Props {
  open: boolean;
  initialPath?: string;
  recentWorkspaces: string[];
  onSelect: (cwd: string) => void;
  onClose: () => void;
}

export function DirectoryPickerModal({
  open,
  initialPath,
  recentWorkspaces,
  onSelect,
  onClose,
}: Props) {
  const [currentPath, setCurrentPath] = useState(initialPath ?? "");
  const [manualInput, setManualInput] = useState(initialPath ?? "");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirectoryEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listDirectories(target);
      setCurrentPath(res.currentPath);
      setManualInput(res.currentPath);
      setParentPath(res.parentPath);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadDir(initialPath || undefined);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, initialPath, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FolderOpen className="w-4 h-4 text-[var(--accent)]" />
            <span>Select Workspace Folder</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void loadDir(manualInput);
          }}
        >
          <input
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder="Enter directory path..."
            className="flex-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
          >
            Go
          </button>
        </form>

        {recentWorkspaces.length > 0 && (
          <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
              Recent
            </div>
            <div className="flex flex-wrap gap-1.5">
              {recentWorkspaces.slice(0, 5).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => onSelect(dir)}
                  className="text-xs px-2 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate max-w-[220px]"
                >
                  {dir.split(/[\\/]/).filter(Boolean).pop() || dir}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5 min-h-[200px]">
          {parentPath && (
            <button
              type="button"
              onClick={() => void loadDir(parentPath)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowUp className="w-3.5 h-3.5" />
              <span>..</span>
            </button>
          )}
          {loading ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">Loading...</div>
          ) : entries.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No subdirectories
            </div>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => void loadDir(entry.path)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
              >
                <Folder className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span className="truncate">{entry.name}</span>
              </button>
            ))
          )}
        </div>

        {error && (
          <div className="px-4 py-2 text-xs text-[var(--danger)] bg-[var(--danger-soft)] border-b border-[var(--danger)]/30">
            {error}
          </div>
        )}

        <div className="px-4 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3 bg-[var(--bg-sidebar)]">
          <div className="text-xs font-mono text-[var(--text-secondary)] truncate">
            {manualInput.trim() || currentPath}
          </div>
          <button
            type="button"
            onClick={async () => {
              setError(null);
              const candidate = manualInput.trim();
              if (candidate && candidate !== currentPath) {
                try {
                  const res = await api.listDirectories(candidate);
                  const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
                  if (norm(res.currentPath) !== norm(candidate)) {
                    setError(`Directory not found: ${candidate}`);
                    return;
                  }
                  onSelect(res.currentPath);
                  return;
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                  return;
                }
              }
              if (currentPath) onSelect(currentPath);
            }}
            disabled={!(manualInput.trim() || currentPath)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-40 shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Use Folder</span>
          </button>
        </div>
      </div>
    </div>
  );
}
