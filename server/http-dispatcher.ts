import path from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir, getPackageDir } from "@earendil-works/pi-coding-agent";
import { readPiSettings } from "./local-models.js";

let configured = false;

/**
 * Configures Node's global undici HTTP dispatcher using Pi's own internal
 * `http-dispatcher.js` and `~/.pi/agent/settings.json`'s `httpIdleTimeoutMs`.
 * Prevents 250ms autoSelectFamily stalls on localhost and prevents unhandled
 * undici Client errors when aborting a mid-stream fetch.
 */
export async function ensurePiHttpDispatcher(agentDir = getAgentDir()): Promise<void> {
  if (configured) return;
  configured = true;
  try {
    const modPath = path.join(getPackageDir(), "dist/core/http-dispatcher.js");
    const mod = (await import(pathToFileURL(modPath).href)) as {
      configureHttpDispatcher?: (timeoutMs?: number) => void;
      parseHttpIdleTimeoutMs?: (v: unknown) => number | undefined;
    };
    if (typeof mod.configureHttpDispatcher !== "function") return;
    const settings = readPiSettings(agentDir) as Record<string, unknown>;
    const configuredMs = mod.parseHttpIdleTimeoutMs?.(settings.httpIdleTimeoutMs);
    // Default to 10 minutes for local model server prefills / model swaps
    mod.configureHttpDispatcher(configuredMs ?? 600_000);
  } catch (err) {
    console.warn(
      `[pretty-pi] Could not configure Pi HTTP dispatcher: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
