# Extensions and Tools

Extensions written for the Pi CLI expect a terminal UI (`mode: "tui"`). Rather than inventing a parallel web-only plugin API, Pretty Pi implements a headless TUI host (`server/extension-ui-host.ts`) that satisfies Pi's native `ExtensionUIContext` contract and projects its output to the browser.

## The Headless TUI Bridge

When a `LiveSession` binds extensions, it passes `mode: "tui"` and a UI context backed by `ExtensionUiHost`:

```{mermaid}
flowchart LR
    Ext["Pi Extension<br/>(command-gate, rpiv-todo, etc.)"] -->|"ctx.ui.*"| Host["ExtensionUiHost<br/>(Headless TUI + Theme)"]
    Host -->|"SSE extension_ui_request / widgets / notice"| UI["ExtensionInterface.tsx<br/>Dialogs · Widgets · ANSI Panels"]
    UI -->|"POST /ui/response · /ui/input · /ui/resize"| Host
    Host -->|"Resolve promise / handleInput()"| Ext
```

Because extensions see the standard Pi UI surface, existing local extensions and packages work without modification:

- **Blocking dialogs** (`select`, `confirm`, `input`, `editor`) render as clean interactive panels above the composer and resolve the extension's awaited promise with timeout and abort support.
- **Custom TUI components** (`ctx.ui.custom()`) receive a headless `TUI` object with dynamic column/row sizing. Rendered ANSI lines display in the browser via `AnsiView`, while keyboard presses (`Enter`, arrows, `Esc`, letters) forward directly back to `component.handleInput()`.
- **Widgets** (`ctx.ui.setWidget()`) render above or below the composer, keeping live checklists and trackers visible throughout a run.
- **Notifications** (`ctx.ui.notify()`) surface as dismissible toast notices in the top-right corner.

Terminal-only footer and status-bar hooks (`setFooter`, `setStatus`) are accepted as safe compatibility no-ops because Pretty Pi renders model, reasoning, context, and run duration natively inside the composer and round footer.

## Slash Commands, Arguments, and File Mentions

The composer queries the live Pi session for autocomplete metadata:

- **`/` commands** come from built-in actions (`/compact`), registered extension commands, prompt templates, and skills (`skill:<name>`).
- **Command arguments** call `cmd.getArgumentCompletions(prefix)` on registered extension commands once a space is typed after the command name.
- **`@` file mentions** run `searchWorkspaceFiles()` inside the session's canonical working directory, ignoring heavy build/dependency folders (`.git`, `node_modules`, `dist`, `.venv`) and enforcing root containment.
- **`!` / `!!` shell shortcuts** execute directly via `session.executeBash()` when idle and append the command output card into the transcript.

Next, move into **Foundations** starting with **[Contracts and State](../foundations/contracts_and_state.md)** to see how types and client state stay aligned across the app.
