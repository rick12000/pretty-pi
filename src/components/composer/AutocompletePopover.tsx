import { FileText, Folder } from "lucide-react";
import type {
  ArgumentCompletionItem,
  FileSuggestionItem,
  SlashCommandItem,
} from "@shared/contracts";

interface Props {
  slashMatch:
    | { kind: "command"; query: string; items: SlashCommandItem[] }
    | { kind: "arg"; commandName: string; prefix: string }
    | null;
  atMatch: { query: string; fullMatch: string } | null;
  argCompletions: ArgumentCompletionItem[];
  fileSuggestions: FileSuggestionItem[];
  activeMenuIndex: number;
  onAccept: (index: number) => void;
}

export function AutocompletePopover({
  slashMatch,
  atMatch,
  argCompletions,
  fileSuggestions,
  activeMenuIndex,
  onAccept,
}: Props) {
  return (
    <div
      className="absolute left-0 right-0 bottom-full mb-2 z-30 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] py-1.5 max-h-60 overflow-y-auto"
      style={{ boxShadow: "var(--shadow-popover)" }}
    >
      {slashMatch?.kind === "command" &&
        slashMatch.items.map((cmd, idx) => (
          <button
            key={cmd.name}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onAccept(idx);
            }}
            className={`w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-xs ${
              idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
            }`}
          >
            <div className="min-w-0">
              <span className="font-mono font-medium text-[var(--accent)]">/{cmd.name}</span>
              {cmd.description && (
                <span className="ml-2 text-[var(--text-secondary)] truncate">
                  {cmd.description}
                </span>
              )}
            </div>
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] shrink-0">
              {cmd.source}
            </span>
          </button>
        ))}

      {slashMatch?.kind === "arg" &&
        argCompletions.map((item, idx) => (
          <button
            key={`${item.value}-${idx}`}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onAccept(idx);
            }}
            className={`w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-xs ${
              idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
            }`}
          >
            <span className="font-mono text-[var(--text-primary)]">{item.label}</span>
            {item.description && (
              <span className="text-[var(--text-muted)] truncate">{item.description}</span>
            )}
          </button>
        ))}

      {atMatch &&
        fileSuggestions.map((file, idx) => (
          <button
            key={file.path}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onAccept(idx);
            }}
            className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs ${
              idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
            }`}
          >
            {file.isDir ? (
              <Folder className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            )}
            <span className="font-mono truncate text-[var(--text-primary)]">
              {file.relativePath}
            </span>
          </button>
        ))}
    </div>
  );
}
