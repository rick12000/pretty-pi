import {
  PanelLeft,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ContextUsageInfo,
  DisplayContentBlock,
  DisplayMessage,
  ImageAttachmentInput,
  RunningSendBehavior,
  SessionDetailResponse,
  SessionSummary,
  ThinkingLevel,
} from "@shared/contracts";
import { api } from "./api";
import { Composer, type SessionTokenTotals } from "./components/Composer";
import { DirectoryPickerModal } from "./components/DirectoryPickerModal";
import {
  ExtensionBlockingPanel,
  ExtensionWidgetsBar,
  NoticeStack,
  TodoListBar,
} from "./components/ExtensionInterface";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { TranscriptView } from "./components/TranscriptView";
import {
  evictSessionDetail,
  seedSessionDetail,
  useSessionSync,
  useWorkspaceSync,
} from "./hooks/useWorkspaceSync";
import { PetToggleButton } from "./pet/PetToggleButton";
import { PetTrack } from "./pet/PetTrack";
import { usePetEnabled } from "./pet/usePetPreferences";

const DRAFT_STORAGE_PREFIX = "pretty-pi:draft:";

function IncognitoIcon({ className = "w-[18px] h-[18px]" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3 11h18" />
      <path d="M5 11l1.7-5.1A2 2 0 0 1 8.6 4.5h6.8a2 2 0 0 1 1.9 1.4L19 11" />
      <circle cx="8" cy="16.5" r="2.75" />
      <circle cx="16" cy="16.5" r="2.75" />
      <path d="M10.75 16.5h2.5" />
    </svg>
  );
}

function loadDraft(key: string): string {
  try {
    return localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(key: string, value: string): void {
  try {
    if (!value) localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${key}`);
    else localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${key}`, value);
  } catch {
    // ignore storage quota errors
  }
}

export function App() {
  const workspace = useWorkspaceSync();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [draftEphemeral, setDraftEphemeral] = useState(false);
  const [draftNoWebAccess, setDraftNoWebAccess] = useState(true);
  const [draftNoCommandGate, setDraftNoCommandGate] = useState(true);
  const [ephemeralSessionId, setEphemeralSessionId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; id: string } | null>(null);
  const [pendingThinking, setPendingThinking] = useState<ThinkingLevel | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dirPickerOpen, setDirPickerOpen] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const { enabled: petEnabled, toggle: togglePet } = usePetEnabled();
  const [petSendNonce, setPetSendNonce] = useState(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const turnElementMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const hasInitializedSelectionRef = useRef(false);
  const knownSessionIdsRef = useRef<Set<string>>(new Set());

  const activeEphemeralIdRef = useRef<string | null>(null);

  const sessionState = useSessionSync(activeSessionId, (newSessionId) => {
    if (activeEphemeralIdRef.current) {
      activeEphemeralIdRef.current = newSessionId;
      setEphemeralSessionId(newSessionId);
      setActiveSessionId(newSessionId);
      return;
    }
    setActiveSessionId(newSessionId);
    void workspace.refreshSessions();
  });

  // Apply theme preference to <html>
  useEffect(() => {
    const pref = workspace.settings?.theme ?? "dark";
    const apply = () => {
      const dark =
        pref === "dark" ||
        (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.classList.toggle("light", !dark);
    };
    apply();
    if (pref === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [workspace.settings?.theme]);

  const activeSessionIsEphemeral = Boolean(
    activeSessionId && (activeSessionId === ephemeralSessionId || sessionState.ephemeral),
  );
  activeEphemeralIdRef.current = activeSessionIsEphemeral ? activeSessionId : null;

  // Dispose an active anonymous session immediately on tab close / page unload
  useEffect(() => {
    const onBeforeUnload = () => {
      const id = activeEphemeralIdRef.current;
      if (!id) return;
      try {
        void fetch(`/api/sessions/${encodeURIComponent(id)}`, {
          method: "DELETE",
          keepalive: true,
        });
      } catch {
        // ignore
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const disposeCurrentEphemeralIfAny = useCallback(() => {
    const id = activeEphemeralIdRef.current;
    if (!id) return;
    activeEphemeralIdRef.current = null;
    setEphemeralSessionId(null);
    evictSessionDetail(id);
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void api.deleteSession(id).catch(() => {});
  }, []);

  // Clear activeSessionId only if a persisted session that was previously present in
  // workspace.sessions disappears (e.g. deleted externally). Ephemeral sessions never
  // appear in workspace.sessions, so never auto-clear them here.
  useEffect(() => {
    if (workspace.loading) return;
    const currentIds = new Set(workspace.sessions.map((s) => s.id));

    if (!hasInitializedSelectionRef.current) {
      hasInitializedSelectionRef.current = true;
      knownSessionIdsRef.current = currentIds;
      return;
    }

    if (
      activeSessionId &&
      activeSessionId !== activeEphemeralIdRef.current &&
      knownSessionIdsRef.current.has(activeSessionId) &&
      !currentIds.has(activeSessionId)
    ) {
      setActiveSessionId(null);
    }
    knownSessionIdsRef.current = currentIds;
  }, [workspace.loading, workspace.sessions, activeSessionId]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSidebarOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const draftKey = activeSessionId ?? (draftEphemeral ? "__ephemeral__" : "__new__");
  const isDraftPersistenceBlocked = activeSessionId ? activeSessionIsEphemeral : draftEphemeral;
  const currentDraft = Object.prototype.hasOwnProperty.call(drafts, draftKey)
    ? drafts[draftKey]
    : isDraftPersistenceBlocked
      ? ""
      : loadDraft(draftKey);

  const setCurrentDraft = useCallback(
    (value: string) => {
      setDrafts((prev) => ({ ...prev, [draftKey]: value }));
      if (!isDraftPersistenceBlocked) {
        saveDraft(draftKey, value);
      }
    },
    [draftKey, isDraftPersistenceBlocked],
  );

  // Draft-first New Conversation: if leaving an active anonymous session, terminate it
  // immediately and wipe its state. If already in an empty draft, stay in it and keep focus.
  const handleStartNewConversation = useCallback(
    (cwd?: string) => {
      setUiError(null);
      if (activeEphemeralIdRef.current) {
        disposeCurrentEphemeralIfAny();
      }
      setDraftEphemeral(false);
      setDraftNoWebAccess(true);
      setDraftNoCommandGate(true);
      setDrafts((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, "__ephemeral__")) return prev;
        const next = { ...prev };
        delete next.__ephemeral__;
        return next;
      });
      setActiveSessionId(null);
      if (cwd) setNewSessionCwd(cwd);
      requestAnimationFrame(() => composerTextareaRef.current?.focus());
    },
    [disposeCurrentEphemeralIfAny],
  );

  const handleToggleIncognito = useCallback(() => {
    setUiError(null);
    const inEphemeralMode = activeSessionId ? activeSessionIsEphemeral : draftEphemeral;
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, "__ephemeral__")) return prev;
      const next = { ...prev };
      delete next.__ephemeral__;
      return next;
    });
    setDraftNoWebAccess(true);
    setDraftNoCommandGate(true);
    if (inEphemeralMode) {
      if (activeEphemeralIdRef.current) {
        disposeCurrentEphemeralIfAny();
      }
      setDraftEphemeral(false);
      setActiveSessionId(null);
    } else {
      setDraftEphemeral(true);
      setActiveSessionId(null);
    }
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  }, [activeSessionId, activeSessionIsEphemeral, draftEphemeral, disposeCurrentEphemeralIfAny]);

  const handleSelectSession = useCallback(
    (id: string) => {
      setUiError(null);
      if (activeEphemeralIdRef.current && activeEphemeralIdRef.current !== id) {
        disposeCurrentEphemeralIfAny();
      }
      setDraftEphemeral(false);
      setDraftNoWebAccess(true);
      setDraftNoCommandGate(true);
      setDrafts((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, "__ephemeral__")) return prev;
        const next = { ...prev };
        delete next.__ephemeral__;
        return next;
      });
      setActiveSessionId(id);
    },
    [disposeCurrentEphemeralIfAny],
  );

  const handleOpenDirectoryPicker = useCallback(() => setDirPickerOpen(true), []);
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleCollapseSidebar = useCallback(() => setSidebarOpen(false), []);

  const handleRenameSession = useCallback(
    async (id: string, name: string) => {
      await api.patchSession(id, { name });
      await workspace.refreshSessions();
    },
    [workspace.refreshSessions],
  );

  const handleArchiveSession = useCallback(
    async (id: string, archived: boolean) => {
      await api.patchSession(id, { archived });
      await workspace.refreshSessions();
    },
    [workspace.refreshSessions],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await api.deleteSession(id);
      evictSessionDetail(id);
      saveDraft(id, "");
      setActiveSessionId((cur) => (cur === id ? null : cur));
      await workspace.refreshSessions();
    },
    [workspace.refreshSessions],
  );

  const handleSend = useCallback(
    async (text: string, images: ImageAttachmentInput[], behavior: RunningSendBehavior) => {
      setUiError(null);
      setPetSendNonce((n) => n + 1);
      const isCurrentlyRunning =
        sessionState.runtime.state === "running" ||
        sessionState.runtime.state === "awaiting_input" ||
        sessionState.runtime.state === "compacting";
      const trimmed = text.trim();
      const shouldShowOptimistic =
        !isCurrentlyRunning &&
        !trimmed.startsWith("/") &&
        !trimmed.startsWith("!");

      let targetId = activeSessionId;
      let createdFresh = false;
      let optimisticId: string | null = null;
      if (!targetId) {
        const targetCwd = newSessionCwd || workspace.settings?.defaultCwd || "";
        const isEphemeral = draftEphemeral;
        const isNoWebAccess =
          Boolean(workspace.capabilities?.webAccessControl.available) && draftNoWebAccess;
        const isNoCommandGate =
          Boolean(workspace.capabilities?.commandGate.available) && draftNoCommandGate;
        const created = await api.createSession({
          cwd: targetCwd,
          ...(pendingModel ? { model: pendingModel } : {}),
          ...(pendingThinking ? { thinkingLevel: pendingThinking } : {}),
          ...(isEphemeral ? { ephemeral: true } : {}),
          ...(workspace.capabilities?.webAccessControl.available
            ? { noWebAccess: isNoWebAccess }
            : {}),
          ...(workspace.capabilities?.commandGate.available
            ? { noCommandGate: isNoCommandGate }
            : {}),
        });
        targetId = created.session.id;
        createdFresh = true;

        const nowIso = new Date().toISOString();
        const singleLineTitle = isEphemeral
          ? "Anonymous Chat"
          : (trimmed || "New conversation").replace(/\s+/g, " ");
        const optimisticTitle =
          singleLineTitle.length > 72 ? `${singleLineTitle.slice(0, 71)}…` : singleLineTitle;
        const optimisticRuntime = {
          state: "running" as const,
          startedAt: Date.now(),
          queuedSteeringCount: 0,
          queuedFollowUpCount: 0,
        };
        const optimisticSummary: SessionSummary = {
          ...created.session,
          title: optimisticTitle,
          firstMessage: isEphemeral ? "(anonymous)" : trimmed || "(image attachment)",
          modified: nowIso,
          messageCount: shouldShowOptimistic ? 1 : 0,
          ...(isEphemeral ? { ephemeral: true } : {}),
          runtime: optimisticRuntime,
        };

        const seededMessages: DisplayMessage[] = [];
        if (shouldShowOptimistic) {
          const content: DisplayContentBlock[] = [];
          if (text) content.push({ type: "text", text });
          for (const img of images) {
            content.push({ type: "image", data: img.data, mimeType: img.mimeType });
          }
          optimisticId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          seededMessages.push({
            id: optimisticId,
            role: "user",
            timestamp: Date.now(),
            content,
          });
        }

        const seededDetail: SessionDetailResponse = {
          ...created.detail,
          ...(isEphemeral ? { ephemeral: true } : {}),
          session: optimisticSummary,
          messages: seededMessages,
          runtimeSnapshot: {
            ...created.detail.runtimeSnapshot,
            ...(isEphemeral ? { ephemeral: true } : {}),
            messages: seededMessages,
            runtime: optimisticRuntime,
          },
        };

        // Persisted chats appear immediately in sidebar & LRU cache.
        // Anonymous chats MUST stay out of both sidebar and client cache.
        if (isEphemeral) {
          activeEphemeralIdRef.current = targetId;
          setEphemeralSessionId(targetId);
        } else {
          workspace.upsertSession(optimisticSummary);
          seedSessionDetail(targetId, seededDetail);
        }
        setActiveSessionId(targetId);
      } else if (shouldShowOptimistic) {
        optimisticId = sessionState.addOptimisticUserMessage(text, images);
      }

      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        await api.sendMessage(targetId, {
          message: text,
          images: images.length > 0 ? images : undefined,
          behavior,
          requestId,
        });
      } catch (err) {
        if (createdFresh) {
          evictSessionDetail(targetId);
          setEphemeralSessionId(null);
          activeEphemeralIdRef.current = null;
          setActiveSessionId(null);
          void api.deleteSession(targetId).finally(() => void workspace.refreshSessions());
        } else if (optimisticId) {
          sessionState.removeOptimisticUserMessage(optimisticId);
        }
        const msg = err instanceof Error ? err.message : String(err);
        setUiError(msg);
        throw err;
      }
    },
    [
      activeSessionId,
      draftEphemeral,
      draftNoWebAccess,
      draftNoCommandGate,
      workspace.capabilities?.webAccessControl.available,
      workspace.capabilities?.commandGate.available,
      newSessionCwd,
      workspace.settings?.defaultCwd,
      workspace.upsertSession,
      workspace.refreshSessions,
      sessionState,
      pendingModel,
      pendingThinking,
    ],
  );

  const handleEditMessage = useCallback(
    async (msg: DisplayMessage) => {
      if (!activeSessionId) return;
      setUiError(null);
      try {
        const res = await api.navigateTree(activeSessionId, msg.id);
        if (!res.cancelled) {
          const text =
            res.editorText ??
            msg.content
              .filter((b): b is { type: "text"; text: string } => b.type === "text")
              .map((b) => b.text)
              .join("\n\n");
          setCurrentDraft(text);
          await sessionState.reloadTranscript(res.detail.leafId);
        }
      } catch (err) {
        setUiError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, setCurrentDraft, sessionState],
  );

  const handleForkFromMessage = useCallback(
    async (msg: DisplayMessage) => {
      if (!activeSessionId) return;
      setUiError(null);
      try {
        const res = await api.forkSession(activeSessionId, { beforeEntryId: msg.id });
        if (res.restoredPromptText) {
          setDrafts((prev) => ({ ...prev, [res.sessionId]: res.restoredPromptText! }));
          saveDraft(res.sessionId, res.restoredPromptText);
        }
        seedSessionDetail(res.sessionId, res.detail);
        workspace.upsertSession(res.detail.session);
        setActiveSessionId(res.sessionId);
        void workspace.refreshSessions();
      } catch (err) {
        setUiError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, workspace],
  );

  const handleForkAtResponse = useCallback(
    async (msg: DisplayMessage) => {
      if (!activeSessionId) return;
      setUiError(null);
      try {
        const res = await api.forkSession(activeSessionId, { atEntryId: msg.id });
        seedSessionDetail(res.sessionId, res.detail);
        workspace.upsertSession(res.detail.session);
        setActiveSessionId(res.sessionId);
        void workspace.refreshSessions();
      } catch (err) {
        setUiError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, workspace],
  );

  const handleForkCurrentSession = useCallback(
    async (sessionId: string) => {
      setUiError(null);
      try {
        const res = await api.forkSession(sessionId, {});
        seedSessionDetail(res.sessionId, res.detail);
        workspace.upsertSession(res.detail.session);
        setActiveSessionId(res.sessionId);
        void workspace.refreshSessions();
      } catch (err) {
        setUiError(err instanceof Error ? err.message : String(err));
      }
    },
    [workspace],
  );

  const handleSwitchBranch = useCallback(
    async (targetLeafId: string) => {
      if (!activeSessionId) return;
      try {
        await api.navigateTree(activeSessionId, targetLeafId);
        await sessionState.reloadTranscript(targetLeafId);
      } catch (err) {
        setUiError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, sessionState],
  );

  const isRunning =
    sessionState.runtime.state === "running" ||
    sessionState.runtime.state === "awaiting_input" ||
    sessionState.runtime.state === "compacting";

  const newConversationWorkspace = newSessionCwd || workspace.settings?.defaultCwd || "";

  // Strictly separate active-session model from draft new-conversation model so
  // leaving a past conversation never shadows model picks in a new conversation.
  const effectiveModel = activeSessionId
    ? (sessionState.model ?? workspace.defaultModel)
    : (pendingModel ?? workspace.defaultModel);

  // Cumulative session token totals (input, output, cache, total) for the Context hover popover
  const sessionTokens = useMemo<SessionTokenTotals>(() => {
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let total = 0;
    const seenIds = new Set<string>();
    const addMsg = (m: DisplayMessage) => {
      if (m.role !== "assistant" || !m.usage || seenIds.has(m.id)) return;
      seenIds.add(m.id);
      input += m.usage.input || 0;
      output += m.usage.output || 0;
      cacheRead += m.usage.cacheRead || 0;
      cacheWrite += m.usage.cacheWrite || 0;
      total +=
        m.usage.totalTokens ||
        (m.usage.input || 0) +
          (m.usage.output || 0) +
          (m.usage.cacheRead || 0) +
          (m.usage.cacheWrite || 0);
    };
    for (const m of sessionState.messages) addMsg(m);
    if (sessionState.streamingMessage) addMsg(sessionState.streamingMessage);
    return { input, output, cacheRead, cacheWrite, total };
  }, [sessionState.messages, sessionState.streamingMessage]);

  // Fallback context usage for idle historical sessions before SSE boots LiveSession
  const effectiveContextUsage = useMemo<ContextUsageInfo | null>(() => {
    if (sessionState.contextUsage) return sessionState.contextUsage;
    if (!activeSessionId) return null;
    const modelInfo = workspace.models.find(
      (m) => effectiveModel && m.provider === effectiveModel.provider && m.id === effectiveModel.id,
    );
    const contextWindow = modelInfo?.contextWindow ?? 0;
    for (let i = sessionState.messages.length - 1; i >= 0; i--) {
      const m = sessionState.messages[i];
      if (m.role === "assistant" && m.usage && m.stopReason !== "aborted" && m.stopReason !== "error") {
        const tokens =
          m.usage.totalTokens ||
          (m.usage.input || 0) +
            (m.usage.output || 0) +
            (m.usage.cacheRead || 0) +
            (m.usage.cacheWrite || 0);
        return {
          tokens,
          contextWindow,
          percent: contextWindow > 0 ? (tokens / contextWindow) * 100 : null,
        };
      }
    }
    return null;
  }, [sessionState.contextUsage, sessionState.messages, activeSessionId, workspace.models, effectiveModel]);

  const handleCustomResize = useCallback(
    (id: string, columns: number, rows: number) => {
      if (!activeSessionId) return;
      void api.resizeExtensionUi(activeSessionId, { id, columns, rows }).catch(() => {});
    },
    [activeSessionId],
  );

  const handleToggleTrust = useCallback(async () => {
    if (!sessionState.projectTrust) return;
    setUiError(null);
    try {
      await api.setProjectTrust(sessionState.projectTrust.cwd, true);
      await sessionState.reloadTranscript();
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionState]);

  const petFooterAction = useMemo(
    () => <PetToggleButton enabled={petEnabled} onToggle={togglePet} />,
    [petEnabled, togglePet],
  );

  return (
    <div className="h-full w-full flex bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {/* Left Sidebar (memoized so typing & 33ms streaming never re-render it) */}
      {sidebarOpen && (
        <Sidebar
          sessions={workspace.sessions}
          activeSessionId={activeSessionId}
          newSessionWorkspace={newConversationWorkspace}
          searchInputRef={searchInputRef}
          onSelectSession={handleSelectSession}
          onNewSession={handleStartNewConversation}
          onOpenDirectoryPicker={handleOpenDirectoryPicker}
          onRenameSession={handleRenameSession}
          onArchiveSession={handleArchiveSession}
          onForkSession={handleForkCurrentSession}
          onDeleteSession={handleDeleteSession}
          onOpenSettings={handleOpenSettings}
          onCollapseSidebar={handleCollapseSidebar}
          footerAction={petFooterAction}
        />
      )}

      {/* Main Conversation Workspace (no top bar for maximum vertical space) */}
      <main className="relative flex-1 min-w-0 h-full flex flex-col">
        {!sidebarOpen && (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Show sidebar"
            className="absolute top-3 left-3 z-30 p-1.5 rounded-lg bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
        )}

        {/* Top-right Incognito / Ephemeral Chat Trigger */}
        {(() => {
          const isEphemeralView = activeSessionId ? activeSessionIsEphemeral : draftEphemeral;
          return (
            <button
              type="button"
              onClick={handleToggleIncognito}
              aria-pressed={isEphemeralView}
              aria-label={isEphemeralView ? "Exit ephemeral chat" : "Start ephemeral chat"}
              className={`absolute top-3 right-3 z-30 p-1.5 rounded-lg border transition-colors ${
                isEphemeralView
                  ? "bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  : "bg-transparent border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <IncognitoIcon className="w-[18px] h-[18px]" />
            </button>
          );
        })()}

        {/* Project Trust Banner (when workspace has untrusted .pi/ resources) */}
        {sessionState.projectTrust &&
          sessionState.projectTrust.requiresTrust &&
          !sessionState.projectTrust.trusted && (
            <div className="px-6 py-2 bg-[var(--steer-soft)] border-b border-[var(--steer)]/30 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-[var(--text-primary)] min-w-0">
                <ShieldAlert className="w-4 h-4 text-[var(--steer)] shrink-0" />
                <span className="truncate">
                  Project-local extensions/settings in{" "}
                  <code className="font-mono">{sessionState.projectTrust.cwd}</code> are disabled
                  until trusted.
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleTrust()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--steer)] text-white font-medium hover:opacity-90 shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Trust folder</span>
              </button>
            </div>
          )}

        {/* Transient API Error Banner */}
        {(uiError || sessionState.error) && (
          <div className="px-6 py-2 bg-[var(--danger-soft)] border-b border-[var(--danger)]/35 flex items-center justify-between gap-3 text-xs text-[var(--danger)]">
            <span className="truncate">{uiError || sessionState.error}</span>
            <button
              type="button"
              onClick={() => {
                setUiError(null);
                sessionState.clearError();
              }}
              className="text-xs underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Transcript (with floating round indicators to the left of the scrollbar) */}
        <div className="flex-1 min-h-0 flex">
          <TranscriptView
            sessionId={activeSessionId}
            ephemeral={activeSessionId ? activeSessionIsEphemeral : draftEphemeral}
            messages={sessionState.messages}
            streamingMessage={sessionState.streamingMessage}
            activeTools={sessionState.activeTools}
            isRunning={isRunning}
            isCompacting={sessionState.runtime.state === "compacting"}
            loading={sessionState.loading}
            extensionHeader={sessionState.extensionHeader}
            scrollContainerRef={scrollContainerRef}
            turnElementMapRef={turnElementMapRef}
            onEditMessage={(m) => void handleEditMessage(m)}
            onForkFromMessage={(m) => void handleForkFromMessage(m)}
            onForkAtResponse={(m) => void handleForkAtResponse(m)}
            onSwitchBranch={(leaf) => void handleSwitchBranch(leaf)}
          />
        </div>

        {/* Bottom Composer Dock + Extension UI Surfaces (clean, divider-free transition from transcript) */}
        <div className="shrink-0 px-8 sm:px-12 pt-1.5 pb-4 bg-[var(--bg-canvas)]">
          <div className="w-full max-w-[768px] mx-auto">
            {sessionState.pendingUiRequest && activeSessionId && (
              <ExtensionBlockingPanel
                request={sessionState.pendingUiRequest}
                onRespond={async (response) => {
                  try {
                    await api.answerExtensionUi(activeSessionId, response);
                  } catch (err) {
                    setUiError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onCustomInput={async (id, inputs) => {
                  try {
                    await api.sendCustomUiInput(activeSessionId, id, inputs);
                  } catch (err) {
                    setUiError(err instanceof Error ? err.message : String(err));
                  }
                }}
                onCustomResize={handleCustomResize}
              />
            )}

            <TodoListBar todos={sessionState.todos} />

            <ExtensionWidgetsBar
              widgets={sessionState.extensionWidgets}
              placement="aboveEditor"
            />

            <PetTrack
              enabled={petEnabled}
              isRunning={isRunning}
              sendNonce={petSendNonce}
            />

            <Composer
              sessionId={activeSessionId}
              draft={currentDraft}
              onDraftChange={setCurrentDraft}
              models={workspace.models}
              favoriteModels={workspace.settings?.favoriteModels ?? []}
              currentModel={effectiveModel}
              onToggleFavoriteModel={(modelKey) => {
                const current = workspace.settings?.favoriteModels ?? [];
                const next = current.includes(modelKey)
                  ? current.filter((k) => k !== modelKey)
                  : [...current, modelKey];
                void workspace.updateSettings({ favoriteModels: next });
              }}
              thinkingLevel={
                activeSessionId
                  ? sessionState.thinkingLevel
                  : pendingThinking ?? workspace.defaultModel?.thinkingLevel ?? "low"
              }
              contextUsage={effectiveContextUsage}
              sessionTokens={sessionTokens}
              runtime={sessionState.runtime}
              queuedPrompts={sessionState.queuedPrompts}
              webAccessControlAvailable={Boolean(
                workspace.capabilities?.webAccessControl.available,
              )}
              noWebAccess={activeSessionId ? sessionState.noWebAccess : draftNoWebAccess}
              onToggleNoWebAccess={() => setDraftNoWebAccess((v) => !v)}
              commandGateAvailable={Boolean(workspace.capabilities?.commandGate.available)}
              noCommandGate={activeSessionId ? sessionState.noCommandGate : draftNoCommandGate}
              onToggleNoCommandGate={() => setDraftNoCommandGate((v) => !v)}
              defaultRunningBehavior={workspace.settings?.defaultRunningBehavior ?? "queue"}
              onChangeRunningBehavior={(nextBehavior) => {
                void workspace.updateSettings({ defaultRunningBehavior: nextBehavior });
              }}
              externalTextareaRef={composerTextareaRef}
              onSend={handleSend}
              onStop={async () => {
                if (!activeSessionId) return;
                try {
                  await api.stopSession(activeSessionId);
                } catch (err) {
                  setUiError(err instanceof Error ? err.message : String(err));
                }
              }}
              onRemoveQueued={async (queueId) => {
                if (!activeSessionId) return;
                try {
                  await api.removeQueuedPrompt(activeSessionId, queueId);
                } catch (err) {
                  setUiError(err instanceof Error ? err.message : String(err));
                }
              }}
              onSelectModel={async (provider, id) => {
                setUiError(null);
                if (activeSessionId) {
                  try {
                    const res = await api.setModel(activeSessionId, provider, id);
                    sessionState.applyModelState({
                      model: res.model,
                      thinkingLevel: res.thinkingLevel,
                    });
                  } catch (err) {
                    setUiError(err instanceof Error ? err.message : String(err));
                  }
                } else {
                  setPendingModel({ provider, id });
                  const info = workspace.models.find(
                    (m) => m.provider === provider && m.id === id,
                  );
                  if (info) {
                    const supported = info.supportedThinkingLevels;
                    if (info.defaultThinking && supported.includes(info.defaultThinking)) {
                      setPendingThinking(info.defaultThinking);
                    } else if (pendingThinking && !supported.includes(pendingThinking)) {
                      setPendingThinking(supported[supported.length - 1] ?? "off");
                    }
                  }
                }
              }}
              onSelectThinking={async (level: ThinkingLevel) => {
                setUiError(null);
                if (activeSessionId) {
                  try {
                    const res = await api.setThinkingLevel(activeSessionId, level);
                    sessionState.applyModelState({ thinkingLevel: res.thinkingLevel });
                  } catch (err) {
                    setUiError(err instanceof Error ? err.message : String(err));
                  }
                } else {
                  setPendingThinking(level);
                }
              }}
              onCompact={async () => {
                if (!activeSessionId) return;
                try {
                  await api.compactSession(activeSessionId);
                } catch (err) {
                  setUiError(err instanceof Error ? err.message : String(err));
                }
              }}
            />

            <ExtensionWidgetsBar
              widgets={sessionState.extensionWidgets}
              placement="belowEditor"
            />
          </div>
        </div>
      </main>

      {/* Modals & Toasts */}
      <SettingsModal
        open={settingsOpen}
        settings={workspace.settings}
        onUpdateSettings={workspace.updateSettings}
        onTrustChanged={() => {
          void sessionState.reloadTranscript();
        }}
        onClose={() => setSettingsOpen(false)}
      />

      <DirectoryPickerModal
        open={dirPickerOpen}
        initialPath={newConversationWorkspace}
        recentWorkspaces={workspace.recentWorkspaces}
        onSelect={(cwd) => {
          setDirPickerOpen(false);
          setNewSessionCwd(cwd);
        }}
        onClose={() => setDirPickerOpen(false)}
      />

      <NoticeStack
        notices={sessionState.notices}
        onDismiss={sessionState.dismissNotice}
      />
    </div>
  );
}
