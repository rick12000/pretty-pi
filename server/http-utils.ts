import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { RuntimeError } from "./errors.js";
import {
  applySecurityHeaders,
  hasParentDirectorySegment,
  hasWindowsStreamSegment,
  isExistingPathWithinRoots,
  isPathWithinRoot,
  isWindowsAbsolutePath,
  isWindowsUncOrDevicePath,
} from "./security.js";

const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB for image attachments
const SSE_HEARTBEAT_MS = 20_000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new RuntimeError("Request body too large", 413);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RuntimeError("Invalid JSON request body", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RuntimeError("Request body must be a JSON object", 400);
  }
  return parsed as T;
}

export function initSse(res: ServerResponse): {
  send: (data: unknown) => void;
  close: () => void;
} {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");

  const heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      // client closed
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref?.();

  return {
    send: (data: unknown) => {
      try {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch {
        // client closed
      }
    },
    close: () => {
      clearInterval(heartbeat);
      try {
        res.end();
      } catch {
        // ignore
      }
    },
  };
}

export function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pParts = pathname.split("/").filter(Boolean);
  const tParts = pattern.split("/").filter(Boolean);
  if (pParts.length !== tParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < tParts.length; i++) {
    if (tParts[i].startsWith(":")) {
      params[tParts[i].slice(1)] = decodeURIComponent(pParts[i]);
    } else if (tParts[i] !== pParts[i]) {
      return null;
    }
  }
  return params;
}

export function serveStaticFile(res: ServerResponse, staticDir: string, pathname: string): void {
  if (!fs.existsSync(staticDir)) {
    applySecurityHeaders(res, true);
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Pretty Pi backend is running. Run the Vite dev client or `npm run build` first.");
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    applySecurityHeaders(res, false);
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
    applySecurityHeaders(res, false);
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  const safeRel = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  if (
    !safeRel ||
    hasParentDirectorySegment(safeRel) ||
    hasWindowsStreamSegment(safeRel) ||
    isWindowsAbsolutePath(safeRel) ||
    isWindowsUncOrDevicePath(safeRel) ||
    path.isAbsolute(safeRel)
  ) {
    applySecurityHeaders(res, false);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const candidate = path.resolve(staticDir, safeRel);
  let isCandidateFile = false;
  if (isPathWithinRoot(candidate, staticDir) && isExistingPathWithinRoots(candidate, [staticDir])) {
    try {
      isCandidateFile = fs.statSync(candidate).isFile();
    } catch {
      isCandidateFile = false;
    }
  }
  if (!isCandidateFile && path.extname(safeRel)) {
    applySecurityHeaders(res, false);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const filePath = isCandidateFile ? candidate : path.join(staticDir, "index.html");

  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === ".html";
  applySecurityHeaders(res, isHtml);
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    "Cache-Control": isHtml ? "no-cache" : "public, max-age=31536000, immutable",
  });
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}
