import type {
  AppSettings,
  ArgumentCompletionItem,
  CreateSessionPayload,
  DirectoryEntryItem,
  ExtensionUiResponse,
  FileSuggestionItem,
  HarnessCapabilities,
  IntegrationsOverview,
  LocalModelInfo,
  ProjectTrustInfo,
  QueuedPromptItem,
  SendMessagePayload,
  SessionDetailResponse,
  SessionSearchResult,
  SessionSummary,
  SlashCommandItem,
  ThinkingLevel,
} from "@shared/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data.code);
  }
  return data as T;
}

export const api = {
  getModels: () =>
    fetchJson<{
      models: LocalModelInfo[];
      defaultModel: { provider: string; id: string; thinkingLevel: ThinkingLevel } | null;
    }>("/api/models"),

  getSettings: () =>
    fetchJson<{
      settings: AppSettings;
      recentWorkspaces: string[];
      capabilities: HarnessCapabilities;
    }>("/api/settings"),

  subscribeEventStream: (clientId: string, sessionId: string | null) =>
    fetchJson<{ ok: boolean }>("/api/events/subscribe", {
      method: "POST",
      body: JSON.stringify({ clientId, sessionId }),
    }),

  updateSettings: (patch: Partial<AppSettings>) =>
    fetchJson<{ settings: AppSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  getIntegrations: () => fetchJson<IntegrationsOverview>("/api/integrations"),

  setProjectTrust: (cwd: string, trusted: boolean) =>
    fetchJson<{ projectTrust: ProjectTrustInfo }>("/api/trust", {
      method: "POST",
      body: JSON.stringify({ cwd, trusted }),
    }),

  listDirectories: (targetPath?: string) =>
    fetchJson<{
      currentPath: string;
      parentPath: string | null;
      entries: DirectoryEntryItem[];
    }>(`/api/directories${targetPath ? `?path=${encodeURIComponent(targetPath)}` : ""}`),

  listSessions: () => fetchJson<{ sessions: SessionSummary[] }>("/api/sessions"),

  searchSessions: (q: string) =>
    fetchJson<{ results: SessionSearchResult[] }>(
      `/api/sessions/search?q=${encodeURIComponent(q)}`,
    ),

  createSession: (payload: CreateSessionPayload) =>
    fetchJson<{ session: SessionSummary; detail: SessionDetailResponse }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getSession: (sessionId: string, leafId?: string | null) =>
    fetchJson<SessionDetailResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}${leafId ? `?leafId=${encodeURIComponent(leafId)}` : ""}`,
    ),

  patchSession: (sessionId: string, patch: { name?: string; archived?: boolean }) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSession: (sessionId: string) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    }),

  sendMessage: (sessionId: string, payload: SendMessagePayload) =>
    fetchJson<{
      accepted: boolean;
      duplicate?: boolean;
      disposition: "started" | "queued" | "steered" | "command";
      queuedItem?: QueuedPromptItem;
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  removeQueuedPrompt: (sessionId: string, queueId: string) =>
    fetchJson<{ queuedPrompts: QueuedPromptItem[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
      { method: "DELETE" },
    ),

  stopSession: (sessionId: string) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
      method: "POST",
    }),

  setModel: (sessionId: string, provider: string, id: string) =>
    fetchJson<{ model: { provider: string; id: string } | null; thinkingLevel: ThinkingLevel }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/model`,
      {
        method: "POST",
        body: JSON.stringify({ provider, id }),
      },
    ),

  setThinkingLevel: (sessionId: string, thinkingLevel: ThinkingLevel) =>
    fetchJson<{ thinkingLevel: ThinkingLevel }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/thinking`,
      {
        method: "POST",
        body: JSON.stringify({ thinkingLevel }),
      },
    ),

  compactSession: (sessionId: string, customInstructions?: string) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/compact`, {
      method: "POST",
      body: JSON.stringify({ customInstructions }),
    }),

  navigateTree: (sessionId: string, targetId: string) =>
    fetchJson<{ cancelled: boolean; editorText?: string; detail: SessionDetailResponse }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/navigate`,
      {
        method: "POST",
        body: JSON.stringify({ targetId }),
      },
    ),

  forkSession: (
    sessionId: string,
    options: { beforeEntryId?: string; atEntryId?: string; newName?: string },
  ) =>
    fetchJson<{
      sessionId: string;
      restoredPromptText?: string;
      detail: SessionDetailResponse;
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: "POST",
      body: JSON.stringify(options),
    }),

  getCommands: (sessionId: string) =>
    fetchJson<{ commands: SlashCommandItem[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/commands`,
    ),

  getCompletions: (sessionId: string, command: string, prefix: string) =>
    fetchJson<{ items: ArgumentCompletionItem[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/completions?command=${encodeURIComponent(command)}&prefix=${encodeURIComponent(prefix)}`,
    ),

  searchFiles: (sessionId: string, q: string) =>
    fetchJson<{ files: FileSuggestionItem[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/files?q=${encodeURIComponent(q)}`,
    ),

  answerExtensionUi: (sessionId: string, response: ExtensionUiResponse) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/ui/response`, {
      method: "POST",
      body: JSON.stringify(response),
    }),

  sendCustomUiInput: (sessionId: string, id: string, inputs: string[]) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/ui/input`, {
      method: "POST",
      body: JSON.stringify({ id, inputs }),
    }),

  resizeExtensionUi: (
    sessionId: string,
    payload: { id: string; columns: number; rows?: number },
  ) =>
    fetchJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/ui/resize`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
