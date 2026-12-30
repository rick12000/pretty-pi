# Contracts and State

Pretty Pi stays small and predictable by keeping a single typed contract between server and browser and pushing all authoritative execution state into the backend.

## Shared Contracts (`shared/`)

Both `server/` and `src/` import directly from `shared/`:

- **`shared/contracts.ts`** defines every REST payload, model descriptor (including `supportedThinkingLevels`), display message block, runtime status, extension UI request/response, and SSE event union (`GlobalStreamEvent` and `SessionStreamEvent`).
- **`shared/streaming-reducer.ts`** provides `applyAssistantDelta()`, the single pure function that folds streaming `AssistantDeltaEvent` updates onto a `DisplayMessage` on both sides of the wire.

```{mermaid}
flowchart LR
    Shared["shared/<br/>contracts.ts<br/>streaming-reducer.ts"]
    Shared --> Server["server/<br/>LiveSession & HTTP Router"]
    Shared --> Client["src/<br/>api.ts & useWorkspaceSync.ts"]
```

Any change to an event shape or message field is caught simultaneously by both `tsconfig.json` and `tsconfig.server.json` during `npm run typecheck`.

## Client State Ownership

Frontend state lives in two focused hooks inside `src/hooks/useWorkspaceSync.ts`:

- **`useWorkspaceSync`** owns global workspace data: the session list, allowed local model catalog, default model, persisted UI settings, and recent workspace folders. It subscribes to `/api/events` and debounces bursty `sessions_changed` refreshes (`120ms`).
- **`useSessionSync`** owns the currently open conversation: transcript messages, live `streamingMessage`, active tools, queued prompts, pending extension UI requests, widgets, notices, `model`, `thinkingLevel`, and `contextUsage`.

To make conversation switching feel instant without risking stale state:

1. **LRU Detail Cache**: Up to 15 recently opened `SessionDetailResponse` objects are cached in memory. The cache is updated in place on `reloadTranscript`, SSE `snapshot`, `state_changed`, and local `applyModelState()`, and evicted immediately on delete.
2. **SSE-over-HTTP Guard**: If an SSE `snapshot` arrives before the slower initial `GET /api/sessions/:id` finishes, the HTTP response updates static metadata only and never overwrites live stream state.
3. **Draft vs. Active Isolation**: When `activeSessionId` is `null`, `useSessionSync` resets `model` and `thinkingLevel`, and `App.tsx` resolves model choices exclusively from draft state (`pendingModel` / `pendingThinking`). Leaving a historical chat never shadows model selection in a new conversation.

## Authoritative Model and Thinking Updates

When you change the model or reasoning level inside an active conversation, the UI calls `POST /api/sessions/:id/model` or `POST /api/sessions/:id/thinking`. Both endpoints return Pi's authoritative post-clamp `{ model, thinkingLevel }`. The active tab applies that response immediately via `applyModelState()`, while SSE `state_changed` propagates the change to any other open tabs.

Read **[Storage](storage.md)** next to see exactly which files live on disk and how Pretty Pi preserves native Pi data.
