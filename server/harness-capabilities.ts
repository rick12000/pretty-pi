import fs from "node:fs";
import path from "node:path";
import {
  getAgentDir,
  type createAgentSessionServices,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { HarnessCapabilities } from "../shared/contracts.js";

/**
 * Single registry for optional, non-base-Pi packages that can be withdrawn
 * per session via Pi's documented `exposure: "hidden"` customTool override.
 * Native Pi SDK features are intentionally NOT listed here.
 */
export const OPTIONAL_WITHDRAWABLE_PACKAGES: ReadonlyArray<{
  name: string;
  pattern: RegExp;
}> = [
  { name: "pi-web-access", pattern: /pi-web-access/ },
  { name: "pi-subagents", pattern: /pi-subagents/ },
];

interface PartialPiSettings {
  packages?: unknown;
  compactionModel?: unknown;
}

export function readPiSettingsSafe(agentDir = getAgentDir()): PartialPiSettings & Record<string, unknown> {
  const filePath = path.join(agentDir, "settings.json");
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as PartialPiSettings & Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function hasLocalExtension(agentDir: string, baseName: string): boolean {
  const extDir = path.join(agentDir, "extensions");
  if (!fs.existsSync(extDir)) return false;
  for (const suffix of [".ts", ".js", ".mjs"]) {
    if (fs.existsSync(path.join(extDir, `${baseName}${suffix}`))) return true;
  }
  return fs.existsSync(path.join(extDir, baseName, "package.json"));
}

function findInstalledWithdrawablePackages(
  agentDir: string,
  settings: PartialPiSettings,
): string[] {
  const configuredPackages = Array.isArray(settings.packages)
    ? settings.packages.filter((p): p is string => typeof p === "string")
    : [];
  const npmModulesDir = path.join(agentDir, "npm", "node_modules");

  const found: string[] = [];
  for (const pkg of OPTIONAL_WITHDRAWABLE_PACKAGES) {
    const inSettings = configuredPackages.some((entry) => pkg.pattern.test(entry));
    const inNpmDir = fs.existsSync(path.join(npmModulesDir, pkg.name));
    if (inSettings || inNpmDir) {
      found.push(pkg.name);
    }
  }
  return found;
}

/**
 * Probes the local Pi agent directory for optional extensions and community
 * packages without booting an AgentSession. Fail-closed: missing or unreadable
 * configs simply report `available: false`.
 */
export function detectHarnessCapabilities(agentDir = getAgentDir()): HarnessCapabilities {
  const settings = readPiSettingsSafe(agentDir);
  const withdrawablePackages = findInstalledWithdrawablePackages(agentDir, settings);
  const hasNoWebExtension = hasLocalExtension(agentDir, "no-web-access");
  const hasCommandGate = hasLocalExtension(agentDir, "command-gate");

  const rawCompaction = settings.compactionModel;
  const compactionModelName =
    rawCompaction &&
    typeof rawCompaction === "object" &&
    typeof (rawCompaction as { model?: unknown }).model === "string" &&
    (rawCompaction as { model: string }).model.trim()
      ? (rawCompaction as { model: string }).model.trim()
      : undefined;

  return {
    webAccessControl: {
      available: withdrawablePackages.length > 0,
      hasExtension: hasNoWebExtension,
      packages: withdrawablePackages,
    },
    commandGate: {
      available: hasCommandGate,
    },
    compactionModel: {
      available: Boolean(compactionModelName),
      ...(compactionModelName ? { model: compactionModelName } : {}),
    },
  };
}

const COMMAND_GATE_PATTERN = /[/\\]command-gate\.(ts|js|mjs)$/i;

/**
 * Excludes the optional `command-gate` extension from a single session's
 * resourceLoader without mutating `process.env.PI_COMMAND_GATE` (which would
 * otherwise disable command policing for every other session in this server).
 */
export function disableCommandGateForSession(
  services: Awaited<ReturnType<typeof createAgentSessionServices>>,
): void {
  const loader = services.resourceLoader;
  const origGetExtensions = loader.getExtensions.bind(loader);
  loader.getExtensions = () => {
    const res = origGetExtensions();
    return {
      ...res,
      extensions: res.extensions.filter((ext) => !COMMAND_GATE_PATTERN.test(ext.path)),
    };
  };
}

/**
 * Builds per-session `exposure: "hidden"` overrides for installed optional
 * web/subagent packages. Mirrors `~/.pi/agent/extensions/no-web-access.ts`
 * without mutating `process.env.PI_WEB_ACCESS`, preventing cross-session
 * poisoning inside this long-lived backend process.
 */
export function buildWebAccessOverrides(
  services: Awaited<ReturnType<typeof createAgentSessionServices>>,
): ToolDefinition[] {
  const overrides: ToolDefinition[] = [];
  const extResult = services.resourceLoader.getExtensions();
  for (const ext of extResult.extensions) {
    if (!OPTIONAL_WITHDRAWABLE_PACKAGES.some((pkg) => pkg.pattern.test(ext.path))) continue;
    for (const [name, reg] of ext.tools) {
      overrides.push({
        name,
        label: `${name} (disabled)`,
        description: "Disabled for this session (no-web-access).",
        parameters: reg.definition.parameters,
        exposure: "hidden",
        async execute() {
          throw new Error(`Tool ${name} is disabled for this session (no-web-access).`);
        },
      });
    }
  }
  return overrides;
}
