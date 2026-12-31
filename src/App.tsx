import { PanelLeft, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { extractTextFromRawContent, formatSessionTitle, isSessionActive } from "@shared/content";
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
import { Composer, type SessionTokenTotals } from "./components/composer/Composer";
import {
  ExtensionWidgetsBar,
  NoticeStack,
  TodoListBar,
} from "./components/extensions/ExtensionBars";
import { ExtensionBlockingPanel } from "./components/extensions/ExtensionBlockingPanel";
import { DirectoryPickerModal } from "./components/modals/DirectoryPickerModal";
import { SearchConversationsModal } from "./components/modals/SearchConversationsModal";
import { SettingsModal } from "./components/modals/SettingsModal";
import { Sidebar, type SidebarRevealRequest } from "./components/Sidebar";
import { TranscriptView } from "./components/transcript/TranscriptView";
import {
  evictSessionDetail,
  seedSessionDetail,
  useSessionSync,
} from "./hooks/useSessionSync";
import { useWorkspaceSync } from "./hooks/useWorkspaceSync";
import { PetToggleButton } from "./pet/PetToggleButton";
import { PetTrack } from "./pet/PetTrack";
import { usePetEnabled } from "./pet/usePetPreferences";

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

const DRAFT_STORAGE_PREFIX = "pretty-pi:draft:";
const DRAFT_SAVE_DEBOUNCE_MS = 200;
const EMPTY_FAVORITE_MODELS: string[] = [];
const pendingDraftWrites = new Map<string, string>();
let draftFlushTimer: ReturnType<typeof setTimeout> | null = null;

function persistDraftNow(key: string, value: string): void {
  try {
    if (!value) localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${key}`);
    else localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${key}`, value);
  } catch {
    // ignore storage quota errors
  }
}

function flushPendingDrafts(): void {
  if (draftFlushTimer !== null) {
    clearTimeout(draftFlushTimer);
    draftFlushTimer = null;
  }
  if (pendingDraftWrites.size === 0) return;
  for (const [key, value] of pendingDraftWrites) {
    persistDraftNow(key, value);
  }
  pendingDraftWrites.clear();
}

function loadDraft(key: string): string {
  if (pendingDraftWrites.has(key)) {
    return pendingDraftWrites.get(key) ?? "";
  }
  try {
    return localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(key: string, value: string): void {
  pendingDraftWrites.delete(key);
  persistDraftNow(key, value);
}

function scheduleSaveDraft(key: string, value: string): void {
  pendingDraftWrites.set(key, value);
  if (draftFlushTimer !== null) return;
  draftFlushTimer = setTimeout(flushPendingDrafts, DRAFT_SAVE_DEBOUNCE_MS);
}

function omitKey(prev: Record<string, string>, key: string): Record<string, string> {
  if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarRevealRequest, setSidebarRevealRequest] = useState<SidebarRevealRequest | null>(
    null,
  );
  const [uiError, setUiError] = useState<string | null>(null);
  const { enabled: petEnabled, toggle: togglePet } = usePetEnabled();
  const [petSendNonce, setPetSendNonce] = useState(0);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const turnElementMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const hasInitializedSelectionRef = useRef(false);
  const knownSessionIdsRef = useRef<Set<string>>(new Set());
  const activeEphemeralIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  const sessionState = useSessionSync(activeSessionId, workspace.sessionStream, (newSessionId) => {
    if (activeEphemeralIdRef.current) {
      activeEphemeralIdRef.current = newSessionId;
      setEphemeralSessionId(newSessionId);
      setActiveSessionId(newSessionId);
      return;
    }
    setActiveSessionId(newSessionId);
    void workspace.refreshSessions();
  });

  const themePref = workspace.settings?.theme ?? "dark";
  useEffect(() => {
    const apply = () => {
      const dark =
        themePref === "dark" ||
        (themePref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.classList.toggle("light", !dark);
    };
    apply();
    if (themePref === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [themePref]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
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

  const activeSessionIsEphemeral = Boolean(
    activeSessionId && (activeSessionId === ephemeralSessionId || sessionState.ephemeral),
  );
  activeEphemeralIdRef.current = activeSessionIsEphemeral ? activeSessionId : null;

  useEffect(() => {
    const onUnload = () => {
      flushPendingDrafts();
      const id = activeEphemeralIdRef.current;
      if (!id) return;
      try {
        void fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true });
      } catch {
        // ignore
      }
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", flushPendingDrafts);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", flushPendingDrafts);
    };
  }, []);

  const disposeCurrentEphemeralIfAny = useCallback(() => {
    const id = activeEphemeralIdRef.current;
    if (!id) return;
    activeEphemeralIdRef.current = null;
    setEphemeralSessionId(null);
    evictSessionDetail(id);
    setDrafts((prev) => omitKey(prev, id));
    void api.deleteSession(id).catch(() => {});
  }, []);

  const resetDraftFlags = useCallback(() => {
    setDraftNoWebAccess(true);
    setDraftNoCommandGate(true);
    setDrafts((prev) => omitKey(prev, "__ephemeral__"));
  }, []);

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
      if (!isDraftPersistenceBlocked) scheduleSaveDraft(draftKey, value);
    },
    [draftKey, isDraftPersistenceBlocked],
  );
  const setCurrentDraftRef = useRef(setCurrentDraft);
  setCurrentDraftRef.current = setCurrentDraft;

  const handleStartNewConversation = useCallback(
    (cwd?: string) => {
      setUiError(null);
      disposeCurrentEphemeralIfAny();
      setDraftEphemeral(false);
      resetDraftFlags();
      setActiveSessionId(null);
      if (cwd) setNewSessionCwd(cwd);
      requestAnimationFrame(() => composerTextareaRef.current?.focus());
    },
    [disposeCurrentEphemeralIfAny, resetDraftFlags],
  );

  const handleToggleIncognito = useCallback(() => {
    setUiError(null);
    const inEphemeralMode = activeSessionId ? activeSessionIsEphemeral : draftEphemeral;
    resetDraftFlags();
    if (inEphemeralMode) {
      disposeCurrentEphemeralIfAny();
      setDraftEphemeral(false);
    } else {
      setDraftEphemeral(true);
    }
    setActiveSessionId(null);
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  }, [
    activeSessionId,
    activeSessionIsEphemeral,
    draftEphemeral,
    disposeCurrentEphemeralIfAny,
    resetDraftFlags,
  ]);

  const handleSelectSession = useCallback(
    (id: string) => {
      setUiError(null);
      if (activeEphemeralIdRef.current && activeEphemeralIdRef.current !== id) {
        disposeCurrentEphemeralIfAny();
      }
      setDraftEphemeral(false);
      resetDraftFlags();
      setActiveSessionId(id);
    },
    [disposeCurrentEphemeralIfAny, resetDraftFlags],
  );

  const runAction = useCallback(async (action: () => Promise<void>) => {
    setUiError(null);
    try {
      await action();
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleSend = useCallback(
    async (
      text: string,
      images: ImageAttachmentInput[],
      behavior: RunningSendBehavior,
    ): Promise<"sent" | "restore" | "switched"> => {
      setUiError(null);
      setPetSendNonce((n) => n + 1);
      const isCurrentlyRunning = isSessionActive(sessionState.runtime);
      const trimmed = text.trim();
      const shouldShowOptimistic =
        !isCurrentlyRunning && !trimmed.startsWith("/") && !trimmed.startsWith("!");

      const originSessionId = activeSessionId;
      let targetId = activeSessionId;
      let createdFresh = false;
      let optimistic: { id: string; prevRuntime: typeof sessionState.runtime } | null = null;

      if (!targetId) {
        const targetCwd = newSessionCwd || workspace.settings?.defaultCwd || "";
        const isEphemeral = draftEphemeral;
        let created: Awaited<ReturnType<typeof api.createSession>>;
        try {
          created = await api.createSession({
            cwd: targetCwd,
            ...(pendingModel ? { model: pendingModel } : {}),
            ...(pendingThinking ? { thinkingLevel: pendingThinking } : {}),
            ...(isEphemeral ? { ephemeral: true } : {}),
            ...(workspace.capabilities?.webAccessControl.available
              ? { noWebAccess: draftNoWebAccess }
              : {}),
            ...(workspace.capabilities?.commandGate.available
              ? { noCommandGate: draftNoCommandGate }
              : {}),
          });
        } catch (err) {
          setUiError(err instanceof Error ? err.message : String(err));
          return activeSessionIdRef.current === originSessionId ? "restore" : "switched";
        }
        targetId = created.session.id;
        createdFresh = true;

        const optimisticRuntime = {
          state: "running" as const,
          startedAt: Date.now(),
          queuedSteeringCount: 0,
          queuedFollowUpCount: 0,
        };
        const optimisticSummary: SessionSummary = {
          ...created.session,
          title: isEphemeral
            ? "Anonymous Chat"
            : formatSessionTitle(trimmed, "New conversation"),
          firstMessage: isEphemeral ? "(anonymous)" : trimmed || "(image attachment)",
          modified: new Date().toISOString(),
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
          const optId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          seededMessages.push({ id: optId, role: "user", timestamp: Date.now(), content });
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

        if (isEphemeral) {
          activeEphemeralIdRef.current = targetId;
          setEphemeralSessionId(targetId);
        } else {
          workspace.upsertSession(optimisticSummary);
          seedSessionDetail(targetId, seededDetail);
        }
        activeSessionIdRef.current = targetId;
        setActiveSessionId(targetId);
      } else if (shouldShowOptimistic) {
        optimistic = sessionState.addOptimisticUserMessage(text, images);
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
        return "sent";
      } catch (err) {
        const stillOnTarget = activeSessionIdRef.current === targetId;
        if (createdFresh) {
          evictSessionDetail(targetId);
          if (stillOnTarget) {
            setEphemeralSessionId(null);
            activeEphemeralIdRef.current = null;
            activeSessionIdRef.current = null;
            setActiveSessionId(null);
          }
          void api.deleteSession(targetId).finally(() => void workspace.refreshSessions());
          setUiError(err instanceof Error ? err.message : String(err));
          return stillOnTarget ? "restore" : "switched";
        }
        if (optimistic) {
          sessionState.removeOptimisticUserMessage(optimistic.id, optimistic.prevRuntime);
        }
        setUiError(err instanceof Error ? err.message : String(err));
        return stillOnTarget ? "restore" : "switched";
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
      sessionState.runtime,
      sessionState.addOptimisticUserMessage,
      sessionState.removeOptimisticUserMessage,
      pendingModel,
      pendingThinking,
    ],
  );

  const openForkedSession = useCallback(
    (res: { sessionId: string; restoredPromptText?: string; detail: SessionDetailResponse }) => {
      if (res.restoredPromptText) {
        setDrafts((prev) => ({ ...prev, [res.sessionId]: res.restoredPromptText! }));
        saveDraft(res.sessionId, res.restoredPromptText);
      }
      seedSessionDetail(res.sessionId, res.detail);
      workspace.upsertSession(res.detail.session);
      setActiveSessionId(res.sessionId);
      void workspace.refreshSessions();
    },
    [workspace.upsertSession, workspace.refreshSessions],
  );

  const handleEditMessage = useCallback(
    (msg: DisplayMessage) =>
      void runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (!sid) return;
        const res = await api.navigateTree(sid, msg.id);
        if (!res.cancelled) {
          setCurrentDraftRef.current(res.editorText ?? extractTextFromRawContent(msg.content));
          await sessionState.reloadTranscript(res.detail.leafId);
        }
      }),
    [runAction, sessionState.reloadTranscript],
  );

  const handleForkFromMessage = useCallback(
    (m: DisplayMessage) =>
      void runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (!sid) return;
        openForkedSession(await api.forkSession(sid, { beforeEntryId: m.id }));
      }),
    [runAction, openForkedSession],
  );

  const handleForkAtResponse = useCallback(
    (m: DisplayMessage) =>
      void runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (!sid) return;
        openForkedSession(await api.forkSession(sid, { atEntryId: m.id }));
      }),
    [runAction, openForkedSession],
  );

  const handleSwitchBranch = useCallback(
    (leaf: string) =>
      void runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (!sid) return;
        await api.navigateTree(sid, leaf);
        await sessionState.reloadTranscript(leaf);
      }),
    [runAction, sessionState.reloadTranscript],
  );

  const handleOpenDirectoryPicker = useCallback(() => setDirPickerOpen(true), []);
  const handleOpenSearch = useCallback(() => setSearchOpen(true), []);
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

  const handleForkSession = useCallback(
    (id: string) => runAction(async () => openForkedSession(await api.forkSession(id, {}))),
    [runAction, openForkedSession],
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

  const favoriteModelsRef = useRef<string[]>(workspace.settings?.favoriteModels ?? []);
  favoriteModelsRef.current = workspace.settings?.favoriteModels ?? [];
  const handleToggleFavoriteModel = useCallback(
    (modelKey: string) => {
      const current = favoriteModelsRef.current;
      const next = current.includes(modelKey)
        ? current.filter((k) => k !== modelKey)
        : [...current, modelKey];
      void workspace.updateSettings({ favoriteModels: next });
    },
    [workspace.updateSettings],
  );

  const handleToggleNoWebAccess = useCallback(() => setDraftNoWebAccess((v) => !v), []);
  const handleToggleNoCommandGate = useCallback(() => setDraftNoCommandGate((v) => !v), []);
  const handleChangeRunningBehavior = useCallback(
    (nextBehavior: RunningSendBehavior) => {
      void workspace.updateSettings({ defaultRunningBehavior: nextBehavior });
    },
    [workspace.updateSettings],
  );

  const handleStop = useCallback(
    () =>
      runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (sid) await api.stopSession(sid);
      }),
    [runAction],
  );

  const handleRemoveQueued = useCallback(
    (queueId: string) =>
      runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (sid) await api.removeQueuedPrompt(sid, queueId);
      }),
    [runAction],
  );

  const modelsRef = useRef(workspace.models);
  modelsRef.current = workspace.models;
  const pendingThinkingRef = useRef(pendingThinking);
  pendingThinkingRef.current = pendingThinking;

  const handleSelectModel = useCallback(
    (provider: string, id: string) =>
      runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (sid) {
          const res = await api.setModel(sid, provider, id);
          sessionState.applyModelState({
            model: res.model,
            thinkingLevel: res.thinkingLevel,
          });
        } else {
          setPendingModel({ provider, id });
          const info = modelsRef.current.find((m) => m.provider === provider && m.id === id);
          if (info) {
            const supported = info.supportedThinkingLevels;
            const curPendingThinking = pendingThinkingRef.current;
            if (info.defaultThinking && supported.includes(info.defaultThinking)) {
              setPendingThinking(info.defaultThinking);
            } else if (curPendingThinking && !supported.includes(curPendingThinking)) {
              setPendingThinking(supported[supported.length - 1] ?? "off");
            }
          }
        }
      }),
    [runAction, sessionState.applyModelState],
  );

  const handleSelectThinking = useCallback(
    (level: ThinkingLevel) =>
      runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (sid) {
          const res = await api.setThinkingLevel(sid, level);
          sessionState.applyModelState({ thinkingLevel: res.thinkingLevel });
        } else {
          setPendingThinking(level);
        }
      }),
    [runAction, sessionState.applyModelState],
  );

  const handleCompact = useCallback(
    () =>
      runAction(async () => {
        const sid = activeSessionIdRef.current;
        if (sid) await api.compactSession(sid);
      }),
    [runAction],
  );

  const handleCustomResize = useCallback(
    (id: string, columns: number, rows: number) => {
      if (!activeSessionId) return;
      void api.resizeExtensionUi(activeSessionId, { id, columns, rows }).catch(() => {});
    },
    [activeSessionId],
  );

  const isRunning = isSessionActive(sessionState.runtime);
  const isEphemeralView = activeSessionId ? activeSessionIsEphemeral : draftEphemeral;
  const newConversationWorkspace = newSessionCwd || workspace.settings?.defaultCwd || "";
  const effectiveModel = activeSessionId
    ? (sessionState.model ?? workspace.defaultModel)
    : (pendingModel ?? workspace.defaultModel);

  const settledTokens = useMemo(() => {
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let total = 0;
    const seen = new Set<string>();
    for (const m of sessionState.messages) {
      if (m.role !== "assistant" || !m.usage || seen.has(m.id)) continue;
      seen.add(m.id);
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
    }
    return { input, output, cacheRead, cacheWrite, total, seen };
  }, [sessionState.messages]);

  const sessionTokens = useMemo<SessionTokenTotals>(() => {
    const live = sessionState.streamingMessage;
    if (!live || live.role !== "assistant" || !live.usage || settledTokens.seen.has(live.id)) {
      return settledTokens;
    }
    const u = live.usage;
    return {
      input: settledTokens.input + (u.input || 0),
      output: settledTokens.output + (u.output || 0),
      cacheRead: settledTokens.cacheRead + (u.cacheRead || 0),
      cacheWrite: settledTokens.cacheWrite + (u.cacheWrite || 0),
      total:
        settledTokens.total +
        (u.totalTokens ||
          (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0)),
    };
  }, [settledTokens, sessionState.streamingMessage]);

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

  const petFooterAction = useMemo(
    () => <PetToggleButton enabled={petEnabled} onToggle={togglePet} />,
    [petEnabled, togglePet],
  );

  if (workspace.tabLimitMessage) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-6">
        <div className="max-w-md w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 text-center space-y-3">
          <h1 className="text-base font-semibold tracking-tight m-0">Too many tabs open</h1>
          <p className="text-xs leading-relaxed text-[var(--text-secondary)] m-0">
            {workspace.tabLimitMessage}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      {sidebarOpen && (
        <Sidebar
          sessions={workspace.sessions}
          activeSessionId={activeSessionId}
          newSessionWorkspace={newConversationWorkspace}
          revealRequest={sidebarRevealRequest}
          onSelectSession={handleSelectSession}
          onNewSession={handleStartNewConversation}
          onOpenDirectoryPicker={handleOpenDirectoryPicker}
          onOpenSearch={handleOpenSearch}
          onRenameSession={handleRenameSession}
          onArchiveSession={handleArchiveSession}
          onForkSession={handleForkSession}
          onDeleteSession={handleDeleteSession}
          onOpenSettings={handleOpenSettings}
          onCollapseSidebar={handleCollapseSidebar}
          footerAction={petFooterAction}
        />
      )}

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

        {sessionState.projectTrust?.requiresTrust && !sessionState.projectTrust.trusted && (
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
              onClick={() =>
                void runAction(async () => {
                  await api.setProjectTrust(sessionState.projectTrust!.cwd, true);
                  await sessionState.reloadTranscript();
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--steer)] text-white font-medium hover:opacity-90 shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Trust folder</span>
            </button>
          </div>
        )}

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

        <div className="flex-1 min-h-0 flex">
          <TranscriptView
            sessionId={activeSessionId}
            ephemeral={isEphemeralView}
            messages={sessionState.messages}
            streamingMessage={sessionState.streamingMessage}
            activeTools={sessionState.activeTools}
            isRunning={isRunning}
            isCompacting={sessionState.runtime.state === "compacting"}
            loading={sessionState.loading}
            extensionHeader={sessionState.extensionHeader}
            scrollContainerRef={scrollContainerRef}
            turnElementMapRef={turnElementMapRef}
            onEditMessage={handleEditMessage}
            onForkFromMessage={handleForkFromMessage}
            onForkAtResponse={handleForkAtResponse}
            onSwitchBranch={handleSwitchBranch}
          />
        </div>

        <div className="shrink-0 px-8 sm:px-12 pt-1.5 pb-4 bg-[var(--bg-canvas)]">
          <div className="w-full max-w-[768px] mx-auto">
            {sessionState.pendingUiRequest && activeSessionId && (
              <ExtensionBlockingPanel
                request={sessionState.pendingUiRequest}
                onRespond={(response) =>
                  runAction(async () => {
                    await api.answerExtensionUi(activeSessionId, response);
                  })
                }
                onCustomInput={(id, inputs) =>
                  runAction(async () => {
                    await api.sendCustomUiInput(activeSessionId, id, inputs);
                  })
                }
                onCustomResize={handleCustomResize}
              />
            )}

            <TodoListBar todos={sessionState.todos} />
            <ExtensionWidgetsBar widgets={sessionState.extensionWidgets} placement="aboveEditor" />
            <PetTrack enabled={petEnabled} isRunning={isRunning} sendNonce={petSendNonce} />

            <Composer
              sessionId={activeSessionId}
              draft={currentDraft}
              onDraftChange={setCurrentDraft}
              models={workspace.models}
              favoriteModels={workspace.settings?.favoriteModels ?? EMPTY_FAVORITE_MODELS}
              currentModel={effectiveModel}
              onToggleFavoriteModel={handleToggleFavoriteModel}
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
              onToggleNoWebAccess={handleToggleNoWebAccess}
              commandGateAvailable={Boolean(workspace.capabilities?.commandGate.available)}
              noCommandGate={activeSessionId ? sessionState.noCommandGate : draftNoCommandGate}
              onToggleNoCommandGate={handleToggleNoCommandGate}
              defaultRunningBehavior={workspace.settings?.defaultRunningBehavior ?? "queue"}
              onChangeRunningBehavior={handleChangeRunningBehavior}
              externalTextareaRef={composerTextareaRef}
              onSend={handleSend}
              onStop={handleStop}
              onRemoveQueued={handleRemoveQueued}
              onSelectModel={handleSelectModel}
              onSelectThinking={handleSelectThinking}
              onCompact={handleCompact}
            />

            <ExtensionWidgetsBar widgets={sessionState.extensionWidgets} placement="belowEditor" />
          </div>
        </div>
      </main>

      <SettingsModal
        open={settingsOpen}
        settings={workspace.settings}
        onUpdateSettings={workspace.updateSettings}
        onTrustChanged={() => void sessionState.reloadTranscript()}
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

      <SearchConversationsModal
        open={searchOpen}
        sessions={workspace.sessions}
        activeSessionId={activeSessionId}
        onSelectSession={(id) => {
          setSearchOpen(false);
          setSidebarOpen(true);
          handleSelectSession(id);
          setSidebarRevealRequest((prev) => ({
            sessionId: id,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
          if (!workspace.sessions.some((s) => s.id === id)) {
            void workspace.refreshSessions();
          }
        }}
        onClose={() => setSearchOpen(false)}
      />

      <NoticeStack notices={sessionState.notices} onDismiss={sessionState.dismissNotice} />
    </div>
  );
}
