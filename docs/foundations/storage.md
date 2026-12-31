# Storage

Pretty Pi never copies your conversation history into a separate database. Pi's native directory under `~/.pi/agent/` remains the single source of truth, and UI-only preferences live in one small companion JSON file.

## What Lives Where

```{mermaid}
flowchart TD
    Root["~/.pi/agent/"]
    Root --> Sessions["sessions/**/*.jsonl<br/>(Native Pi transcripts & trees)"]
    Root --> Models["models.json<br/>(Provider endpoints & models)"]
    Root --> PiSet["settings.json<br/>(Pi defaults & extensions)"]
    Root --> Trust["trust.json<br/>(Project trust decisions)"]
    Root --> UI["pretty-pi-ui.json<br/>(Pretty Pi UI state only)"]
```

| File | Owner | Read / Write | Contents |
| :--- | :--- | :--- | :--- |
| `sessions/**/*.jsonl` | Pi SDK | Read & Write (via Pi) | Full conversation history, branches, tool calls, model/thinking changes, and session names. |
| `models.json` | Pi | Read-only | Local provider declarations; filtered strictly to loopback URLs. |
| `settings.json` | Pi | Read-only | Default provider/model, thinking overrides, packages, and compaction model. |
| `trust.json` | Pi (`ProjectTrustStore`) | Read & Write (on explicit Trust click) | Per-folder approval for project-local `.pi/` extensions and settings. |
| `pretty-pi-ui.json` | Pretty Pi | Atomic Read & Write | Theme, default workspace, idle/concurrency settings, archived IDs, recent folders, favorite models, and per-round durations. |

## Atomic UI Writes and Bounded Growth

All writes to `pretty-pi-ui.json` go through `writeUiState()` in `server/settings-store.ts`, which writes to a temporary file (`mode 0o600`) and atomically renames it into place so crashes never corrupt user preferences.

Per-round durations (`roundDurations`) are keyed by each finished round's Pi `leafId` and capped at 5,000 entries (pruning oldest entries when exceeded). Storing timings in `pretty-pi-ui.json` rather than injecting custom entries into `.jsonl` keeps native Pi session trees completely clean in the CLI's `/tree` view.

## Browser Storage

In the browser (`http://127.0.0.1:31415`), Pretty Pi stores only two namespaced `localStorage` key families and zero cookies, `sessionStorage`, or `IndexedDB` databases:

- `pretty-pi:draft:<sessionId>` — composer drafts for persisted conversations (removed when cleared or deleted; **never** written for ephemeral chats).
- `pretty-pi:pet` — optional mascot toggle preference.

## Session Scanning and Cache Pruning

`server/sessions/session-files.ts` scans `~/.pi/agent/sessions/**/*.jsonl` lazily and caches summary metadata keyed by `(mtimeMs, size)`:

- When a single session finishes a turn, `readSingleSessionSummary()` reads only that file in `O(1)` time without re-scanning the entire directory.
- When listing all sessions, any cached paths that no longer exist on disk (for example, deleted from the Pi CLI) are pruned immediately, and `SessionDiskWatcher` prevents deleted runtimes from resurfacing as ghost rows.

## Clean Removal

Pretty Pi installs no global binaries, background services, or OS registry entries. To uninstall completely without affecting your native Pi CLI setup:

1. Stop the server (`Ctrl+C`).
2. Delete the `pretty-pi/` repository directory and `~/.pi/agent/pretty-pi-ui.json`.
3. Optionally clear browser site storage for `http://127.0.0.1:31415` to remove `pretty-pi:*` `localStorage` keys.

Continue to **[Security](security.md)** for the offline and localhost enforcement model.
