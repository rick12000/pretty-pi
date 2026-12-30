# User Interface

Pretty Pi is designed as a quiet, single-column reading and writing surface without IDE clutter or terminal noise. Every region maps cleanly to a single component under `src/components/`.

## Spatial Layout

The viewport is split into two primary columns with no top header bar and no divider lines interrupting the reading flow:

```{mermaid}
flowchart LR
    subgraph Sidebar["Sidebar (272px, collapsible)"]
        Logo["Full Pretty Pi Logo"]
        NewCtrl["New Conversation | Workspace Folder"]
        Search["Search Conversations"]
        List["Project Groups & History"]
        SettingsBtn["Settings"]
        Logo --> NewCtrl --> Search --> List --> SettingsBtn
    end

    subgraph Main["Main Workspace (flex-1)"]
        direction TB
        Transcript["Transcript Column (768px max)<br/>Right-aligned user bubbles<br/>Flush-left assistant prose & cards"]
        Nav["Floating Round Indicators<br/>(left of scrollbar)"]
        Composer["Composer Dock (768px max)<br/>Attach · Model · Reasoning · Context · Timer · Stop / Split Send"]
        Transcript --- Nav
        Transcript --- Composer
    end

    Sidebar --- Main
```

The transcript column and the composer dock share the exact same `768px` max width and horizontal padding so user bubbles, assistant prose, tool cards, widgets, and the input box align edge-to-edge.

## Transcript and Progressive Disclosure

Messages appear in a unified keyed list so live streaming state transfers smoothly into settled history without remounting or snapping open panels shut:

- **Reasoning blocks** appear immediately on `thinking_start`, **collapsed by default**, with an integer-second elapsed counter (`1s`, `2s`, …) and character count.
- **Tool call cards** are **collapsed by default** with live elapsed timing while running, completion/error status icons, and inline diff rendering when a tool returns unified diff output.
- **Markdown, math, and code** render locally using `react-markdown`, `remark-gfm`, `remark-math` + KaTeX, and a trimmed `highlight.js/lib/core` grammar bundle.
- **Finished-round footer** sits beneath every completed round with **Copy**, **Fork**, and the persisted total round duration (`· 12s`).

## Round Navigator

A vertical series of subtle markers floats immediately to the left of the scrollbar, with one marker per user-initiated turn:

- Highlights the turn currently in view as you scroll.
- Shows a compact hover preview with turn number, timestamp, and prompt excerpt.
- Smoothly scrolls directly to that turn on click.

## Composer Controls

The composer dock keeps common controls accessible without crowding the screen:

- **Model selector** with live text filtering, Enter-to-select, and a **Favorites** section at the top controlled by clicking the star icon on the left of any model row.
- **Reasoning selector** dynamically showing only the thinking levels genuinely supported by the selected model (queried from Pi's `getSupportedThinkingLevels`).
- **Context hover popover** showing the context window utilization bar, exact used/max tokens, cumulative session tokens (`Sent`, `Generated`, `Cache`, `Total`), and a dedicated **Compact context** action.
- **Elapsed timer** displaying whole-second runtime right beside the Context pill while a run is active.
- **Smart Stop / Split Send button**: shows only **Stop** when running with an empty box; switches to the animated ice-blue **Send (`↑ | ▾`)** split button as soon as you type, with **Queue** / **Steer** options embedded in the dropdown.

## Settings

**Settings** stays intentionally minimal across two tabs:

- **General** — Theme (`dark` / `light` / `system`), default workspace directory, idle runtime cleanup, and maximum concurrent runs.
- **Pi Harness Details** — Read-only view of your Pi SDK version, agent directory, default/compaction models, local extensions, packages, skills, and saved workspace trust decisions (toggleable).

Continue to **[Extensions and Tools](extensions_and_tools.md)** to see how Pi's terminal-oriented extension API runs inside the browser.
