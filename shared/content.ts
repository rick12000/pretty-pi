import type { SessionRuntimeStatus } from "./contracts.js";

export const SAFE_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

export function isSafeRasterImageMimeType(mimeType: unknown): boolean {
  return typeof mimeType === "string" && SAFE_RASTER_IMAGE_MIMES.has(mimeType.toLowerCase());
}

export function safeDataImageUrl(img: { url?: string; data?: string; mimeType: string }): string {
  if (img.url && /^\/|^blob:|^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(img.url)) {
    return img.url;
  }
  if (img.data && isSafeRasterImageMimeType(img.mimeType)) {
    return `data:${img.mimeType};base64,${img.data}`;
  }
  return "";
}

export function extractTextFromRawContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("\n");
}

export function formatSessionTitle(source: string, fallback = "Untitled conversation"): string {
  const singleLine = (source || fallback).replace(/\s+/g, " ").trim() || fallback;
  return singleLine.length > 72 ? `${singleLine.slice(0, 71)}…` : singleLine;
}

export function folderLabelFromPath(cwd: string): string {
  const cleaned = cwd.replace(/[\\/]+$/, "");
  if (!cleaned) return "Workspace";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

export function isSessionActive(runtime: SessionRuntimeStatus): boolean {
  return (
    runtime.state === "running" ||
    runtime.state === "awaiting_input" ||
    runtime.state === "compacting"
  );
}
