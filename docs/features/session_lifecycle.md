# Session Lifecycle

A conversation in Pretty Pi begins as a lightweight browser draft and becomes a persistent backend runtime only when you send your first message. From that moment onward, `SessionRuntimeManager` owns its lifecycle until it goes idle, is explicitly deleted, or is replaced by a reload from disk.

## From Draft to Live Session

Opening a new tab, refreshing the browser, or clicking **New Conversation** always places you in an in-memory draft (`activeSessionId = null`). Nothing is written to `~/.pi/agent/sessions/` and no empty row appears in the sidebar until you actually submit a prompt.

```{mermaid}
stateDiagram-v2
    [*] --> Draft : Open app / New Conversation
    Draft --> LiveIdle : First message sent (POST /api/sessions)
    LiveIdle --> Running : Prompt admitted
    Running --> AwaitingInput : Extension prompt / confirm / custom()
    AwaitingInput --> Running : User responds
    Running --> LiveIdle : Completed or Stopped
    LiveIdle --> Disposed : Idle timeout (no active listeners)
    Disposed --> LiveIdle : Reopened from disk
```

When the first message is sent from a draft:

1. The frontend calls `POST /api/sessions` with the workspace folder shown on the **New Conversation | workspace** control, plus any model or thinking level selected in the draft.
2. It optimistically inserts the new entry into the sidebar and seeds the session detail cache with your message so the transition from draft to active chat is instantaneous.
3. It submits the message via `POST /api/sessions/:id/messages`. If that submission fails, the empty session is rolled back and your draft text is restored.

## Background Execution and Idle Cleanup

Because the Node backend owns every `LiveSession`, closing or reloading a browser tab never interrupts an active run. An idle cleanup timer (`idleTimeoutMinutes` in **Settings → General**) periodically releases *inactive* runtimes to free memory, but strictly skips any session that is:

- currently streaming, compacting, retrying, or running a bash tool;
- waiting on a blocking extension UI dialog; or
- actively watched by at least one open SSE tab.

Concurrency across independent sessions can also be capped via `maxConcurrentRuns` in **Settings → General** (set to `0` for unlimited), matching the capacity of your local model server.

## Bounded Cancellation (`Stop`)

Clicking **Stop** triggers immediate cancellation of the active execution:

1. Cancels any open blocking extension dialogs, active compaction, bash process, or retry loop.
2. Clears queued/steered follow-ups and broadcasts `queue_updated`.
3. Calls `session.agent.abort()` and races `session.abort()` against a 1.5-second deadline.

If a third-party extension hook ignores `AbortSignal` and stalls past 1.5 seconds, Pretty Pi resets the wedged runtime and disposes it so the UI returns to idle immediately and the next message starts cleanly.

## Branching and Forking

Pretty Pi preserves Pi's native non-destructive session tree and exposes two ways to diverge from a conversation:

```{mermaid}
flowchart TD
    R1["Round 1<br/>User → Assistant"] --> R2["Round 2<br/>User → Assistant"]
    R2 --> R3["Round 3<br/>Current leaf"]
    R2 -. "Fork at Round 2 (atEntryId)" .-> NewFile["New standalone .jsonl<br/>(original untouched)"]
    R1 -. "Edit & Resubmit (navigateTree)" .-> Alt["Sibling branch in same .jsonl<br/>(&lt; 1/2 &gt; switcher)"]
```

- **Per-round Fork** (at the bottom of every finished response and in the sidebar menu) calls `forkSessionOnDisk()` using Pi's `SessionManager.createBranchedSession()`. It writes a brand-new `.jsonl` session file up to that finished round, leaving the original conversation untouched.
- **Edit & Resubmit** (on user messages) calls `navigateTree()` inside the same session so you can explore sibling branches using the `< 1/2 >` switcher.

## External CLI Synchronization

Because the `pi` terminal CLI writes directly to the same `~/.pi/agent/sessions/*.jsonl` files without notifying Pretty Pi, each `LiveSession` tracks a `(mtimeMs, size)` disk watermark and watches its file while idle and viewed by a tab.

When another process appends to the `.jsonl` file:

1. Pretty Pi ignores its own writes using an internal write-depth guard (`internalWriteDepth`).
2. When a genuine external modification is detected, `reloadExternalSession()` immediately pushes a fast transcript snapshot to connected tabs.
3. In parallel, it reboots the idle `LiveSession` so extensions (such as todo widgets) re-hydrate from the updated transcript, then re-attaches all active SSE listeners seamlessly.

Read **[Streaming and Sync](streaming_and_sync.md)** next to see how live updates travel from `LiveSession` to every open browser tab.
