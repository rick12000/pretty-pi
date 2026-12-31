import { useCallback, useEffect, useState } from "react";
import type {
  AppSettings,
  GlobalStreamEvent,
  HarnessCapabilities,
  LocalModelInfo,
  SessionRuntimeStatus,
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

