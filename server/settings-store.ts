import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AppSettings, RunningSendBehavior, ThemePreference } from "../shared/contracts.js";
import { assertSafeDirectoryPath } from "./security.js";

interface PersistedUiState {
  settings: AppSettings;
  archivedSessionIds: string[];
  recentWorkspaces: string[];
  roundDurations: Record<string, number>;
}

const MAX_ROUND_DURATIONS = 5_000;

const DEFAULT_SETTINGS: AppSettings = {
  defaultRunningBehavior: "queue",
  theme: "dark",
  defaultCwd: os.homedir(),
  idleTimeoutMinutes: 15,
  maxConcurrentRuns: 0,
  favoriteModels: [],
};

function stateFilePath(agentDir = getAgentDir()): string {
  return path.join(agentDir, "pretty-pi-ui.json");
}

function sanitizeBehavior(v: unknown): RunningSendBehavior {
  return v === "steer" ? "steer" : "queue";
}

function sanitizeTheme(v: unknown): ThemePreference {
  return v === "light" || v === "system" ? v : "dark";
}

function sanitizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const idle = typeof obj.idleTimeoutMinutes === "number" && Number.isFinite(obj.idleTimeoutMinutes)
    ? Math.max(0, Math.min(240, Math.round(obj.idleTimeoutMinutes)))
    : DEFAULT_SETTINGS.idleTimeoutMinutes;
  const maxRuns = typeof obj.maxConcurrentRuns === "number" && Number.isFinite(obj.maxConcurrentRuns)
    ? Math.max(0, Math.min(16, Math.round(obj.maxConcurrentRuns)))
    : DEFAULT_SETTINGS.maxConcurrentRuns;
  const defaultCwd =
    typeof obj.defaultCwd === "string" && obj.defaultCwd.trim()
      ? obj.defaultCwd.trim()
      : os.homedir();
  const favoriteModels = Array.isArray(obj.favoriteModels)
    ? [...new Set(obj.favoriteModels.filter((m): m is string => typeof m === "string" && m.trim().length > 0))].slice(0, 64)
    : [];
  return {
    defaultRunningBehavior: sanitizeBehavior(obj.defaultRunningBehavior),
    theme: sanitizeTheme(obj.theme),
    defaultCwd,
    idleTimeoutMinutes: idle,
    maxConcurrentRuns: maxRuns,
    favoriteModels,
  };
}

const uiStateCache = new Map<string, { mtimeMs: number; size: number; state: PersistedUiState }>();

function readUiState(agentDir = getAgentDir()): PersistedUiState {
  const file = stateFilePath(agentDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    uiStateCache.delete(file);
    return {
      settings: { ...DEFAULT_SETTINGS, defaultCwd: os.homedir() },
      archivedSessionIds: [],
      recentWorkspaces: [],
      roundDurations: {},
    };
  }
  const cached = uiStateCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.state;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<PersistedUiState>;
    const rawDurations = parsed.roundDurations;
    const roundDurations: Record<string, number> = {};
    if (rawDurations && typeof rawDurations === "object" && !Array.isArray(rawDurations)) {
      for (const [k, v] of Object.entries(rawDurations)) {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
          roundDurations[k] = Math.round(v);
        }
      }
    }
    const state: PersistedUiState = {
      settings: sanitizeSettings(parsed.settings),
      archivedSessionIds: Array.isArray(parsed.archivedSessionIds)
        ? parsed.archivedSessionIds.filter((id): id is string => typeof id === "string")
        : [],
      recentWorkspaces: Array.isArray(parsed.recentWorkspaces)
        ? parsed.recentWorkspaces.filter((p): p is string => typeof p === "string")
        : [],
      roundDurations,
    };
    uiStateCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, state });
    return state;
  } catch {
    return {
      settings: { ...DEFAULT_SETTINGS, defaultCwd: os.homedir() },
      archivedSessionIds: [],
      recentWorkspaces: [],
      roundDurations: {},
    };
  }
}

function writeUiState(state: PersistedUiState, agentDir = getAgentDir()): void {
  const file = stateFilePath(agentDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
  let renamed = false;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.renameSync(tmp, file);
      renamed = true;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!renamed) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw lastErr;
  }
  try {
    const stat = fs.statSync(file);
    uiStateCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, state });
  } catch {
    uiStateCache.delete(file);
  }
}

function cloneUiState(state: PersistedUiState): PersistedUiState {
  return {
    settings: {
      ...state.settings,
      favoriteModels: [...state.settings.favoriteModels],
    },
    archivedSessionIds: [...state.archivedSessionIds],
    recentWorkspaces: [...state.recentWorkspaces],
    roundDurations: { ...state.roundDurations },
  };
}

export function getAppSettings(agentDir = getAgentDir()): AppSettings {
  const s = readUiState(agentDir).settings;
  return { ...s, favoriteModels: [...s.favoriteModels] };
}

export function updateAppSettings(
  patch: Partial<AppSettings>,
  agentDir = getAgentDir(),
): AppSettings {
  const safePatch =
    patch.defaultCwd !== undefined && typeof patch.defaultCwd === "string" && patch.defaultCwd.trim()
      ? { ...patch, defaultCwd: assertSafeDirectoryPath(patch.defaultCwd.trim()) }
      : patch;
  const state = cloneUiState(readUiState(agentDir));
  state.settings = sanitizeSettings({ ...state.settings, ...safePatch });
  writeUiState(state, agentDir);
  return { ...state.settings, favoriteModels: [...state.settings.favoriteModels] };
}

export function getArchivedSessionIds(agentDir = getAgentDir()): Set<string> {
  return new Set(readUiState(agentDir).archivedSessionIds);
}

export function setSessionArchived(
  sessionId: string,
  archived: boolean,
  agentDir = getAgentDir(),
): boolean {
  const state = cloneUiState(readUiState(agentDir));
  const set = new Set(state.archivedSessionIds);
  if (archived) set.add(sessionId);
  else set.delete(sessionId);
  state.archivedSessionIds = [...set];
  writeUiState(state, agentDir);
  return archived;
}

export function removeArchivedSessionId(sessionId: string, agentDir = getAgentDir()): void {
  const current = readUiState(agentDir);
  if (!current.archivedSessionIds.includes(sessionId)) return;
  const state = cloneUiState(current);
  state.archivedSessionIds = state.archivedSessionIds.filter((id) => id !== sessionId);
  writeUiState(state, agentDir);
}

export function getRecentWorkspaces(agentDir = getAgentDir()): string[] {
  return [...readUiState(agentDir).recentWorkspaces];
}

export function recordRecentWorkspace(cwd: string, agentDir = getAgentDir()): void {
  if (!cwd) return;
  const state = cloneUiState(readUiState(agentDir));
  const next = [cwd, ...state.recentWorkspaces.filter((p) => p.toLowerCase() !== cwd.toLowerCase())].slice(0, 12);
  state.recentWorkspaces = next;
  writeUiState(state, agentDir);
}

export function getRoundDurations(agentDir = getAgentDir()): Record<string, number> {
  return readUiState(agentDir).roundDurations;
}

export function saveRoundDuration(
  entryId: string,
  durationMs: number,
  agentDir = getAgentDir(),
): void {
  if (!entryId || !Number.isFinite(durationMs) || durationMs < 0) return;
  const state = cloneUiState(readUiState(agentDir));
  state.roundDurations[entryId] = Math.round(durationMs);
  const keys = Object.keys(state.roundDurations);
  if (keys.length > MAX_ROUND_DURATIONS) {
    for (const oldKey of keys.slice(0, keys.length - MAX_ROUND_DURATIONS)) {
      delete state.roundDurations[oldKey];
    }
  }
  writeUiState(state, agentDir);
}
