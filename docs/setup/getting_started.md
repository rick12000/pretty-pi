# Getting Started

Pretty Pi runs entirely on your local machine alongside an existing Pi installation. It does not bundle a model server or replace Pi's configuration — it connects to the local loopback provider already declared in `~/.pi/agent/models.json`.

## Prerequisites

Before starting Pretty Pi, make sure you have:

- **Node.js 22.19+** (required by `@earendil-works/pi-coding-agent` for native ESM, `fetch`, and test runner support).
- **An installed Pi harness** configured in `~/.pi/agent/` with at least one **loopback inference provider** (`127.0.0.1`, `localhost`, or `::1`) in `models.json`.
- **A running local model server** matching the URL configured in Pi (for example, `llama-swap` or `llama.cpp` serving an OpenAI-compatible `/v1` endpoint on loopback).

```{mermaid}
flowchart LR
    Node["Node.js 22+"] --> App["Pretty Pi<br/>127.0.0.1:31415"]
    PiCfg["~/.pi/agent/<br/>models.json & settings.json"] --> App
    App --> LLM["Local Model Server<br/>(loopback /v1)"]
```

Non-loopback providers declared in `models.json` are automatically ignored by Pretty Pi so that all model inference stays local.

## Development Mode

Clone the repository, install exact locked dependencies with `npm ci`, and start the dev runner:

```bash
git clone https://github.com/rick12000/pretty-pi.git
cd pretty-pi
npm ci
npm run dev
```

Using `npm ci` guarantees reproducible builds tied to the exact dependency versions pinned in `package.json` and `package-lock.json` (and reflected in `notices/NOTICE.txt`).

`npm run dev` launches two cooperating local processes via `scripts/dev.mjs`:

1. **Backend server** (`tsx watch server/index.ts`) listening on `http://127.0.0.1:31415`.
2. **Vite dev client** listening on `http://127.0.0.1:5173`, proxying `/api` requests to the backend with zero proxy timeout so long-lived streams never drop.

Open `http://127.0.0.1:5173` in your browser.

## Production Build

For day-to-day local use, install locked dependencies (`npm ci`), build both the React client (`dist/`) and the Node server (`dist-server/`) once, and run a single server process:

```bash
npm ci
npm run build
npm start
```

The single server serves both the static UI assets and the `/api` endpoints on `http://127.0.0.1:31415`. You can override the port with the `PRETTY_PI_PORT` environment variable.

## Verification Checks

Run typechecking and the automated test suite whenever you modify the workspace:

```bash
npm run typecheck
npm test
npm run deps:verify-pins
npm run licenses:check
```

The test suite verifies loopback-only model filtering, DNS rebinding and CSRF guards, safe image MIME checks, session forking, Queue/Steer deduplication, streaming delta parity, bounded cancellation, external CLI sync, and live model/thinking updates.

From here, move to **[Overview](../overview/introduction.md)** to see how each layer collaborates once the server is running, or **[Storage](../foundations/storage.md)** for the complete file footprint and clean uninstall steps.
