# Overview

Pretty Pi is a thin browser layer built directly on top of the official Pi TypeScript SDK (`@earendil-works/pi-coding-agent`). Its guiding split is simple: **Pi owns agent behavior, the local Node backend owns execution state, and the browser owns presentation and interaction.**

## The Three-Layer System

Every interaction travels through three strictly local layers connected over HTTP and Server-Sent Events (SSE):

```{mermaid}
flowchart LR
    subgraph Browser["Browser Client (src/)"]
        UI["React 19 Workspace<br/>Sidebar · Transcript · Composer"]
        Hooks["useWorkspaceSync<br/>useSessionSync"]
        UI <--> Hooks
    end

    subgraph Backend["Persistent Local Backend (server/)"]
        HTTP["HTTP & SSE Router<br/>127.0.0.1:31415"]
        Mgr["SessionRuntimeManager<br/>LiveSession & ExtensionUiHost"]
        Store["Session & Settings Store"]
        HTTP <--> Mgr
        Mgr <--> Store
    end

    subgraph Local["Native Pi & Model Stack"]
        SDK["Pi AgentSession SDK"]
        Disk["~/.pi/agent/<br/>sessions · models · trust"]
        LLM["Local Loopback LLM<br/>(/v1)"]
        SDK <--> Disk
        SDK <--> LLM
    end

    Hooks -- "REST /api/*" --> HTTP
    HTTP -- "SSE events" --> Hooks
    Mgr <--> SDK
```

Keeping the browser stateless with respect to execution gives the workspace two defining properties:

- **Closing a tab never stops an agent.** Execution lives inside `SessionRuntimeManager` in the Node process; reopening the app or opening a second browser attaches straight back to the running conversation.
- **Multiple windows stay in sync.** Both `/api/events` (workspace-wide) and `/api/sessions/:id/events` (per-conversation) fan out the same authoritative state to every connected client.

## Responsibility Boundaries

Each directory in the repository owns a single clear concern:

| Layer | Directory | Responsibility |
| :--- | :--- | :--- |
| **Frontend** | `src/` | Renders the sidebar, transcript, round navigator, composer, settings, and extension prompts. Holds only transient view state, drafts, and an LRU cache. |
| **Shared** | `shared/` | Defines typed REST/SSE payloads (`contracts.ts`) and the pure streaming reducer (`streaming-reducer.ts`) shared identically by server and client. |
| **Backend** | `server/` | Enforces localhost security, manages live Pi `AgentSession` instances, coalesces token deltas, watches session files for external CLI edits, and persists UI preferences. |

## How a Single Turn Flows

Before diving into individual subsystems, it helps to trace one user message from keystroke to saved history:

```{mermaid}
sequenceDiagram
    participant B as Browser
    participant S as Local Backend
    participant P as Pi AgentSession
    participant L as Local LLM

    B->>S: POST /api/sessions/:id/messages (requestId)
    S->>P: session.prompt(text)
    S-->>B: 200 accepted (started)
    P->>L: Streaming completion request
    L-->>P: Thinking / text / tool deltas
    P-->>S: SDK events
    S-->>B: SSE message_delta (0ms first token, 33ms coalesce)
    P-->>S: message_end / tool_execution_end
    S-->>B: SSE transcript_reload + runtime_status (idle)
```

Notice that the `POST` request returns immediately once Pi accepts the prompt — it never holds an HTTP request open for the duration of an inference turn. All live progress arrives over the persistent SSE stream.

Start with **[Session Lifecycle](../features/session_lifecycle.md)** to see how sessions are born, kept alive in the background, forked, and synchronized with the Pi CLI.
