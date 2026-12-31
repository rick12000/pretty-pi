import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Folder,
  GitFork,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import type { SessionSearchResult, SessionSummary } from "@shared/contracts";
import logoFull from "../assets/logo-full.png";
import { api } from "../api";

interface Props {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  newSessionWorkspace: string;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSelectSession: (id: string) => void;
  onNewSession: (cwd?: string) => void;
  onOpenDirectoryPicker: () => void;
  onRenameSession: (id: string, name: string) => Promise<void>;
  onArchiveSession: (id: string, archived: boolean) => Promise<void>;
  onForkSession: (id: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  onOpenSettings: () => void;
  onCollapseSidebar: () => void;
  footerAction?: React.ReactNode;
}

function folderLabelFromPath(cwd: string): string {
  const cleaned = cwd.replace(/[\\/]+$/, "");
  if (!cleaned) return "Workspace";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function relativeTime(iso: string): string {
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff) || diff < 0) return "";
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const Sidebar = memo(function Sidebar({
  sessions,
  activeSessionId,
  newSessionWorkspace,
  searchInputRef,
  onSelectSession,
  onNewSession,
  onOpenDirectoryPicker,
  onRenameSession,
  onArchiveSession,
  onForkSession,
  onDeleteSession,
  onOpenSettings,
  onCollapseSidebar,
  footerAction,
}: Props) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SessionSearchResult[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const menuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelScheduledMenuClose = () => {
    if (menuCloseTimerRef.current) {
      clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
  };

  const scheduleMenuClose = (sessionId: string) => {
    cancelScheduledMenuClose();
    menuCloseTimerRef.current = setTimeout(() => {
      menuCloseTimerRef.current = null;
      setMenuSessionId((cur) => (cur === sessionId ? null : cur));
    }, 140);
  };

  useEffect(() => {
    return () => cancelScheduledMenuClose();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .searchSessions(trimmed)
        .then((res) => {
          if (!cancelled) setSearchResults(res.results);
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (!menuSessionId) return;
    const close = () => setMenuSessionId(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuSessionId]);

  const activeRunsCount = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.runtime.state === "running" ||
          s.runtime.state === "awaiting_input" ||
          s.runtime.state === "compacting",
      ).length,
    [sessions],
  );

  const visibleSessions = useMemo(
    () => sessions.filter((s) => (showArchived ? s.archived : !s.archived)),
    [sessions, showArchived],
  );

  const archivedCount = useMemo(() => sessions.filter((s) => s.archived).length, [sessions]);

  const groupedByProject = useMemo(() => {
    const map = new Map<string, { cwd: string; projectName: string; items: SessionSummary[] }>();
    for (const s of visibleSessions) {
      const key = (s.cwd || "workspace").toLowerCase();
      let group = map.get(key);
      if (!group) {
        group = { cwd: s.cwd, projectName: s.projectName, items: [] };
        map.set(key, group);
      }
      group.items.push(s);
    }
    return [...map.values()];
  }, [visibleSessions]);

  const toggleProject = (key: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const commitRename = async (id: string) => {
    const trimmed = renameValue.trim();
    setRenamingId(null);
    if (!trimmed) return;
    try {
      await onRenameSession(id, trimmed);
    } catch {
      // ignore failed rename to avoid unhandled rejection
    }
  };

  return (
    <aside className="w-[272px] shrink-0 h-full flex flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] select-none">
      {/* Brand Logo + Sidebar Collapse */}
      <div className="px-3.5 pt-3.5 pb-2.5 flex items-center justify-between gap-2">
        <img
          src={logoFull}
          alt="Pretty Pi"
          draggable={false}
          className="h-5 w-auto object-contain select-none"
        />
        <button
          type="button"
          onClick={onCollapseSidebar}
          aria-label="Hide sidebar"
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
        >
          <PanelLeft className="w-4 h-4" />
        </button>
      </div>

      {/* Unified New Conversation + Workspace Folder Selector */}
      <div className="px-3 pb-2.5">
        <div className="flex items-stretch h-8 rounded-lg pi-ice-send overflow-hidden">
          <button
            type="button"
            onClick={() => onNewSession()}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 text-xs font-medium text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5 shrink-0 stroke-[2.25]" />
            <span>New Conversation</span>
          </button>
          <span className="w-px my-1.5 bg-white/30 shrink-0" aria-hidden="true" />
          <button
            type="button"
            onClick={onOpenDirectoryPicker}
            aria-label="Change workspace folder for new conversations"
            className="flex-1 min-w-0 inline-flex items-center justify-center gap-1 px-2 text-[11px] font-medium text-white/90 hover:text-white hover:bg-white/10 transition-colors"
          >
            <Folder className="w-3 h-3 shrink-0" />
            <span className="truncate font-mono">{folderLabelFromPath(newSessionWorkspace)}</span>
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="px-3 pb-2.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Conversations"
            className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] pl-8 pr-7 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Active / Archived Tabs */}
      {archivedCount > 0 && !searchResults && (
        <div className="px-3 pb-2 flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowArchived(false)}
            className={`flex-1 py-1 rounded-md text-[11px] font-medium transition-colors ${
              !showArchived
                ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            }`}
          >
            Active
          </button>
          <button
            type="button"
            onClick={() => setShowArchived(true)}
            className={`flex-1 py-1 rounded-md text-[11px] font-medium transition-colors ${
              showArchived
                ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            }`}
          >
            Archived ({archivedCount})
          </button>
        </div>
      )}

      {/* Session List / Search Results */}
      <div
        className="flex-1 overflow-y-auto px-2 pb-3 space-y-3"
        style={{ scrollbarGutter: "stable" }}
      >
        {searchResults ? (
          <div className="space-y-1">
            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {searchResults.length} result{searchResults.length === 1 ? "" : "s"}
            </div>
            {searchResults.map((hit) => (
              <button
                key={hit.sessionId}
                type="button"
                onClick={() => {
                  onSelectSession(hit.sessionId);
                  setQuery("");
                }}
                className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors ${
                  hit.sessionId === activeSessionId
                    ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                }`}
              >
                <div className="text-xs font-medium truncate">{hit.title}</div>
                <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                  {hit.snippet}
                </div>
                <div className="text-[10px] text-[var(--text-muted)] mt-0.5 flex items-center justify-between">
                  <span className="truncate">{hit.projectName}</span>
                  <span>{relativeTime(hit.modified)}</span>
                </div>
              </button>
            ))}
            {searchResults.length === 0 && (
              <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)]">
                No matching conversations
              </div>
            )}
          </div>
        ) : groupedByProject.length === 0 ? (
          <div className="px-3 py-10 text-center text-xs text-[var(--text-muted)]">
            {showArchived ? "No archived conversations" : "No conversations yet"}
          </div>
        ) : (
          groupedByProject.map((group) => {
            const key = (group.cwd || "workspace").toLowerCase();
            const isCollapsed = collapsedProjects.has(key);
            return (
              <div key={key}>
                <div className="group h-7 flex items-center justify-between px-1.5">
                  <button
                    type="button"
                    onClick={() => toggleProject(key)}
                    className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] min-w-0"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3 h-3 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3 h-3 shrink-0" />
                    )}
                    <span className="truncate">{group.projectName}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNewSession(group.cwd)}
                    aria-label={`New conversation in ${group.projectName}`}
                    className="opacity-0 group-hover:opacity-100 w-5 h-5 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-opacity shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="space-y-0.5 mt-0.5">
                    {group.items.map((session) => {
                      const isActive = session.id === activeSessionId;
                      const isRunning =
                        session.runtime.state === "running" ||
                        session.runtime.state === "compacting";
                      const isAwaiting = session.runtime.state === "awaiting_input";
                      const isError = session.runtime.state === "error";
                      const isRenaming = renamingId === session.id;
                      const isMenuOpen = menuSessionId === session.id;

                      return (
                        <div
                          key={session.id}
                          onMouseEnter={() => {
                            if (isMenuOpen) cancelScheduledMenuClose();
                          }}
                          onMouseLeave={() => {
                            if (isMenuOpen) scheduleMenuClose(session.id);
                          }}
                          className={`relative group h-8 flex items-center gap-1.5 px-2 rounded-lg cursor-pointer transition-colors ${
                            isActive
                              ? "bg-[var(--bg-row-active)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-btn-border)]"
                              : isMenuOpen
                                ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                          onClick={() => !isRenaming && onSelectSession(session.id)}
                        >
                          {/* Live status dot */}
                          <div className="w-2.5 flex items-center justify-center shrink-0">
                            {isRunning ? (
                              <span
                                className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse-dot"
                                aria-label="Agent running"
                              />
                            ) : isAwaiting ? (
                              <span
                                className="w-2 h-2 rounded-full bg-[var(--steer)] animate-pulse-dot"
                                aria-label="Awaiting your input"
                              />
                            ) : isError ? (
                              <span
                                className="w-2 h-2 rounded-full bg-[var(--danger)]"
                                aria-label={session.runtime.lastError || "Last run failed"}
                              />
                            ) : session.parentSessionId ? (
                              <GitFork
                                className="w-2.5 h-2.5 text-[var(--text-muted)]"
                                aria-label="Forked session"
                              />
                            ) : null}
                          </div>

                          {/* Title or inline rename input */}
                          {isRenaming ? (
                            <input
                              ref={renameInputRef}
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onBlur={() => void commitRename(session.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void commitRename(session.id);
                                if (e.key === "Escape") setRenamingId(null);
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="flex-1 min-w-0 bg-[var(--bg-canvas)] border border-[var(--accent)] rounded px-1.5 py-0.5 text-xs text-[var(--text-primary)] focus:outline-none"
                            />
                          ) : (
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-medium truncate leading-snug">
                                {session.title}
                              </div>
                            </div>
                          )}

                          {/* Fixed-size Timestamp / Actions slot (zero overlap & zero layout shift) */}
                          {!isRenaming && (
                            <div className="relative w-7 h-6 flex items-center justify-end shrink-0">
                              <span
                                className={`text-[10px] font-mono tabular-nums text-[var(--text-muted)] transition-opacity duration-100 pointer-events-none ${
                                  isMenuOpen ? "opacity-0" : "group-hover:opacity-0"
                                }`}
                              >
                                {relativeTime(session.modified)}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  cancelScheduledMenuClose();
                                  setMenuSessionId((cur) => (cur === session.id ? null : session.id));
                                }}
                                className={`absolute inset-0 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-opacity duration-100 ${
                                  isMenuOpen
                                    ? "opacity-100 bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                    : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                                }`}
                                aria-label="Conversation options"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}

                          {/* Context menu (wrapped with hover bridge so moving from ... into menu never breaks hover, and leaving closes it cleanly) */}
                          {isMenuOpen && (
                            <div
                              className="absolute right-1 top-7 pt-1 z-40"
                              onMouseEnter={cancelScheduledMenuClose}
                              onMouseLeave={() => scheduleMenuClose(session.id)}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div
                                className="w-40 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-1 text-xs"
                                style={{ boxShadow: "var(--shadow-popover)" }}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuSessionId(null);
                                    setRenameValue(session.name || session.title);
                                    setRenamingId(session.id);
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-left transition-colors"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                                  <span>Rename</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuSessionId(null);
                                    void onForkSession(session.id);
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-left transition-colors"
                                >
                                  <GitFork className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                                  <span>Fork session</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuSessionId(null);
                                    void onArchiveSession(session.id, !session.archived);
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-left transition-colors"
                                >
                                  {session.archived ? (
                                    <>
                                      <ArchiveRestore className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                                      <span>Unarchive</span>
                                    </>
                                  ) : (
                                    <>
                                      <Archive className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                                      <span>Archive</span>
                                    </>
                                  )}
                                </button>
                                <div className="my-1 border-t border-[var(--border-subtle)]" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuSessionId(null);
                                    if (window.confirm(`Delete "${session.title}"? This removes the local session file.`)) {
                                      void onDeleteSession(session.id);
                                    }
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--danger-soft)] text-[var(--danger)] text-left transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Delete</span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Settings Bar */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex-1 inline-flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Settings className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span>Settings</span>
        </button>
        {activeRunsCount > 0 && (
          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent-btn-text)] shrink-0">
            {activeRunsCount} active
          </span>
        )}
        {footerAction}
      </div>
    </aside>
  );
});
