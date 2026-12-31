import { randomUUID } from "node:crypto";
import {
  initTheme,
  type ExtensionUIContext,
  type ExtensionUIDialogOptions,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  KeybindingsManager as TuiKeybindingsManager,
  TUI_KEYBINDINGS,
  type Component,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
} from "@earendil-works/pi-tui";
import type {
  ExtensionNotice,
  ExtensionUiRequest,
  ExtensionUiResponse,
  ExtensionWidgetItem,
} from "../shared/contracts.js";

const DEFAULT_COLUMNS = 92;
const DEFAULT_ROWS = 36;
const MIN_COLUMNS = 24;
const MAX_COLUMNS = 240;
const FRAME_DEBOUNCE_MS = 100;

function createHeadlessTui(
  requestRender: () => void,
  getColumns: () => number = () => DEFAULT_COLUMNS,
  getRows: () => number = () => DEFAULT_ROWS,
): TUI {
  let showHardwareCursor = false;
  const terminal = {
    get columns() {
      return getColumns();
    },
    get rows() {
      return getRows();
    },
    kittyProtocolActive: false,
    write: () => {},
  };
  const noHandover = () => {
    throw new Error("Pretty Pi renders extension UIs in the browser and has no raw terminal to hand over.");
  };
  return {
    terminal,
    requestRender,
    getShowHardwareCursor: () => showHardwareCursor,
    setShowHardwareCursor: (enabled: boolean) => {
      showHardwareCursor = enabled === true;
    },
    stop: noHandover,
    start: noHandover,
  } as unknown as TUI;
}

function getSafeTheme(): Theme {
  try {
    initTheme();
  } catch {
    // fallback below
  }
  const getFgAnsi = (color: string) => {
    switch (color) {
      case "accent":
        return "\x1b[36m";
      case "warning":
        return "\x1b[33m";
      case "error":
        return "\x1b[31m";
      case "success":
        return "\x1b[32m";
      case "muted":
      case "dim":
        return "\x1b[90m";
      default:
        return "\x1b[39m";
    }
  };
  return {
    fg: (color: string, text: string) => `${getFgAnsi(color)}${text}\x1b[39m`,
    bg: (_color: string, text: string) => text,
    bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
    italic: (text: string) => `\x1b[3m${text}\x1b[23m`,
    underline: (text: string) => `\x1b[4m${text}\x1b[24m`,
    strikethrough: (text: string) => `\x1b[9m${text}\x1b[29m`,
    inverse: (text: string) => `\x1b[7m${text}\x1b[27m`,
    getFgAnsi,
    getBgAnsi: () => "\x1b[49m",
  } as unknown as Theme;
}

const KEYBINDINGS = new TuiKeybindingsManager(TUI_KEYBINDINGS) as unknown as KeybindingsManager;

interface PendingDialog {
  request: ExtensionUiRequest;
  resolve: (response: ExtensionUiResponse) => void;
  cancel: () => void;
}

interface ActiveCustomUi {
  id: string;
  component: Component & { dispose?(): void };
  columns: number;
  rows: number;
  fullscreen: boolean;
  resolve: (value: unknown) => void;
  settled: boolean;
}

interface ActiveWidget {
  key: string;
  placement: "aboveEditor" | "belowEditor";
  component?: Component & { dispose?(): void };
  lines: string[];
}

export interface ExtensionUiHostCallbacks {
  isAlive(): boolean;
  hasSubscribers?(): boolean;
  onRequestOpened(request: ExtensionUiRequest): void;
  onRequestClosed(id: string): void;
  onNotice(notice: ExtensionNotice): void;
  onDisplaysChanged(displays: {
    widgets: ExtensionWidgetItem[];
    header: string[] | null;
  }): void;
}

export class ExtensionUiHost {
  private pendingDialogs = new Map<string, PendingDialog>();
  private activeCustoms = new Map<string, ActiveCustomUi>();
  private widgets = new Map<string, ActiveWidget>();
  private headerComponent: (Component & { dispose?(): void }) | null = null;
  private headerLines: string[] | null = null;
  private displayTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtyHeader = false;
  private dirtyWidgets = new Set<string>();
  private cancelGeneration = 0;
  private editorText = "";
  private toolsExpanded = false;
  private notices: ExtensionNotice[] = [];
  private disposed = false;
  private readonly theme: Theme;

  constructor(private readonly cb: ExtensionUiHostCallbacks) {
    this.theme = getSafeTheme();
  }

  hasBlockingRequest(): boolean {
    return this.pendingDialogs.size > 0 || this.activeCustoms.size > 0;
  }

  getActiveRequest(): ExtensionUiRequest | null {
    for (const custom of this.activeCustoms.values()) {
      if (!custom.settled) return this.renderCustomSnapshot(custom);
    }
    for (const pending of this.pendingDialogs.values()) {
      return pending.request;
    }
    return null;
  }

  getWidgets(): ExtensionWidgetItem[] {
    return Array.from(this.widgets.values(), (w) => ({
      key: w.key,
      lines: w.lines,
      placement: w.placement,
    }));
  }

  getHeader(): string[] | null {
    return this.headerLines;
  }

  getNotices(): ExtensionNotice[] {
    return [...this.notices];
  }

  pushNotice(message: string, level: "info" | "warning" | "error" = "info"): void {
    const notice: ExtensionNotice = {
      id: randomUUID(),
      message,
      level,
      timestamp: Date.now(),
    };
    this.notices.push(notice);
    if (this.notices.length > 30) this.notices.shift();
    this.cb.onNotice(notice);
  }

  resolveDialogResponse(response: ExtensionUiResponse): boolean {
    const pending = this.pendingDialogs.get(response.id);
    if (!pending) return false;
    pending.resolve(response);
    return true;
  }

  sendCustomInput(id: string, inputs: string[]): boolean {
    const custom = this.activeCustoms.get(id);
    if (!custom || custom.settled) return false;
    for (const data of inputs) {
      if (custom.settled) break;
      try {
        custom.component.handleInput?.(data);
      } catch (err) {
        this.pushNotice(
          `Extension UI input error: ${err instanceof Error ? err.message : String(err)}`,
          "error",
        );
      }
    }
    if (!custom.settled) this.emitCustomRender(custom);
    return true;
  }

  resizeCustom(id: string, columns: number, rows?: number): void {
    const custom = this.activeCustoms.get(id);
    if (!custom || custom.settled) return;
    const clampedCols = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.floor(columns)));
    const clampedRows =
      typeof rows === "number" && Number.isFinite(rows)
        ? Math.max(8, Math.min(120, Math.floor(rows)))
        : custom.rows;
    if (clampedCols === custom.columns && clampedRows === custom.rows) return;
    custom.columns = clampedCols;
    custom.rows = clampedRows;
    custom.component.invalidate?.();
    this.emitCustomRender(custom);
  }

  cancelAllBlocking(): void {
    this.cancelGeneration++;
    for (const pending of [...this.pendingDialogs.values()]) pending.cancel();
    for (const custom of [...this.activeCustoms.values()]) this.closeCustom(custom.id, undefined);
  }

  dispose(): void {
    this.disposed = true;
    if (this.displayTimer) clearTimeout(this.displayTimer);
    this.displayTimer = null;
    this.dirtyHeader = false;
    this.dirtyWidgets.clear();
    this.cancelAllBlocking();
    for (const w of this.widgets.values()) {
      try {
        w.component?.dispose?.();
      } catch {
        // ignore
      }
    }
    this.widgets.clear();
    try {
      this.headerComponent?.dispose?.();
    } catch {
      // ignore
    }
    this.headerComponent = null;
  }

  createContext(): ExtensionUIContext {
    return {
      select: async (title, options, opts) => {
        const res = await this.openDialog(
          (id, timeout, expiresAt) => ({ id, method: "select", title, options, timeout, expiresAt }),
          opts,
        );
        return "value" in res ? res.value : undefined;
      },
      confirm: async (title, message, opts) => {
        const res = await this.openDialog(
          (id, timeout, expiresAt) => ({ id, method: "confirm", title, message, timeout, expiresAt }),
          opts,
        );
        return "confirmed" in res ? res.confirmed : false;
      },
      input: async (title, placeholder, opts) => {
        const res = await this.openDialog(
          (id, timeout, expiresAt) => ({ id, method: "input", title, placeholder, timeout, expiresAt }),
          opts,
        );
        return "value" in res ? res.value : undefined;
      },
      editor: async (title, prefill) => {
        const res = await this.openDialog((id) => ({ id, method: "editor", title, prefill }));
        return "value" in res ? res.value : undefined;
      },
      notify: (message, type) => {
        this.pushNotice(message, type ?? "info");
      },
      onTerminalInput: () => () => {},
      // Terminal footer & status bar metadata are rendered natively in Pretty Pi's composer/context popover.
      setStatus: () => {},
      setFooter: () => {},
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: (key, content, options) => {
        // @juicesharp/rpiv-todo tracks a single module-level activeRenderSession across the
        // whole Node process, which breaks multi-session web servers. Pretty Pi renders
        // authoritative per-session todos directly from each session branch instead.
        if (key === "rpiv-todos") return;
        const prev = this.widgets.get(key);
        if (prev?.component) {
          try {
            prev.component.dispose?.();
          } catch {
            // ignore
          }
        }
        if (content === undefined) {
          this.widgets.delete(key);
          this.emitDisplays();
          return;
        }
        const placement = options?.placement ?? "aboveEditor";
        if (Array.isArray(content)) {
          this.widgets.set(key, { key, placement, lines: content.map(String) });
          this.emitDisplays();
          return;
        }
        if (typeof content === "function") {
          const entry: ActiveWidget = { key, placement, lines: [] };
          const tui = createHeadlessTui(() => {
            if (this.widgets.get(key) !== entry || !entry.component) return;
            this.scheduleDisplayRender({ widgetKey: key });
          });
          try {
            const comp = content(tui, this.theme);
            if (comp && typeof comp.render === "function") {
              entry.component = comp;
              const initial = comp.render(DEFAULT_COLUMNS);
              entry.lines = Array.isArray(initial) ? initial.map(String) : [];
              this.widgets.set(key, entry);
              this.emitDisplays();
            }
          } catch (err) {
            this.pushNotice(
              `Widget "${key}" failed: ${err instanceof Error ? err.message : String(err)}`,
              "error",
            );
          }
        }
      },
      setHeader: (factory) => {
        try {
          this.headerComponent?.dispose?.();
        } catch {
          // ignore
        }
        this.headerComponent = null;
        if (!factory) {
          this.headerLines = null;
          this.emitDisplays();
          return;
        }
        const tui = createHeadlessTui(() => this.scheduleDisplayRender({ header: true }));
        try {
          const comp = factory(tui, this.theme);
          if (comp && typeof comp.render === "function") {
            this.headerComponent = comp;
            this.renderHeader();
          }
        } catch (err) {
          this.pushNotice(
            `Extension header error: ${err instanceof Error ? err.message : String(err)}`,
            "error",
          );
        }
      },
      setTitle: () => {},
      custom: async <T,>(
        factory: (
          tui: TUI,
          theme: Theme,
          keybindings: KeybindingsManager,
          done: (result: T) => void,
        ) => (Component & { dispose?(): void }) | Promise<Component & { dispose?(): void }>,
        options?: {
          overlay?: boolean;
          overlayOptions?: OverlayOptions | (() => OverlayOptions);
          onHandle?: (handle: OverlayHandle) => void;
        },
      ): Promise<T> => {
        if (!this.cb.isAlive() || this.disposed) return undefined as T;
        const id = randomUUID();
        const rawOverlay =
          typeof options?.overlayOptions === "function"
            ? (options.overlayOptions as () => Record<string, unknown>)()
            : (options?.overlayOptions as Record<string, unknown> | undefined);
        const fullscreen = Boolean(
          options?.overlay &&
            rawOverlay &&
            rawOverlay.width === "100%" &&
            rawOverlay.maxHeight === "100%",
        );
        const requestedWidth =
          typeof rawOverlay?.width === "number" && Number.isFinite(rawOverlay.width)
            ? Math.max(40, Math.min(MAX_COLUMNS, Math.round(rawOverlay.width)))
            : DEFAULT_COLUMNS;

        let active: ActiveCustomUi | null = null;
        let resolveResult!: (value: T) => void;
        const resultPromise = new Promise<T>((resolve) => {
          resolveResult = resolve;
        });
        const done = (result: T) => this.closeCustom(id, result);
        const tui = createHeadlessTui(
          () => {
            if (active && !active.settled) this.emitCustomRender(active);
          },
          () => active?.columns ?? requestedWidth,
          () => active?.rows ?? DEFAULT_ROWS,
        );
        const gen = this.cancelGeneration;
        try {
          const component = await factory(tui, this.theme, KEYBINDINGS, done);
          if (
            !component ||
            typeof component.render !== "function" ||
            gen !== this.cancelGeneration ||
            !this.cb.isAlive() ||
            this.disposed
          ) {
            try {
              component?.dispose?.();
            } catch {
              // ignore
            }
            return undefined as T;
          }
          active = {
            id,
            component,
            columns: requestedWidth,
            rows: DEFAULT_ROWS,
            fullscreen,
            resolve: resolveResult as (v: unknown) => void,
            settled: false,
          };
          this.activeCustoms.set(id, active);
          options?.onHandle?.({
            hide: () => this.closeCustom(id, undefined),
            setHidden: (hidden: boolean) => {
              if (hidden) this.closeCustom(id, undefined);
            },
            isHidden: () => active?.settled ?? true,
            focus: () => {},
            unfocus: () => {},
            isFocused: () => !active?.settled,
            getBounds: () => ({
              row: 0,
              col: 0,
              width: active?.columns ?? requestedWidth,
              height: active?.rows ?? DEFAULT_ROWS,
            }),
          });
          this.emitCustomRender(active);
        } catch (err) {
          this.pushNotice(
            `Extension custom UI error: ${err instanceof Error ? err.message : String(err)}`,
            "error",
          );
          return undefined as T;
        }
        return resultPromise;
      },
      pasteToEditor: (text) => {
        this.editorText += text;
      },
      setEditorText: (text) => {
        this.editorText = text;
      },
      getEditorText: () => this.editorText,
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      theme: this.theme,
      getAllThemes: () => [],
      getTheme: () => this.theme,
      setTheme: () => ({ success: false, error: "Managed by Pretty Pi theme settings" }),
      getToolsExpanded: () => this.toolsExpanded,
      setToolsExpanded: (expanded) => {
        this.toolsExpanded = expanded;
      },
    };
  }

  private scheduleDisplayRender(target: { header?: boolean; widgetKey?: string }): void {
    if (this.disposed) return;
    if (this.cb.hasSubscribers && !this.cb.hasSubscribers()) return;
    if (target.header) this.dirtyHeader = true;
    if (target.widgetKey) this.dirtyWidgets.add(target.widgetKey);
    if (this.displayTimer) return;
    this.displayTimer = setTimeout(() => {
      this.displayTimer = null;
      if (this.disposed || !this.cb.isAlive()) return;
      if (this.cb.hasSubscribers && !this.cb.hasSubscribers()) {
        this.dirtyHeader = false;
        this.dirtyWidgets.clear();
        return;
      }
      let changed = false;
      if (this.dirtyHeader) {
        this.dirtyHeader = false;
        if (this.renderHeader(false)) changed = true;
      }
      if (this.dirtyWidgets.size > 0) {
        const keys = [...this.dirtyWidgets];
        this.dirtyWidgets.clear();
        for (const key of keys) {
          const entry = this.widgets.get(key);
          if (!entry?.component) continue;
          try {
            const rendered = entry.component.render(DEFAULT_COLUMNS);
            if (Array.isArray(rendered)) {
              const lines = rendered.map(String);
              if (!sameStringArray(entry.lines, lines)) {
                entry.lines = lines;
                changed = true;
              }
            }
          } catch {
            // ignore transient widget render errors
          }
        }
      }
      if (changed) this.emitDisplays();
    }, FRAME_DEBOUNCE_MS);
  }

  private renderHeader(emit = true): boolean {
    if (!this.headerComponent) return false;
    try {
      const next = this.headerComponent.render(DEFAULT_COLUMNS);
      if (Array.isArray(next)) {
        const lines = next.map(String);
        if (!sameStringArray(this.headerLines, lines)) {
          this.headerLines = lines;
          if (emit) this.emitDisplays();
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  private emitDisplays(): void {
    if (this.cb.hasSubscribers && !this.cb.hasSubscribers()) return;
    this.cb.onDisplaysChanged({
      widgets: this.getWidgets(),
      header: this.headerLines,
    });
  }

  private renderCustomSnapshot(custom: ActiveCustomUi): ExtensionUiRequest {
    let lines: string[];
    try {
      const rendered = custom.component.render(custom.columns);
      lines = Array.isArray(rendered) ? rendered.map(String) : [];
    } catch (err) {
      lines = [`Render error: ${err instanceof Error ? err.message : String(err)}`];
    }
    return {
      id: custom.id,
      method: "custom",
      lines,
      fullscreen: custom.fullscreen || undefined,
    };
  }

  private emitCustomRender(custom: ActiveCustomUi): void {
    if (custom.settled) return;
    this.cb.onRequestOpened(this.renderCustomSnapshot(custom));
  }

  private closeCustom(id: string, result: unknown): void {
    const custom = this.activeCustoms.get(id);
    if (!custom || custom.settled) return;
    custom.settled = true;
    this.activeCustoms.delete(id);
    try {
      custom.component.dispose?.();
    } catch {
      // ignore
    }
    this.cb.onRequestClosed(id);
    custom.resolve(result);
  }

  private openDialog(
    build: (id: string, timeout?: number, expiresAt?: number) => ExtensionUiRequest,
    opts?: ExtensionUIDialogOptions,
  ): Promise<ExtensionUiResponse> {
    if (!this.cb.isAlive() || this.disposed) {
      return Promise.resolve({ id: "", cancelled: true });
    }
    const id = randomUUID();
    const timeout =
      typeof opts?.timeout === "number" && Number.isFinite(opts.timeout) && opts.timeout > 0
        ? opts.timeout
        : undefined;
    const expiresAt = timeout ? Date.now() + timeout : undefined;
    const request = build(id, timeout, expiresAt);

    return new Promise<ExtensionUiResponse>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        opts?.signal?.removeEventListener("abort", onAbort);
        this.pendingDialogs.delete(id);
        this.cb.onRequestClosed(id);
      };
      const finish = (response: ExtensionUiResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(response);
      };
      const onAbort = () => finish({ id, cancelled: true });

      if (opts?.signal?.aborted) {
        resolve({ id, cancelled: true });
        return;
      }
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      if (timeout && timeout < 2 ** 31 - 1) {
        timer = setTimeout(() => finish({ id, cancelled: true }), timeout);
      }

      this.pendingDialogs.set(id, {
        request,
        resolve: finish,
        cancel: () => finish({ id, cancelled: true }),
      });
      this.cb.onRequestOpened(request);
    });
  }
}

function sameStringArray(a: string[] | null, b: string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
