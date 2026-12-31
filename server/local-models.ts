import fs from "node:fs";
import path from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import { getAgentDir, VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import type {
  IntegrationsOverview,
  LocalModelInfo,
  ThinkingLevel,
} from "../shared/contracts.js";
import { THINKING_LEVELS } from "../shared/contracts.js";
import { detectHarnessCapabilities, readPiSettingsSafe } from "./harness-capabilities.js";
import { RuntimeError } from "./errors.js";
import { isLoopbackUrl, listTrustedProjects } from "./security.js";

interface RawModelsFile {
  providers?: Record<
    string,
    {
      baseUrl?: string;
      api?: string;
      models?: Array<{
        id?: string;
        name?: string;
        reasoning?: boolean;
        input?: string[];
        contextWindow?: number;
        maxTokens?: number;
      }>;
    }
  >;
}

interface RawPiSettings {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
  modelThinkingLevels?: Record<string, string>;
  packages?: string[];
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function parseThinkingLevel(value: unknown): ThinkingLevel | undefined {
  if (typeof value !== "string") return undefined;
  return (THINKING_LEVELS as readonly string[]).includes(value) ? (value as ThinkingLevel) : undefined;
}

export function readPiSettings(agentDir = getAgentDir()): RawPiSettings {
  return readPiSettingsSafe(agentDir) as RawPiSettings;
}

/**
 * Lists models strictly from loopback providers declared in `~/.pi/agent/models.json`.
 * Cloud and non-loopback providers are excluded by design.
 */
export function listLocalModels(agentDir = getAgentDir()): LocalModelInfo[] {
  const modelsConfig = readJsonSafe<RawModelsFile>(path.join(agentDir, "models.json"));
  const piSettings = readPiSettings(agentDir);
  const thinkingOverrides = piSettings.modelThinkingLevels ?? {};
  const result: LocalModelInfo[] = [];

  const providers = modelsConfig?.providers;
  if (!providers || typeof providers !== "object") return result;

  for (const [providerName, config] of Object.entries(providers)) {
    if (!config || typeof config !== "object") continue;
    if (typeof config.baseUrl !== "string" || !isLoopbackUrl(config.baseUrl)) {
      continue;
    }
    const models = Array.isArray(config.models) ? config.models : [];
    for (const model of models) {
      if (!model || typeof model.id !== "string" || !model.id.trim()) continue;
      const key = `${providerName}/${model.id}`;
      const input = Array.isArray(model.input) ? model.input : ["text"];
      const reasoning = model.reasoning === true;
      let supportedThinkingLevels: ThinkingLevel[];
      try {
        const rawSupported = getSupportedThinkingLevels({
          ...model,
          id: model.id,
          provider: providerName,
          api: config.api || "openai-completions",
          baseUrl: config.baseUrl,
          reasoning,
        } as Parameters<typeof getSupportedThinkingLevels>[0]);
        supportedThinkingLevels = rawSupported.filter((l): l is ThinkingLevel =>
          (THINKING_LEVELS as readonly string[]).includes(l),
        );
      } catch {
        supportedThinkingLevels = reasoning ? [...THINKING_LEVELS] : ["off"];
      }
      if (supportedThinkingLevels.length === 0) supportedThinkingLevels = ["off"];
      result.push({
        provider: providerName,
        id: model.id,
        name: typeof model.name === "string" && model.name.trim() ? model.name : model.id,
        reasoning,
        vision: input.includes("image"),
        contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : 131072,
        maxTokens: typeof model.maxTokens === "number" ? model.maxTokens : 16384,
        baseUrl: config.baseUrl,
        defaultThinking: parseThinkingLevel(thinkingOverrides[key]),
        supportedThinkingLevels,
      });
    }
  }

  return result;
}

export function isAllowedLocalModel(
  provider: string,
  modelId: string,
  agentDir = getAgentDir(),
): boolean {
  return listLocalModels(agentDir).some((m) => m.provider === provider && m.id === modelId);
}

/**
 * Enforces Pretty Pi's local-only inference invariant against the live runtime
 * model object (catching extension overrides and missing models, not just
 * static models.json entries).
 */
export function assertLoopbackModel(
  model: { provider?: string; id?: string; baseUrl?: string } | null | undefined,
  agentDir = getAgentDir(),
): void {
  if (!model || typeof model.provider !== "string" || typeof model.id !== "string") {
    throw new RuntimeError(
      "No local loopback model is configured. Add a loopback provider in ~/.pi/agent/models.json.",
      403,
      "no_local_model",
    );
  }
  if (
    !isAllowedLocalModel(model.provider, model.id, agentDir) ||
    typeof model.baseUrl !== "string" ||
    !isLoopbackUrl(model.baseUrl)
  ) {
    throw new RuntimeError(
      `Model "${model.provider}/${model.id}" is not an allowed local loopback model.`,
      403,
      "non_local_model",
    );
  }
}

export function getDefaultLocalModel(agentDir = getAgentDir()): {
  provider: string;
  id: string;
  thinkingLevel: ThinkingLevel;
} | null {
  const models = listLocalModels(agentDir);
  if (models.length === 0) return null;
  const piSettings = readPiSettings(agentDir);
  const chosen =
    models.find((m) => m.provider === piSettings.defaultProvider && m.id === piSettings.defaultModel) ??
    models[0];
  const thinkingLevel =
    chosen.defaultThinking ??
    parseThinkingLevel(piSettings.defaultThinkingLevel) ??
    (chosen.reasoning ? "low" : "off");
  return {
    provider: chosen.provider,
    id: chosen.id,
    thinkingLevel,
  };
}

export function getIntegrationsOverview(agentDir = getAgentDir()): IntegrationsOverview {
  const piSettings = readPiSettings(agentDir);

  const extensionsDir = path.join(agentDir, "extensions");
  const localExtensions: Array<{ name: string; path: string }> = [];
  if (fs.existsSync(extensionsDir)) {
    for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isFile() && /\.(ts|js|mjs)$/.test(entry.name)) {
        localExtensions.push({
          name: entry.name.replace(/\.(ts|js|mjs)$/, ""),
          path: path.join(extensionsDir, entry.name),
        });
      } else if (entry.isDirectory()) {
        const pkgPath = path.join(extensionsDir, entry.name, "package.json");
        if (fs.existsSync(pkgPath)) {
          localExtensions.push({
            name: entry.name,
            path: path.join(extensionsDir, entry.name),
          });
        }
      }
    }
  }

  const skillsDir = path.join(agentDir, "skills");
  const skills: Array<{ name: string; path: string }> = [];
  if (fs.existsSync(skillsDir)) {
    const visitedDirs = new Set<string>();
    const walkSkills = (dir: string, prefix = "", depth = 0) => {
      if (depth > 8) return;
      let realDir: string;
      try {
        realDir = fs.realpathSync(dir);
      } catch {
        return;
      }
      if (visitedDirs.has(realDir)) return;
      visitedDirs.add(realDir);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const skillMd = path.join(full, "SKILL.md");
          if (fs.existsSync(skillMd)) {
            skills.push({
              name: prefix ? `${prefix}/${entry.name}` : entry.name,
              path: skillMd,
            });
          } else {
            walkSkills(full, prefix ? `${prefix}/${entry.name}` : entry.name, depth + 1);
          }
        }
      }
    };
    walkSkills(skillsDir);
  }

  const capabilities = detectHarnessCapabilities(agentDir);

  return {
    agentDir,
    piVersion: PI_VERSION,
    defaultProvider: piSettings.defaultProvider,
    defaultModel: piSettings.defaultModel,
    capabilities,
    localExtensions: localExtensions.sort((a, b) => a.name.localeCompare(b.name)),
    packages: Array.isArray(piSettings.packages) ? piSettings.packages : [],
    skills: skills.sort((a, b) => a.name.localeCompare(b.name)),
    trustedProjects: listTrustedProjects(agentDir),
  };
}
