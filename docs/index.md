# Pretty Pi Documentation

Pretty Pi is a strictly local, offline browser workspace for the [Pi coding agent](https://github.com/earendil-works/pi) harness. It replaces the terminal interface with a clean web UI while keeping Pi itself as the source of truth for execution, extensions, configuration, and session history.

This documentation is organized sequentially: start with **Setup** to run the workspace locally, read **Overview** for the three-layer architecture, explore **Features** to follow each core flow end to end, and consult **Foundations** for contracts, storage, and security boundaries.

```{toctree}
:maxdepth: 2
:caption: Setup
:hidden:

setup/getting_started
```

```{toctree}
:maxdepth: 2
:caption: Overview
:hidden:

overview/introduction
```

```{toctree}
:maxdepth: 2
:caption: Features
:hidden:

features/session_lifecycle
features/streaming_and_sync
features/user_interface
features/extensions_and_tools
```

```{toctree}
:maxdepth: 2
:caption: Foundations
:hidden:

foundations/contracts_and_state
foundations/storage
foundations/security
```

## Quick Navigation

- **[Getting Started](setup/getting_started.md)** — Prerequisites, local startup, and production build commands.
- **[Overview](overview/introduction.md)** — How the browser client, local backend, Pi SDK, and loopback model server fit together.
- **[Session Lifecycle](features/session_lifecycle.md)** — Draft-first chats, background execution, cancellation, branching, and terminal sync.
- **[Streaming and Sync](features/streaming_and_sync.md)** — Dual SSE channels, token delta coalescing, Queue/Steer admission, and multi-tab state.
- **[User Interface](features/user_interface.md)** — Workspace layout, transcript cards, round navigator, composer controls, and persisted timings.
- **[Extensions and Tools](features/extensions_and_tools.md)** — Compatibility with Pi's `mode: "tui"` extension API, widgets, and autocomplete.
- **[Contracts and State](foundations/contracts_and_state.md)** — Shared TypeScript contracts, client caches, and draft/active state isolation.
- **[Storage](foundations/storage.md)** — Native Pi files versus Pretty Pi UI preferences and atomic persistence.
- **[Security](foundations/security.md)** — Offline boundaries, loopback enforcement, CSRF/CSP defenses, and project trust.
