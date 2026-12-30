# Pretty Pi

A standalone, strictly local, offline browser workspace for the Pi agent harness (`@earendil-works/pi-coding-agent`).

## Architecture

- **Persistent Local Backend (`server/`)**: Single-process Node.js HTTP + SSE server bound exclusively to `127.0.0.1` (default port `31415`). Owns Pi `AgentSession` runtimes, message queues, extension UI hosts (`mode: "tui"`), and multi-client SSE broadcasting.
- **React + TypeScript SPA (`src/`)**: Vite + React 19 + Tailwind CSS v4 frontend with all fonts (`Inter Variable`, `JetBrains Mono Variable`, `KaTeX`), brand assets, and syntax highlighting bundled locally.
- **Shared Contracts (`shared/contracts.ts`)**: Strongly typed REST and SSE schemas shared across backend and frontend.

## Offline & Security Boundaries

- **Loopback-only binding**: The server binds strictly to `127.0.0.1`.
- **DNS rebinding & CSRF protection**: Requests with non-loopback `Host` headers or cross-origin `Origin` / `Sec-Fetch-Site` headers are rejected with `403`.
- **Strict offline CSP**: Served HTML enforces `default-src 'self'; connect-src 'self'; frame-ancestors 'none'` — no CDN assets, external fonts, telemetry, analytics, or update checks.
- **Local Llama inference only**: Model catalog (`server/local-models.ts`) filters `~/.pi/agent/models.json` strictly to loopback providers (`127.0.0.1`, `localhost`, `::1`). Cloud and LAN providers are rejected (`403`).
- **Native Pi configuration & trust**: Reads/writes native Pi session JSONL files under `~/.pi/agent/sessions` and honors `~/.pi/agent/trust.json` via `ProjectTrustStore` so untrusted repository extensions stay dormant until approved.

## Background Execution Constraints

- **Backend owns execution**: Closing a browser tab or window never cancels an active agent run. Reopening or opening a second browser/tab restores the conversation, live streaming output, active tools, pending queue, and extension prompts via `/api/sessions/:id/events` and `/api/events`.
- **Deduplication**: Client submissions include a `requestId` deduplicated on the backend to prevent double execution across retries or multiple tabs.
- **Concurrency & Idle Cleanup**: Configurable in Settings (`maxConcurrentRuns`, `idleTimeoutMinutes`). Idle cleanup only disposes inactive, unwatched sessions; running or awaiting-input sessions are never reaped.

## Quick Start

```bash
# Development (backend on 127.0.0.1:31415 + Vite dev client on 127.0.0.1:5173)
npm run dev

# Production build & local start (serves UI + API on http://127.0.0.1:31415)
npm run build
npm start

# Typecheck & regression tests
npm run typecheck
npm test
```
