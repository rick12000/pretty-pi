import { Archive, Folder, MessageSquare, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionSearchResult, SessionSummary } from "@shared/contracts";
import { api } from "../../api";
import { relativeTime } from "../../lib/format";
import { ModalShell } from "../ui/ModalShell";

interface Props {
  open: boolean;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onClose: () => void;
}

const MAX_RECENT_ITEMS = 25;

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase();
  if (!needle || !text) return <>{text}</>;

  const lower = text.toLowerCase();
  const firstIdx = lower.indexOf(needle);
  if (firstIdx === -1) return <>{text}</>;

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = firstIdx;
  let key = 0;

  while (matchIdx !== -1 && cursor < text.length) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    const end = matchIdx + needle.length;
    parts.push(
      <mark
        key={key++}
        className="bg-[var(--accent-soft)] text-[var(--accent-btn-text)] rounded-xs px-0.5 font-medium"
      >
        {text.slice(matchIdx, end)}
      </mark>,
    );
    cursor = end;
    matchIdx = lower.indexOf(needle, cursor);
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }

  return <>{parts}</>;
}

export function SearchConversationsModal({
  open,
  sessions,
  activeSessionId,
  onSelectSession,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SessionSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const keyboardNavRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSearchResults(null);
    setSearching(false);
    setError(null);
    setSelectedIndex(0);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setSearching(true);
    setError(null);

    const timer = setTimeout(() => {
      void api
        .searchSessions(trimmed)
        .then((res) => {
          if (cancelled) return;
          setSearchResults(res.results);
          setSelectedIndex(0);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const sessionsById = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const s of sessions) map.set(s.id, s);
    return map;
  }, [sessions]);

  const recentItems = useMemo<SessionSearchResult[]>(
    () =>
      sessions.slice(0, MAX_RECENT_ITEMS).map((s) => ({
        sessionId: s.id,
        title: s.title,
        cwd: s.cwd,
        projectName: s.projectName,
        modified: s.modified,
        snippet: s.firstMessage,
      })),
    [sessions],
  );

  const trimmedQuery = query.trim();
  const isQueryMode = trimmedQuery.length > 0;
  const displayedItems = isQueryMode ? (searchResults ?? []) : recentItems;

  useEffect(() => {
    if (selectedIndex >= displayedItems.length && displayedItems.length > 0) {
      setSelectedIndex(0);
    }
  }, [displayedItems.length, selectedIndex]);

  useEffect(() => {
    if (!keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    itemRefs.current.get(selectedIndex)?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      if (displayedItems.length === 0) return;
      e.preventDefault();
      keyboardNavRef.current = true;
      setSelectedIndex((prev) => (prev + 1) % displayedItems.length);
    } else if (e.key === "ArrowUp") {
      if (displayedItems.length === 0) return;
      e.preventDefault();
      keyboardNavRef.current = true;
      setSelectedIndex((prev) => (prev - 1 + displayedItems.length) % displayedItems.length);
    } else if (e.key === "Enter") {
      const target = displayedItems[selectedIndex];
      if (target) {
        e.preventDefault();
        onSelectSession(target.sessionId);
      }
    }
  };

  return (
    <ModalShell
      open={open}
      title={
        <>
          <Search className="w-4 h-4 text-[var(--accent)]" />
          <span>Search Conversations</span>
        </>
      }
      closeLabel="Close search"
      maxWidthClass="max-w-xl"
      maxHeightClass="max-h-[78vh]"
      onClose={onClose}
    >
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search by title, workspace, or message content..."
            className="w-full rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] pl-9 pr-8 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        className="flex-1 overflow-y-auto p-2 space-y-1 min-h-[240px]"
        style={{ scrollbarGutter: "stable" }}
      >
        <div className="px-2.5 py-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
          <span>
            {isQueryMode
              ? searching && searchResults === null
                ? "Searching..."
                : `${displayedItems.length} result${displayedItems.length === 1 ? "" : "s"}`
              : "Recent Conversations"}
          </span>
          {searching && searchResults !== null && (
            <span className="normal-case tracking-normal">Updating...</span>
          )}
        </div>

        {error && (
          <div className="mx-2 my-1 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3 py-2 text-xs text-[var(--danger)]">
            {error}
          </div>
        )}

        {isQueryMode && searching && searchResults === null ? (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">
            Searching conversations...
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">
            {isQueryMode ? "No matching conversations" : "No conversations yet"}
          </div>
        ) : (
          displayedItems.map((hit, idx) => {
            const summary = sessionsById.get(hit.sessionId);
            const isArchived = Boolean(summary?.archived);
            const isCurrent = hit.sessionId === activeSessionId;
            const isKeyboardSelected = idx === selectedIndex;

            return (
              <button
                key={hit.sessionId}
                ref={(el) => {
                  if (el) itemRefs.current.set(idx, el);
                  else itemRefs.current.delete(idx);
                }}
                type="button"
                onMouseMove={() => {
                  if (selectedIndex !== idx) setSelectedIndex(idx);
                }}
                onClick={() => onSelectSession(hit.sessionId)}
                className={`w-full text-left px-3 py-2.5 rounded-xl transition-colors flex flex-col gap-1 ${
                  isKeyboardSelected
                    ? "bg-[var(--bg-row-active)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-btn-border)]"
                    : isCurrent
                      ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <span className="text-xs font-medium truncate">
                      <HighlightedText
                        text={hit.title}
                        query={isQueryMode ? trimmedQuery : ""}
                      />
                    </span>
                    {isCurrent && (
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent-btn-text)] shrink-0">
                        Current
                      </span>
                    )}
                    {isArchived && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
                        <Archive className="w-2.5 h-2.5" />
                        Archived
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                    {relativeTime(hit.modified)}
                  </span>
                </div>

                {hit.snippet && (
                  <div className="pl-5.5 text-[11px] text-[var(--text-secondary)] line-clamp-2 break-words leading-relaxed">
                    <HighlightedText
                      text={hit.snippet}
                      query={isQueryMode ? trimmedQuery : ""}
                    />
                  </div>
                )}

                <div className="pl-5.5 flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                  <Folder className="w-3 h-3 shrink-0" />
                  <span className="font-mono truncate">{hit.projectName}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </ModalShell>
  );
}
