import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  getAgentDir,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";
import type { ProjectTrustInfo } from "../shared/contracts.js";
import { RuntimeError } from "./errors.js";
export { isSafeRasterImageMimeType, SAFE_RASTER_IMAGE_MIMES } from "../shared/content.js";

export const LOOPBACK_HOST = "127.0.0.1";

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized.endsWith(".localhost")
  );
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function hostnameFromHostHeader(hostHeader: string | undefined): string | null {
  if (!hostHeader || /[\s/@\\]/.test(hostHeader)) return null;
  try {
    const parsed = new URL(`http://${hostHeader}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function canonicalOrigin(rawOrigin: string): string | null {
  try {
    return new URL(rawOrigin).origin;
  } catch {
    return null;
  }
}

const SIMPLE_FORM_CONTENT_TYPES = [
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
];

/**
 * Validates that every request targets localhost (blocks DNS rebinding) and that
 * browser API requests come strictly from the same localhost origin.
 */
export function isLocalRequestAllowed(req: IncomingMessage, isApi: boolean): boolean {
  const host = req.headers.host;
  const hostname = hostnameFromHostHeader(host);
  if (!hostname) return false;
  if (!isLoopbackHostname(hostname)) return false;

  const fetchSite = req.headers["sec-fetch-site"];
  const method = (req.method ?? "GET").toUpperCase();
  if (!isApi) {
    if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
      const fetchMode = req.headers["sec-fetch-mode"];
      const fetchDest = req.headers["sec-fetch-dest"];
      const isTopLevelDocumentNav =
        method === "GET" && fetchMode === "navigate" && fetchDest === "document";
      if (!isTopLevelDocumentNav) {
        return false;
      }
    }
    return true;
  }

  if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  // Block classic HTML simple-form CSRF Content-Types on mutating API calls
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const rawCt = req.headers["content-type"];
    if (typeof rawCt === "string") {
      const mediaType = rawCt.split(";", 1)[0].trim().toLowerCase();
      if (SIMPLE_FORM_CONTENT_TYPES.includes(mediaType)) {
        return false;
      }
    }
  }

  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    const expectedOrigin = canonicalOrigin(`http://${host}`);
    const actualOrigin = canonicalOrigin(origin);
    if (!expectedOrigin || !actualOrigin) return false;
    // Allow exact Vite dev server origins only when explicitly running scripts/dev.mjs
    if (actualOrigin !== expectedOrigin) {
      if (process.env.PRETTY_PI_DEV === "1") {
        try {
          const parsed = new URL(actualOrigin);
          if (
            parsed.protocol === "http:" &&
            (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
            parsed.port === "5173"
          ) {
            return true;
          }
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  return true;
}

export function applySecurityHeaders(res: ServerResponse, isHtml: boolean): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (isHtml) {
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        "img-src 'self' data: blob:",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join("; "),
    );
  }
}

export function isWindowsUncOrDevicePath(value: string): boolean {
  if (/^\\\\|^\\\/|^\/\\/.test(value)) return true;
  if (process.platform === "win32" && value.startsWith("//")) return true;
  return false;
}

export function isWindowsAbsolutePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || isWindowsUncOrDevicePath(value);
}

export function realPathOrResolved(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

export function samePath(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  if (process.platform === "win32" || isWindowsAbsolutePath(normA) || isWindowsAbsolutePath(normB)) {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}

export function hasParentDirectorySegment(target: string): boolean {
  const sepPattern = process.platform === "win32" || isWindowsAbsolutePath(target) ? /[\\/]/ : /\//;
  return target.split(sepPattern).includes("..");
}

export function hasWindowsStreamSegment(target: string): boolean {
  if (process.platform !== "win32" && !isWindowsAbsolutePath(target)) return false;
  const withoutPrefix = target.replace(/^[\\/]{2}[?.][\\/]/, "");
  const afterDrive = /^[a-zA-Z]:/.test(withoutPrefix) ? withoutPrefix.slice(2) : withoutPrefix;
  return afterDrive.includes(":");
}

/**
 * Validates and resolves a directory path before any filesystem call so
 * Windows UNC/device paths, NTFS alternate data streams, and null bytes can
 * never trigger outbound SMB/WebDAV I/O.
 */
export function assertSafeDirectoryPath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath.includes("\0") ||
    isWindowsUncOrDevicePath(rawPath) ||
    hasWindowsStreamSegment(rawPath)
  ) {
    throw new RuntimeError("Invalid workspace directory path.", 400);
  }
  const resolved = path.resolve(rawPath);
  if (isWindowsUncOrDevicePath(resolved) || hasWindowsStreamSegment(resolved)) {
    throw new RuntimeError("Invalid workspace directory path.", 400);
  }
  return resolved;
}

export function isPathWithinRoot(target: string, root: string): boolean {
  const useWin = process.platform === "win32" || isWindowsAbsolutePath(target) || isWindowsAbsolutePath(root);
  const resolver = useWin ? path.win32 : path;
  const sep = useWin ? "\\" : path.sep;
  const normTarget = resolver.resolve(target);
  const normRoot = resolver.resolve(root);
  const cmpTarget = useWin ? normTarget.toLowerCase() : normTarget;
  const cmpRoot = useWin ? normRoot.toLowerCase() : normRoot;
  const rootPrefix = cmpRoot.endsWith(sep) ? cmpRoot : cmpRoot + sep;
  return cmpTarget === cmpRoot || cmpTarget.startsWith(rootPrefix);
}

export function isExistingPathWithinRoots(target: string, roots: Iterable<string>): boolean {
  if (
    !target ||
    target.includes("\0") ||
    hasParentDirectorySegment(target) ||
    hasWindowsStreamSegment(target) ||
    isWindowsUncOrDevicePath(target)
  ) {
    return false;
  }

  // Enforce lexical containment BEFORE calling fs.realpathSync(target) so an
  // out-of-root Windows UNC/device path can never trigger SMB/WebDAV I/O.
  const resolvedRoots: string[] = [];
  let lexicallyWithinAnyRoot = false;
  for (const root of roots) {
    if (isPathWithinRoot(target, root)) {
      lexicallyWithinAnyRoot = true;
    }
    try {
      const realRoot = fs.realpathSync(root);
      resolvedRoots.push(realRoot);
      if (isPathWithinRoot(target, realRoot)) {
        lexicallyWithinAnyRoot = true;
      }
    } catch {
      // Ignore unreachable root
    }
  }
  if (!lexicallyWithinAnyRoot || resolvedRoots.length === 0) {
    return false;
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync(target);
  } catch {
    return false;
  }
  for (const realRoot of resolvedRoots) {
    if (isPathWithinRoot(realTarget, realRoot)) return true;
  }
  return false;
}

export function getProjectTrustInfo(cwd: string, agentDir = getAgentDir()): ProjectTrustInfo {
  const requiresTrust = Boolean(cwd) && hasTrustRequiringProjectResources(cwd);
  const store = new ProjectTrustStore(agentDir);
  if (!cwd) {
    return { cwd: "", requiresTrust: false, trusted: true, decision: null, inherited: false };
  }
  try {
    const entry = store.getEntry(cwd);
    const inherited = entry ? !samePath(entry.path, realPathOrResolved(cwd)) : false;
    if (!requiresTrust) {
      return {
        cwd,
        requiresTrust: false,
        trusted: entry?.decision ?? true,
        decision: entry?.decision ?? null,
        decisionPath: entry?.path,
        inherited,
      };
    }
    return {
      cwd,
      requiresTrust: true,
      trusted: entry?.decision === true,
      decision: entry?.decision ?? null,
      decisionPath: entry?.path,
      inherited,
    };
  } catch {
    return {
      cwd,
      requiresTrust,
      trusted: !requiresTrust,
      decision: null,
      inherited: false,
    };
  }
}

export function setProjectTrustDecision(
  cwd: string,
  trusted: boolean,
  agentDir = getAgentDir(),
): ProjectTrustInfo {
  const store = new ProjectTrustStore(agentDir);
  store.set(cwd, trusted);
  return getProjectTrustInfo(cwd, agentDir);
}

export function listTrustedProjects(agentDir = getAgentDir()): Array<{ path: string; decision: boolean }> {
  const trustFile = path.join(agentDir, "trust.json");
  if (!fs.existsSync(trustFile)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(trustFile, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return [];
    const entries = (parsed as { entries?: unknown; projects?: unknown }).entries
      ?? (parsed as { projects?: unknown }).projects
      ?? parsed;
    if (Array.isArray(entries)) {
      return entries
        .filter((e): e is { path: string; decision: boolean } => (
          Boolean(e && typeof e === "object" && typeof (e as { path?: unknown }).path === "string" && typeof (e as { decision?: unknown }).decision === "boolean")
        ))
        .map((e) => ({ path: e.path, decision: e.decision }));
    }
    if (entries && typeof entries === "object") {
      const result: Array<{ path: string; decision: boolean }> = [];
      for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof v === "boolean") result.push({ path: k, decision: v });
        else if (v && typeof v === "object" && typeof (v as { decision?: unknown }).decision === "boolean") {
          result.push({ path: k, decision: (v as { decision: boolean }).decision });
        }
      }
      return result;
    }
    return [];
  } catch {
    return [];
  }
}

export function projectTrustReloadOptions(
  cwd: string,
  agentDir = getAgentDir(),
): { resolveProjectTrust: () => Promise<boolean> } | undefined {
  if (!cwd || !hasTrustRequiringProjectResources(cwd)) return undefined;
  const store = new ProjectTrustStore(agentDir);
  return {
    resolveProjectTrust: async () => store.get(cwd) === true,
  };
}
