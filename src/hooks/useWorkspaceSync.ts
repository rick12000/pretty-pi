import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ActiveToolExecution,
  AppSettings,
  ContextUsageInfo,
  DisplayContentBlock,
  DisplayMessage,
  ExtensionNotice,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  GlobalStreamEvent,
  HarnessCapabilities,
  ImageAttachmentInput,
  LocalModelInfo,
  ProjectTrustInfo,
  QueuedPromptItem,
  SessionDetailResponse,
  SessionRuntimeStatus,
  SessionStreamEvent,
  SessionSummary,
  ThinkingLevel,
  TodoSnapshot,
} from "@shared/contracts";
import { applyAssistantDelta } from "@shared/streaming-reducer";
import { api } from "../api";

const IDLE_STATUS: SessionRuntimeStatus = {
  state: "idle",
  startedAt: null,
  queuedSteeringCount: 0,
  queuedFollowUpCount: 0,
};

export interface WorkspaceState {
  sessions: SessionSummary[];
  models: LocalModelInfo[];
  defaultModel: { provider: string; id: string; thinkingLevel: ThinkingLevel } | null;
  settings: AppSettings | null;
  recentWorkspaces: string[];
  capabilities: HarnessCapabilities | null;
  loading: boolean;
  refreshSessions: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  upsertSession: (summary: SessionSummary) => void;
}

export function useWorkspaceSync(): WorkspaceState {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [models, setModels] = useState<LocalModelInfo[]>([]);
  const [defaultModel, setDefaultModel] = useState<{
    provider: string;
    id: string;
    thinkingLevel: ThinkingLevel;
  } | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<HarnessCapabilities | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSessions = useCallback(async () => {
    try {
      const { sessions: list } = await api.listSessions();
      setSessions(list);
    } catch {
      // keep existing
    }
  }, []);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const res = await api.updateSettings(patch);
    setSettings(res.settings);
  }, []);

  const upsertSession = useCallback((summary: SessionSummary) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== summary.id);
      return [summary, ...filtered].sort((a, b) => b.modified.localeCompare(a.modified));
    });
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([api.listSessions(), api.getModels(), api.getSettings()])
      .then(([sRes, mRes, cfgRes]) => {
        if (!active) return;
        if (sRes.status === "fulfilled") setSessions(sRes.value.sessions);
        if (mRes.status === "fulfilled") {
          setModels(mRes.value.models);
          setDefaultModel(mRes.value.defaultModel);
        }
        if (cfgRes.status === "fulfilled") {
          setSettings(cfgRes.value.settings);
          setRecentWorkspaces(cfgRes.value.recentWorkspaces);
          setCapabilities(cfgRes.value.capabilities);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Global SSE for live cross-tab / cross-browser sidebar sync
  useEffect(() => {
    const es = new EventSource("/api/events");
    let sawInit = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshSessions();
      }, 120);
    };

    es.onmessage = (ev) => {
      try {
        const event = JSON.parse(ev.data) as GlobalStreamEvent;
        if (event.type === "init") {
          if (sawInit) scheduleRefresh();
          sawInit = true;
          setSessions((prev) =>
            prev.map((s) => {
              const nextRuntime = event.runtimes[s.id] ?? IDLE_STATUS;
              if (
                s.runtime.state === nextRuntime.state &&
                s.runtime.queuedSteeringCount === nextRuntime.queuedSteeringCount &&
                s.runtime.queuedFollowUpCount === nextRuntime.queuedFollowUpCount
              ) {
                return s;
              }
              return { ...s, runtime: nextRuntime };
            }),
          );
        } else if (event.type === "runtime_status") {
          setSessions((prev) => {
            let changed = false;
            const next = prev.map((s) => {
              if (s.id !== event.sessionId) return s;
              if (
                s.runtime.state === event.runtime.state &&
                s.runtime.queuedSteeringCount === event.runtime.queuedSteeringCount &&
                s.runtime.queuedFollowUpCount === event.runtime.queuedFollowUpCount &&
                s.runtime.lastError === event.runtime.lastError
              ) {
                return s;
              }
              changed = true;
              return { ...s, runtime: event.runtime };
            });
            return changed ? next : prev;
          });
        } else if (event.type === "sessions_changed") {
          scheduleRefresh();
        }
      } catch {
        // ignore malformed
      }
    };
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      es.close();
    };
  }, [refreshSessions]);

  return {
    sessions,
    models,
    defaultModel,
    settings,
    recentWorkspaces,
    capabilities,
    loading,
    refreshSessions,
    updateSettings,
    upsertSession,
  };
}

export interface ActiveSessionState {
  detail: SessionDetailResponse | null;
  ephemeral: boolean;
  noWebAccess: boolean;
  noCommandGate: boolean;
  messages: DisplayMessage[];
  leafId: string | null;
  runtime: SessionRuntimeStatus;
  streamingMessage: DisplayMessage | null;
  activeTools: ActiveToolExecution[];
  queuedPrompts: QueuedPromptItem[];
  pendingUiRequest: ExtensionUiRequest | null;
  extensionWidgets: ExtensionWidgetItem[];
  extensionHeader: string[] | null;
  todos: TodoSnapshot | null;
  notices: ExtensionNotice[];
  model: { provider: string; id: string } | null;
  thinkingLevel: ThinkingLevel;
  contextUsage: ContextUsageInfo | null;
  projectTrust: ProjectTrustInfo | null;
  loading: boolean;
  error: string | null;
  reloadTranscript: (leafId?: string | null) => Promise<void>;
  clearError: () => void;
  applyModelState: (next: {
    model?: { provider: string; id: string } | null;
    thinkingLevel?: ThinkingLevel;
  }) => void;
  dismissNotice: (id: string) => void;
  addOptimisticUserMessage: (text: string, images?: ImageAttachmentInput[]) => string;
  removeOptimisticUserMessage: (optimisticId: string) => void;
}

const sessionDetailCache = new Map<string, SessionDetailResponse>();
const MAX_DETAIL_CACHE = 15;

function cacheSessionDetail(id: string, detail: SessionDetailResponse): void {
  // Security invariant: never store ephemeral / anonymous conversations in the client LRU cache
  if (detail.ephemeral || detail.session.ephemeral) {
    sessionDetailCache.delete(id);
    return;
  }
  sessionDetailCache.delete(id);
  sessionDetailCache.set(id, detail);
  if (sessionDetailCache.size > MAX_DETAIL_CACHE) {
    const oldest = sessionDetailCache.keys().next().value;
    if (oldest) sessionDetailCache.delete(oldest);
  }
}

function patchCachedDetail(
  id: string,
  updater: (prev: SessionDetailResponse) => SessionDetailResponse,
): void {
  const existing = sessionDetailCache.get(id);
  if (!existing || existing.ephemeral || existing.session.ephemeral) return;
  cacheSessionDetail(id, updater(existing));
}

export function seedSessionDetail(id: string, detail: SessionDetailResponse): void {
  cacheSessionDetail(id, detail);
}

export function evictSessionDetail(id: string): void {
  sessionDetailCache.delete(id);
}

export function useSessionSync(
  sessionId: string | null,
  onSessionReplaced?: (newSessionId: string) => void,
): ActiveSessionState {
  const [detail, setDetail] = useState<SessionDetailResponse | null>(null);
  const [ephemeral, setEphemeral] = useState(false);
  const [noWebAccess, setNoWebAccess] = useState(false);
  const [noCommandGate, setNoCommandGate] = useState(false);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [leafId, setLeafId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<SessionRuntimeStatus>(IDLE_STATUS);
  const [streamingMessage, setStreamingMessage] = useState<DisplayMessage | null>(null);
  const [activeTools, setActiveTools] = useState<ActiveToolExecution[]>([]);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPromptItem[]>([]);
  const [pendingUiRequest, setPendingUiRequest] = useState<ExtensionUiRequest | null>(null);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [extensionHeader, setExtensionHeader] = useState<string[] | null>(null);
  const [todos, setTodos] = useState<TodoSnapshot | null>(null);
  const [notices, setNotices] = useState<ExtensionNotice[]>([]);
  const [model, setModel] = useState<{ provider: string; id: string } | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>("low");
  const [contextUsage, setContextUsage] = useState<ContextUsageInfo | null>(null);
  const [projectTrust, setProjectTrust] = useState<ProjectTrustInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onReplacedRef = useRef(onSessionReplaced);
  onReplacedRef.current = onSessionReplaced;
  const activeSessionIdRef = useRef<string | null>(sessionId);
  activeSessionIdRef.current = sessionId;

  const applyDetail = useCallback((res: SessionDetailResponse) => {
    setDetail(res);
    setEphemeral(Boolean(res.ephemeral || res.session.ephemeral));
    setNoWebAccess(Boolean(res.noWebAccess || res.runtimeSnapshot.noWebAccess));
    setNoCommandGate(Boolean(res.noCommandGate || res.runtimeSnapshot.noCommandGate));
    setMessages(res.messages);
    setLeafId(res.leafId);
    setModel(res.model);
    setThinkingLevel(res.thinkingLevel);
    setContextUsage(res.contextUsage);
    setProjectTrust(res.projectTrust);
    const snap = res.runtimeSnapshot;
    setRuntime(snap.runtime);
    setStreamingMessage(snap.streamingMessage);
    setActiveTools(snap.activeTools);
    setQueuedPrompts(snap.queuedPrompts);
    setPendingUiRequest(snap.pendingUiRequest);
    setExtensionWidgets(snap.extensionWidgets);
    setExtensionHeader(snap.extensionHeader);
    setTodos(res.todos ?? snap.todos ?? null);
    setNotices(snap.notices);
  }, []);

  const reloadTranscript = useCallback(
    async (requestedLeaf?: string | null) => {
      if (!sessionId) return;
      const requestSessionId = sessionId;
      try {
        const res = await api.getSession(requestSessionId, requestedLeaf);
        if (activeSessionIdRef.current !== requestSessionId) return;
        cacheSessionDetail(requestSessionId, res);
        setDetail(res);
        setEphemeral(Boolean(res.ephemeral || res.session.ephemeral));
        setNoWebAccess(Boolean(res.noWebAccess || res.runtimeSnapshot.noWebAccess));
        setNoCommandGate(Boolean(res.noCommandGate || res.runtimeSnapshot.noCommandGate));
        setMessages(res.messages);
        setLeafId(res.leafId);
        setProjectTrust(res.projectTrust);
        if (res.model) setModel(res.model);
        setThinkingLevel(res.thinkingLevel);
        if (res.contextUsage) setContextUsage(res.contextUsage);
        if (res.todos !== undefined) setTodos(res.todos);
      } catch (err) {
        if (activeSessionIdRef.current !== requestSessionId) return;
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sessionId],
  );

  const clearError = useCallback(() => setError(null), []);

  const applyModelState = useCallback(
    (next: { model?: { provider: string; id: string } | null; thinkingLevel?: ThinkingLevel }) => {
      if (next.model !== undefined) setModel(next.model);
      if (next.thinkingLevel !== undefined) setThinkingLevel(next.thinkingLevel);
      if (sessionId) {
        patchCachedDetail(sessionId, (prev) => ({
          ...prev,
          model: next.model !== undefined ? next.model : prev.model,
          thinkingLevel: next.thinkingLevel ?? prev.thinkingLevel,
          runtimeSnapshot: {
            ...prev.runtimeSnapshot,
            model: next.model !== undefined ? next.model : prev.runtimeSnapshot.model,
            thinkingLevel: next.thinkingLevel ?? prev.runtimeSnapshot.thinkingLevel,
          },
        }));
      }
    },
    [sessionId],
  );

  const dismissNotice = useCallback((id: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const addOptimisticUserMessage = useCallback(
    (text: string, images?: ImageAttachmentInput[]): string => {
      const id = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const content: DisplayContentBlock[] = [];
      if (text) content.push({ type: "text", text });
      for (const img of images ?? []) {
        content.push({ type: "image", data: img.data, mimeType: img.mimeType });
      }
      const msg: DisplayMessage = {
        id,
        role: "user",
        timestamp: Date.now(),
        content,
      };
      setMessages((prev) => [...prev, msg]);
      setRuntime((prev) =>
        prev.state === "idle" || prev.state === "error"
          ? { ...prev, state: "running", startedAt: Date.now(), lastError: undefined }
          : prev,
      );
      return id;
    },
    [],
  );

  const removeOptimisticUserMessage = useCallback((optimisticId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
  }, []);

  useEffect(() => {
    if (!sessionId) {
      setDetail(null);
      setEphemeral(false);
      setNoWebAccess(false);
      setNoCommandGate(false);
      setMessages([]);
      setLeafId(null);
      setModel(null);
      setThinkingLevel("low");
      setRuntime(IDLE_STATUS);
      setStreamingMessage(null);
      setActiveTools([]);
      setQueuedPrompts([]);
      setPendingUiRequest(null);
      setExtensionWidgets([]);
      setExtensionHeader(null);
      setTodos(null);
      setNotices([]);
      setContextUsage(null);
      setProjectTrust(null);
      setError(null);
      return;
    }

    let cancelled = false;
    let sseSnapshotReceived = false;
    const cached = sessionDetailCache.get(sessionId);
    const hasSeededOptimistic = Boolean(
      cached?.messages.some((m) => m.id.startsWith("optimistic-")),
    );
    if (cached) {
      applyDetail(cached);
      setLoading(false);
    } else {
      setMessages([]);
      setStreamingMessage(null);
      setActiveTools([]);
      setQueuedPrompts([]);
      setPendingUiRequest(null);
      setExtensionWidgets([]);
      setExtensionHeader(null);
      setTodos(null);
      setLoading(true);
    }
    setError(null);

    void api
      .getSession(sessionId)
      .then((res) => {
        if (cancelled) return;
        // Preserve a freshly-seeded optimistic user message if GET raced ahead of POST /messages
        if (hasSeededOptimistic && res.messages.length === 0) {
          setDetail(res);
          setProjectTrust(res.projectTrust);
          return;
        }
        cacheSessionDetail(sessionId, res);
        // Never overwrite newer live SSE state with an earlier HTTP response
        if (sseSnapshotReceived) {
          setDetail(res);
          setProjectTrust(res.projectTrust);
        } else {
          applyDetail(res);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const es = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/events`);
    es.onmessage = (ev) => {
      if (cancelled) return;
      try {
        const event = JSON.parse(ev.data) as SessionStreamEvent;
        switch (event.type) {
          case "snapshot": {
            sseSnapshotReceived = true;
            const s = event.snapshot;
            if (Array.isArray(s.messages)) {
              setMessages((prev) => {
                // Keep optimistic user bubble if initial empty snapshot arrived before message_start
                if (s.messages!.length === 0 && prev.some((m) => m.id.startsWith("optimistic-"))) {
                  return prev;
                }
                return s.messages!;
              });
            }
            if (s.leafId !== undefined) setLeafId(s.leafId);
            if (s.ephemeral) setEphemeral(true);
            if (s.noWebAccess !== undefined) setNoWebAccess(Boolean(s.noWebAccess));
            if (s.noCommandGate !== undefined) setNoCommandGate(Boolean(s.noCommandGate));
            setRuntime((prev) => {
              if (
                s.runtime.state === "idle" &&
                prev.state === "running" &&
                hasSeededOptimistic &&
                (!s.messages || s.messages.length === 0)
              ) {
                return prev;
              }
              return s.runtime;
            });
            setStreamingMessage(s.streamingMessage);
            setActiveTools(s.activeTools);
            setQueuedPrompts(s.queuedPrompts);
            setPendingUiRequest(s.pendingUiRequest);
            setExtensionWidgets(s.extensionWidgets);
            setExtensionHeader(s.extensionHeader);
            if (s.todos !== undefined) setTodos(s.todos);
            setNotices(s.notices);
            if (s.model) setModel(s.model);
            setThinkingLevel(s.thinkingLevel);
            setContextUsage(s.contextUsage);
            // Keep LRU detail cache up-to-date for persisted sessions only
            if (!s.ephemeral && Array.isArray(s.messages) && s.messages.length > 0) {
              patchCachedDetail(sessionId, (prev) => ({
                ...prev,
                messages: s.messages!,
                leafId: s.leafId ?? prev.leafId,
                model: s.model ?? prev.model,
                thinkingLevel: s.thinkingLevel,
                contextUsage: s.contextUsage,
                ...(s.todos !== undefined ? { todos: s.todos } : {}),
                ...(s.noWebAccess !== undefined ? { noWebAccess: s.noWebAccess } : {}),
                ...(s.noCommandGate !== undefined ? { noCommandGate: s.noCommandGate } : {}),
                runtimeSnapshot: s,
              }));
            }
            break;
          }
          case "runtime_status":
            setRuntime(event.runtime);
            break;
          case "message_start":
            if (event.message.role === "assistant") {
              setStreamingMessage(event.message);
            } else if (event.message.role === "user") {
              setMessages((prev) => {
                if (prev.some((m) => m.id === event.message.id)) return prev;
                // Replace the first optimistic user bubble when Pi delivers the real message
                const optIdx = prev.findIndex((m) => m.id.startsWith("optimistic-"));
                if (optIdx >= 0) {
                  const next = [...prev];
                  next[optIdx] = event.message;
                  return next;
                }
                return [...prev, event.message];
              });
            }
            break;
          case "message_delta":
            setStreamingMessage((prev) => {
              const base: DisplayMessage =
                prev && prev.id === event.messageId
                  ? prev
                  : {
                      id: event.messageId,
                      role: "assistant",
                      timestamp: Date.now(),
                      content: [],
                    };
              return applyAssistantDelta(base, event.delta);
            });
            break;
          case "message_end":
            if (event.message.role === "assistant") {
              setStreamingMessage(null);
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === event.message.id);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = event.message;
                  return next;
                }
                return [...prev, event.message];
              });
            } else if (event.message.role === "toolResult") {
              setMessages((prev) => {
                const idx = prev.findIndex(
                  (m) => m.role === "toolResult" && m.toolCallId === event.message.toolCallId,
                );
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = event.message;
                  return next;
                }
                return [...prev, event.message];
              });
            }
            break;
          case "transcript_reload":
            void reloadTranscript(event.leafId);
            break;
          case "tool_execution_start":
            setActiveTools((prev) => [
              ...prev.filter((t) => t.toolCallId !== event.tool.toolCallId),
              event.tool,
            ]);
            break;
          case "tool_execution_update":
            setActiveTools((prev) =>
              prev.map((t) =>
                t.toolCallId === event.toolCallId
                  ? { ...t, partialOutput: event.partialOutput }
                  : t,
              ),
            );
            break;
          case "tool_execution_end":
            setActiveTools((prev) => prev.filter((t) => t.toolCallId !== event.toolCallId));
            break;
          case "queue_updated":
            setQueuedPrompts(event.queuedPrompts);
            break;
          case "extension_ui_request":
            setPendingUiRequest(event.request);
            break;
          case "extension_ui_closed":
            setPendingUiRequest((prev) => (prev?.id === event.id ? null : prev));
            break;
          case "extension_notice":
            setNotices((prev) => [...prev.slice(-24), event.notice]);
            break;
          case "extension_displays":
            setExtensionWidgets(event.widgets);
            setExtensionHeader(event.header);
            break;
          case "todos_updated":
            setTodos(event.todos);
            patchCachedDetail(sessionId, (prev) => ({
              ...prev,
              todos: event.todos,
              runtimeSnapshot: {
                ...prev.runtimeSnapshot,
                todos: event.todos,
              },
            }));
            break;
          case "state_changed":
            if (event.model) setModel(event.model);
            setThinkingLevel(event.thinkingLevel);
            setContextUsage(event.contextUsage);
            patchCachedDetail(sessionId, (prev) => ({
              ...prev,
              model: event.model ?? prev.model,
              thinkingLevel: event.thinkingLevel,
              contextUsage: event.contextUsage,
            }));
            break;
          case "session_replaced":
            onReplacedRef.current?.(event.newSessionId);
            break;
        }
      } catch {
        // ignore malformed SSE event
      }
    };

    return () => {
      cancelled = true;
      es.close();
    };
  }, [sessionId, applyDetail, reloadTranscript]);

  return {
    detail,
    ephemeral,
    noWebAccess,
    noCommandGate,
    messages,
    leafId,
    runtime,
    streamingMessage,
    activeTools,
    queuedPrompts,
    pendingUiRequest,
    extensionWidgets,
    extensionHeader,
    todos,
    notices,
    model,
    thinkingLevel,
    contextUsage,
    projectTrust,
    loading,
    error,
    reloadTranscript,
    clearError,
    applyModelState,
    dismissNotice,
    addOptimisticUserMessage,
    removeOptimisticUserMessage,
  };
}
