import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppSettings,
  GlobalStreamEvent,
  HarnessCapabilities,
  LocalModelInfo,
  SessionRuntimeStatus,
  SessionStreamEvent,
  SessionSummary,
  ThinkingLevel,
} from "@shared/contracts";
import { api } from "../api";

const IDLE_STATUS: SessionRuntimeStatus = {
  state: "idle",
  startedAt: null,
  queuedSteeringCount: 0,
  queuedFollowUpCount: 0,
};

function createClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export type SessionStreamSubscription = {
  register: (
    sessionId: string | null,
    onEvent: (event: SessionStreamEvent) => void,
    onError: (message: string) => void,
  ) => () => void;
};

export interface WorkspaceState {
  sessions: SessionSummary[];
  models: LocalModelInfo[];
  defaultModel: { provider: string; id: string; thinkingLevel: ThinkingLevel } | null;
  settings: AppSettings | null;
  recentWorkspaces: string[];
  capabilities: HarnessCapabilities | null;
  loading: boolean;
  tabLimitMessage: string | null;
  sessionStream: SessionStreamSubscription;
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
  const [tabLimitMessage, setTabLimitMessage] = useState<string | null>(null);

  const clientIdRef = useRef<string>(createClientId());
  const streamConnectedRef = useRef(false);
  const activeSessionSubRef = useRef<{
    sessionId: string | null;
    onEvent: (event: SessionStreamEvent) => void;
    onError: (message: string) => void;
  } | null>(null);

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

  const sessionStream = useRef<SessionStreamSubscription>({
    register: (sessionId, onEvent, onError) => {
      const sub = { sessionId, onEvent, onError };
      activeSessionSubRef.current = sub;
      if (streamConnectedRef.current) {
        void api.subscribeEventStream(clientIdRef.current, sessionId).catch(() => {});
      }
      return () => {
        if (activeSessionSubRef.current === sub) {
          activeSessionSubRef.current = null;
          if (streamConnectedRef.current) {
            void api.subscribeEventStream(clientIdRef.current, null).catch(() => {});
          }
        }
      };
    },
  }).current;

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

  // Single multiplexed SSE stream per tab (global sidebar updates + active session stream).
  // Uses fetch() + ReadableStream instead of EventSource so HTTP 429 (`too_many_tabs`)
  // exposes its exact message and stops retrying cleanly.
  useEffect(() => {
    let disposed = false;
    let sawInit = false;
    let currentAbort: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 500;

    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshSessions();
      }, 120);
    };

    const handleEvent = (event: GlobalStreamEvent) => {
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
      } else if (event.type === "session_event") {
        const sub = activeSessionSubRef.current;
        if (sub && sub.sessionId === event.sessionId) {
          sub.onEvent(event.event);
        }
      } else if (event.type === "session_stream_error") {
        const sub = activeSessionSubRef.current;
        if (sub && sub.sessionId === event.sessionId) {
          sub.onError(event.error);
        }
      }
    };

    const connect = async () => {
      if (disposed) return;
      const ac = new AbortController();
      currentAbort = ac;
      const params = new URLSearchParams({ clientId: clientIdRef.current });
      const activeSid = activeSessionSubRef.current?.sessionId;
      if (activeSid) params.set("sessionId", activeSid);

      try {
        const res = await fetch(`/api/events?${params.toString()}`, {
          headers: { Accept: "text/event-stream" },
          signal: ac.signal,
          cache: "no-store",
        });

        if (res.status === 429) {
          const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
          if (!disposed) {
            setTabLimitMessage(
              body.error ||
                "Pretty Pi has reached its concurrent tab limit. Please close an existing tab before opening a new one.",
            );
          }
          return;
        }

        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        if (!disposed) {
          setTabLimitMessage(null);
          streamConnectedRef.current = true;
          retryDelayMs = 500;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!disposed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              try {
                handleEvent(JSON.parse(line.slice(6)) as GlobalStreamEvent);
              } catch {
                // ignore malformed SSE event
              }
            }
          }
        }
      } catch {
        // transient disconnect or abort; retry below unless disposed
      } finally {
        streamConnectedRef.current = false;
        if (currentAbort === ac) currentAbort = null;
      }

      if (!disposed) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          void connect();
        }, retryDelayMs);
        retryDelayMs = Math.min(5_000, retryDelayMs * 2);
      }
    };

    const onPageHide = () => {
      currentAbort?.abort();
    };
    window.addEventListener("pagehide", onPageHide);
    void connect();

    return () => {
      disposed = true;
      window.removeEventListener("pagehide", onPageHide);
      if (retryTimer) clearTimeout(retryTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
      currentAbort?.abort();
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
    tabLimitMessage,
    sessionStream,
    refreshSessions,
    updateSettings,
    upsertSession,
  };
}

