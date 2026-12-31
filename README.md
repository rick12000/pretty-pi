<div align="center">
  <img src="src/assets/logo-full.png" alt="Pretty Pi" width="420" />
</div>

<p align="center">
  <strong>A calm, strictly local browser workspace for your Pi coding agent.</strong>
</p>

<div align="center">
  <a href="docs/index.md">Documentation</a> ·
  <a href="docs/setup/getting_started.md">Getting Started</a> ·
  <a href="docs/overview/introduction.md">Architecture</a> ·
  <a href="docs/foundations/security.md">Security</a>
</div>

---

Pretty Pi replaces the terminal interface without replacing the Pi harness. Built directly on the official Pi TypeScript SDK (`@earendil-works/pi-coding-agent`), it connects strictly to your existing local loopback model server, preserves native Pi configuration and `.jsonl` session history, and runs completely offline.

## Features

- **Persistent Background Execution** — A local Node.js backend owns every `AgentSession`. Closing or refreshing a browser tab never stops an active run, and multiple tabs or browsers stay synchronized live over SSE.
- **Fast Streaming & Progressive Disclosure** — Token deltas stream with zero first-token delay and `33ms` coalescing. Reasoning blocks and tool cards appear immediately, stay collapsed by default, and preserve live elapsed timers and inline diffs.
- **Queue, Steer & Bounded Stop** — A single split **Send** control lets you choose between **Queue** (follow-up) and **Steer** (mid-run redirect) with automatic deduplication, while **Stop** guarantees a clean return to idle even if an extension hook stalls.
- **Draft-First Chats & Non-Destructive Branching** — Empty new conversations never clutter your sidebar until the first message is sent. Fork into a standalone session from any finished round, or edit and resubmit earlier prompts to explore sibling branches.
- **Full Pi Extension Compatibility** — Runs Pi's native `mode: "tui"` contract via a headless browser bridge, supporting interactive dialogs, `custom()` keyboard panels, live widgets, slash commands, argument completions, and `@` workspace file mentions.
- **Clean, Focused Workspace** — Unified **New Conversation | workspace** folder picker, collapsible sidebar with search and archive, floating round navigator, model picker with a **Favorites** section and model-aware reasoning levels, context hover popover with one-click compaction, and persisted per-round durations.

## Offline & Security

- **100% Local & Self-Contained** — All fonts (`Inter Variable`, `JetBrains Mono Variable`, `KaTeX`), brand assets, and syntax-highlighting grammars are bundled locally with zero CDNs, telemetry, or update checks.
- **Loopback Enforcement** — Binds exclusively to `127.0.0.1`, blocks DNS rebinding and cross-origin/simple-form CSRF attacks, enforces a strict `default-src 'self'` CSP, and filters `~/.pi/agent/models.json` strictly to loopback inference providers.
- **Native Storage & Trust** — Reads and writes native Pi session files under `~/.pi/agent/sessions/` and honors `~/.pi/agent/trust.json`. Only lightweight UI preferences (theme, favorites, round timings, archived IDs) live in `~/.pi/agent/pretty-pi-ui.json`.

## Quick Start

**Prerequisites:** Node.js 22.19+, Pi installed under `~/.pi/agent/`, and a local loopback OpenAI-compatible model server configured in `~/.pi/agent/models.json`.

```bash
git clone https://github.com/rick12000/pretty-pi.git
cd pretty-pi
npm ci

# Development (backend on 127.0.0.1:31415 + Vite dev client on 127.0.0.1:5173)
npm run dev

# Production (single local server serving UI + API on http://127.0.0.1:31415)
npm run build
npm start
```

Always use `npm ci` so the build installs the exact dependency versions locked in `package-lock.json` and audited in [`notices/NOTICE.txt`](notices/NOTICE.txt). Override the backend port anytime with `PRETTY_PI_PORT`.

## Verification

```bash
npm run typecheck         # Frontend & backend TypeScript checks
npm test                  # Security, model catalog, sync, streaming & fork tests
npm run deps:verify-pins  # Verify exact pinned dependency versions
npm run licenses:check    # Verify license compatibility & notice parity
npm audit                 # Dependency vulnerability check
```

## License & Third-Party Notices

Pretty Pi is licensed under the **[MIT License](LICENSE)**. Complete third-party license disclosures for both bundled and referenced components live in [`notices/NOTICE.txt`](notices/NOTICE.txt), and reproducible dependency/license update scripts are documented in [`dependency-management/README.md`](dependency-management/README.md).

## Storage Footprint & Clean Removal

Pretty Pi installs **no global binaries, background daemons, system services, or OS registry entries**. Everything it stores is confined to three explicit locations:

| Location | What is stored | Shared with Pi CLI? |
| --- | --- | --- |
| Cloned `pretty-pi/` directory | Source code, `node_modules/`, `dist/`, `dist-server/`, and optional `.venv/` + `docs/_build/`. | No |
| `~/.pi/agent/pretty-pi-ui.json` | Pretty Pi UI preferences only (theme, default workspace, favorites, archived IDs, recent folders, round timings; written atomically with mode `0600`). | No (Pretty Pi only) |
| Browser `localStorage` (`127.0.0.1:31415`) | Keys strictly prefixed with `pretty-pi:` (`pretty-pi:draft:*` for persisted chat drafts and `pretty-pi:pet` for the mascot toggle). Ephemeral chats never write to disk or `localStorage`. | No |
| `~/.pi/agent/sessions/` & `trust.json` | Native Pi `.jsonl` session history and project trust decisions. | **Yes** (owned by Pi) |

### Removing Pretty Pi Completely (Without Leaving a Trace)

1. Stop any running Pretty Pi process (`Ctrl+C` in its terminal).
2. Delete the repository folder and Pretty Pi's single UI state file (this leaves your native Pi CLI config, models, and sessions completely intact):

   **macOS / Linux:**
   ```bash
   rm -rf /path/to/pretty-pi ~/.pi/agent/pretty-pi-ui.json
   ```

   **Windows (PowerShell):**
   ```powershell
   Remove-Item -Recurse -Force C:\path\to\pretty-pi
   Remove-Item -Force "$HOME\.pi\agent\pretty-pi-ui.json" -ErrorAction SilentlyContinue
   ```

3. *(Optional)* Clear site data for `http://127.0.0.1:31415` (and `http://127.0.0.1:5173` if you ran dev mode) in your browser settings to remove the `pretty-pi:*` `localStorage` entries.

## Documentation

Full architectural and technical documentation is built with Sphinx and Read the Docs under [`docs/`](docs/):

### Setup & Overview
- **[Getting Started](docs/setup/getting_started.md)** — Prerequisites, local dev/production startup, and checks.
- **[Overview](docs/overview/introduction.md)** — Three-layer architecture, module responsibilities, and turn flow.

### Features
- **[Session Lifecycle](docs/features/session_lifecycle.md)** — Draft-first chats, background runs, cancellation, branching, and CLI sync.
- **[Streaming and Sync](docs/features/streaming_and_sync.md)** — Dual SSE topology, delta coalescing, Queue/Steer, and multi-tab convergence.
- **[User Interface](docs/features/user_interface.md)** — Spatial layout, transcript cards, round navigator, composer, and settings.
- **[Extensions and Tools](docs/features/extensions_and_tools.md)** — Headless `mode: "tui"` bridge, dialogs, widgets, and autocomplete.

### Foundations
- **[Contracts and State](docs/foundations/contracts_and_state.md)** — Shared TypeScript contracts, LRU caches, and draft/active isolation.
- **[Storage](docs/foundations/storage.md)** — Native Pi files vs `pretty-pi-ui.json`, atomic writes, and cache pruning.
- **[Security](docs/foundations/security.md)** — Loopback boundaries, CSRF/CSP defenses, local model gating, and project trust.

To build the documentation locally:

```bash
# macOS / Linux
.venv/bin/python -m sphinx -b html -W docs docs/_build/html

# Windows (PowerShell)
.venv\Scripts\python.exe -m sphinx -b html -W docs docs/_build/html
```
