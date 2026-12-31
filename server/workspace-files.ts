import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DirectoryEntryItem, FileSuggestionItem } from "../shared/contracts.js";
import {
  hasParentDirectorySegment,
  hasWindowsStreamSegment,
  isExistingPathWithinRoots,
  isWindowsUncOrDevicePath,
} from "./security.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "dist-server",
  "build",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  "target",
  "out",
]);

/**
 * Safely searches files inside `workspaceRoot` for `@` file-reference autocomplete.
 * Enforces canonical root containment and caps traversal depth/count.
 */
export function searchWorkspaceFiles(
  workspaceRoot: string,
  query: string,
  limit = 25,
): FileSuggestionItem[] {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return [];
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(workspaceRoot);
  } catch {
    return [];
  }
  const needle = query.trim().toLowerCase().replace(/\\/g, "/");
  const matches: Array<{ item: FileSuggestionItem; score: number }> = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootReal, depth: 0 }];
  let visited = 0;
  const maxVisited = 2500;

  while (stack.length > 0 && visited < maxVisited) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      visited++;
      if (visited > maxVisited) break;
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith(".") && entry.name !== ".env.example" && !needle.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(current.dir, entry.name);
      if (hasParentDirectorySegment(fullPath) || hasWindowsStreamSegment(fullPath)) continue;
      const rel = path.relative(rootReal, fullPath).replace(/\\/g, "/");
      const relLower = rel.toLowerCase();
      const nameLower = entry.name.toLowerCase();

      if (!needle) {
        if (current.depth <= 1) {
          matches.push({
            item: { path: fullPath, relativePath: rel, isDir: entry.isDirectory() },
            score: entry.isDirectory() ? 1 : 2,
          });
        }
      } else if (nameLower.startsWith(needle)) {
        matches.push({
          item: { path: fullPath, relativePath: rel, isDir: entry.isDirectory() },
          score: 0,
        });
      } else if (nameLower.includes(needle)) {
        matches.push({
          item: { path: fullPath, relativePath: rel, isDir: entry.isDirectory() },
          score: 1,
        });
      } else if (relLower.includes(needle)) {
        matches.push({
          item: { path: fullPath, relativePath: rel, isDir: entry.isDirectory() },
          score: 2,
        });
      }

      if (entry.isDirectory() && current.depth < 5 && isExistingPathWithinRoots(fullPath, [rootReal])) {
        stack.push({ dir: fullPath, depth: current.depth + 1 });
      }
    }
  }

  return matches
    .sort((a, b) => a.score - b.score || a.item.relativePath.length - b.item.relativePath.length)
    .slice(0, limit)
    .map((m) => m.item);
}

/**
 * Lists subdirectories for the local workspace folder picker.
 */
export function listDirectories(requestedPath?: string): {
  currentPath: string;
  parentPath: string | null;
  entries: DirectoryEntryItem[];
} {
  const raw = requestedPath?.trim() ?? "";
  const unsafeInput =
    Boolean(raw) &&
    (raw.includes("\0") || isWindowsUncOrDevicePath(raw) || hasWindowsStreamSegment(raw));
  const target = raw && !unsafeInput ? path.resolve(raw) : os.homedir();
  let isDir = false;
  if (!unsafeInput && !isWindowsUncOrDevicePath(target) && !hasWindowsStreamSegment(target)) {
    try {
      isDir = fs.statSync(target).isDirectory();
    } catch {
      isDir = false;
    }
  }
  if (!isDir) {
    const home = path.resolve(os.homedir());
    if (target === home) return { currentPath: home, parentPath: null, entries: [] };
    return listDirectories(home);
  }

  const parent = path.dirname(target);
  const parentPath = parent !== target ? parent : null;
  const entries: DirectoryEntryItem[] = [];

  try {
    for (const dirent of fs.readdirSync(target, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      if (dirent.name.startsWith(".") || dirent.name === "node_modules") continue;
      const full = path.join(target, dirent.name);
      if (!isExistingPathWithinRoots(full, [target])) continue;
      entries.push({ name: dirent.name, path: full });
    }
  } catch {
    // ignore unreadable directory
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  return { currentPath: target, parentPath, entries };
}
