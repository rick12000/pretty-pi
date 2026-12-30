# Streaming and Sync

To keep multiple tabs and browsers responsive with zero wasted payloads, Pretty Pi separates workspace-level updates from per-session token streaming across two Server-Sent Events (SSE) channels.

## Dual SSE Topology

Every open browser tab maintains exactly two lightweight `EventSource` connections:

```{mermaid}
flowchart LR
    subgraph Tabs["Connected Browser Tabs"]
        T1["Tab 1"]
        T2["Tab 2"]
    end

    subgraph Backend["Local Backend"]
        Global["GET /api/events<br/>GlobalStreamEvent"]
        PerSession["GET /api/sessions/:id/events<br/>SessionStreamEvent"]
    end

    Global --> T1
    Global --> T2
    PerSession --> T1
    PerSession --> T2
```

- **Global stream (`/api/events`)** pushes workspace metadata only: `init` (active runtime map), `runtime_status` (running/awaiting/error badges for the sidebar), and `sessions_changed` (debounced refresh hints when sessions are created, renamed, forked, deleted, or modified externally).
- **Per-session stream (`/api/sessions/:id/events`)** opens its HTTP `200` headers immediately (never blocking on cold extension loading), delivers an authoritative `snapshot`, and then streams incremental live events for that session.

On Node.js, `server.requestTimeout` is disabled (`0`) and Vite's dev proxy sets `proxyTimeout: 0` so slow local model prefills or long-lived streams are never terminated mid-turn.

## Delta Streaming and Coalescing

Rather than re-serializing the entire growing message on every token, Pretty Pi projects Pi's `assistantMessageEvent` stream into compact `AssistantDeltaEvent` payloads (`thinking_start`, `thinking_delta`, `thinking_end`, `text_start`, `text_delta`, `text_end`, `toolcall_start`, `toolcall_delta`, `toolcall_end`).

```{mermaid}
sequenceDiagram
    participant SDK as Pi SDK Tokens
    participant Srv as LiveSession Coalescer
    participant Red as applyAssistantDelta (Shared)
    participant UI as Browser Transcript

    SDK->>Srv: thinking_start
    Srv->>UI: Immediate emit (0ms)
    UI->>Red: Initialize collapsed ThinkingBlock
    SDK->>Srv: thinking_delta ("Step ")
    Srv->>UI: Immediate emit (0ms first token)
    SDK->>Srv: thinking_delta ("1: ")
    SDK->>Srv: thinking_delta ("read")
    Note over Srv: Buffered inside 33ms window
    Srv->>UI: Single coalesced delta ("1: read")
    SDK->>Srv: thinking_end
    Note over Srv: Flush buffer, then emit immediately
    Srv->>UI: Final committed block
```

Both the backend (to keep reconnect snapshots accurate) and the browser (to update live UI) run the **exact same pure reducer** in `shared/streaming-reducer.ts`. As a result, a tab that refreshes or joins mid-stream reconstructs the identical message state as a tab that has been watching from token one.

## Queue, Steer, and Deduplication

While an agent is actively running, submitting a message routes through Pi's native continuation queues instead of starting a conflicting turn:

- **Queue** (`followUp`) schedules your message to run after the current turn completes.
- **Steer** (`steer`) interrupts the active run at the next safe point supported by Pi.

To guarantee zero duplicate executions or phantom queue items across rapid Enter presses and retries:

1. Every submission attaches a client-generated `requestId`, deduplicated on the backend for 60 seconds.
2. Prompt admission is serialized through a promise chain (`promptAdmissionTail`) and released as soon as Pi accepts preflight — never held across the full inference run.
3. Local queue metadata is recorded *before* calling `session.steer()` / `session.followUp()` because the Pi SDK emits `queue_update` synchronously inside those calls. `reconcileQueueFromSdk()` is the sole emitter of `queue_updated`.

Next, **[User Interface](user_interface.md)** explains how these streamed events are presented in the workspace.
