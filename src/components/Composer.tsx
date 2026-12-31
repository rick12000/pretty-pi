import {
  ArrowDown,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  CornerDownRight,
  Eye,
  FileText,
  Folder,
  Globe,
  Layers,
  ListEnd,
  Lock,
  Minimize2,
  Paperclip,
  Search,
  ShieldCheck,
  Square,
  Star,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ArgumentCompletionItem,
  ContextUsageInfo,
  FileSuggestionItem,
  ImageAttachmentInput,
  LocalModelInfo,
  QueuedPromptItem,
  RunningSendBehavior,
  SessionRuntimeStatus,
  SlashCommandItem,
  ThinkingLevel,
} from "@shared/contracts";
import { isSafeRasterImageMimeType, THINKING_LEVELS } from "@shared/contracts";
import { api } from "../api";

const MAX_ATTACHMENTS = 16;
const MAX_SINGLE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 11 * 1024 * 1024; // leaves headroom for JSON/base64 inside 16MB server cap

function CapabilityPill({
  icon: Icon,
  label,
  disabled,
  locked,
  disabledLabel,
  enabledLabel,
  onToggle,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  disabled: boolean;
  locked: boolean;
  disabledLabel: string;
  enabledLabel: string;
  onToggle?: () => void;
}) {
  const strikeBar = disabled && (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute left-1/2 top-1/2 w-[125%] h-[1.5px] -translate-x-1/2 -translate-y-1/2 -rotate-[18deg] ${
        locked ? "bg-[var(--text-muted)]/80" : "bg-[var(--text-muted)]/85"
      }`}
    />
  );

  if (locked) {
    return (
      <span
        aria-label={disabled ? disabledLabel : enabledLabel}
        className={`relative overflow-hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border cursor-default select-none shrink-0 ${
          disabled
            ? "border-[var(--border-subtle)]/70 text-[var(--text-muted)] opacity-60"
            : "bg-[var(--accent-soft)]/80 border-[var(--accent)]/35 text-[var(--accent-btn-text)]/90"
        }`}
      >
        <Icon className="w-3 h-3 shrink-0" />
        <span>{label}</span>
        <Lock className="w-2.5 h-2.5 opacity-70 shrink-0" />
        {strikeBar}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onToggle?.()}
      aria-pressed={!disabled}
      aria-label={disabled ? disabledLabel : enabledLabel}
      className={`relative overflow-hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors shrink-0 ${
        disabled
          ? "border-[var(--border-subtle)] text-[var(--text-muted)] opacity-65 hover:opacity-90 hover:bg-[var(--bg-hover)]"
          : "bg-[var(--accent-soft)] border-[var(--accent)]/45 text-[var(--accent-btn-text)] hover:opacity-90"
      }`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{label}</span>
      {strikeBar}
    </button>
  );
}

export interface SessionTokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

interface Props {
  sessionId: string | null;
  draft: string;
  onDraftChange: (text: string) => void;
  models: LocalModelInfo[];
  favoriteModels: string[];
  currentModel: { provider: string; id: string } | null;
  onToggleFavoriteModel: (modelKey: string) => void;
  thinkingLevel: ThinkingLevel;
  contextUsage: ContextUsageInfo | null;
  sessionTokens: SessionTokenTotals;
  runtime: SessionRuntimeStatus;
  queuedPrompts: QueuedPromptItem[];
  webAccessControlAvailable: boolean;
  noWebAccess: boolean;
  onToggleNoWebAccess?: () => void;
  commandGateAvailable: boolean;
  noCommandGate: boolean;
  onToggleNoCommandGate?: () => void;
  defaultRunningBehavior: RunningSendBehavior;
  onChangeRunningBehavior?: (behavior: RunningSendBehavior) => void;
  disabled?: boolean;
  externalTextareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  onSend: (
    text: string,
    images: ImageAttachmentInput[],
    behavior: RunningSendBehavior,
  ) => Promise<void>;
  onStop: () => Promise<void>;
  onRemoveQueued: (queueId: string) => Promise<void>;
  onSelectModel: (provider: string, id: string) => Promise<void>;
  onSelectThinking: (level: ThinkingLevel) => Promise<void>;
  onCompact: () => Promise<void>;
}

function formatTokens(n: number | null): string {
  if (n === null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatRunElapsed(startedAt: number | null, now: number): string {
  if (!startedAt) return "";
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export function Composer({
  sessionId,
  draft,
  onDraftChange,
  models,
  favoriteModels,
  currentModel,
  onToggleFavoriteModel,
  thinkingLevel,
  contextUsage,
  sessionTokens,
  runtime,
  queuedPrompts,
  webAccessControlAvailable,
  noWebAccess,
  onToggleNoWebAccess,
  commandGateAvailable,
  noCommandGate,
  onToggleNoCommandGate,
  defaultRunningBehavior,
  onChangeRunningBehavior,
  disabled,
  externalTextareaRef,
  onSend,
  onStop,
  onRemoveQueued,
  onSelectModel,
  onSelectThinking,
  onCompact,
}: Props) {
  const [images, setImages] = useState<ImageAttachmentInput[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [behavior, setBehavior] = useState<RunningSendBehavior>(defaultRunningBehavior);
  const [sending, setSending] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());
  const sessionIdRef = useRef<string | null>(sessionId);
  sessionIdRef.current = sessionId;

  // Popovers
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState("");
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [contextPopoverPinned, setContextPopoverPinned] = useState(false);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const contextHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Slash commands, argument completions, and @ file references
  const [commands, setCommands] = useState<SlashCommandItem[]>([]);
  const [argCompletions, setArgCompletions] = useState<ArgumentCompletionItem[]>([]);
  const [fileSuggestions, setFileSuggestions] = useState<FileSuggestionItem[]>([]);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const [activeMenuIndex, setActiveMenuIndex] = useState(0);

  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalTextareaRef ?? internalTextareaRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const thinkingMenuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const sendMenuRef = useRef<HTMLDivElement | null>(null);

  const isRunning =
    runtime.state === "running" ||
    runtime.state === "awaiting_input" ||
    runtime.state === "compacting";

  // Sync default behavior when user changes it in settings
  useEffect(() => {
    setBehavior(defaultRunningBehavior);
  }, [defaultRunningBehavior]);

  // Live run clock
  useEffect(() => {
    if (!isRunning || !runtime.startedAt) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isRunning, runtime.startedAt]);

  // Clear transient attachments/notices when switching conversations
  useEffect(() => {
    setImages([]);
    setAttachmentNotice(null);
    setCommandMenuDismissed(false);
  }, [sessionId]);

  // Re-enable slash command menu whenever draft changes
  useEffect(() => {
    setCommandMenuDismissed(false);
  }, [draft]);

  // Load slash commands for the active session
  useEffect(() => {
    if (!sessionId) {
      setCommands([]);
      return;
    }
    let active = true;
    void api
      .getCommands(sessionId)
      .then((res) => {
        if (active) setCommands(res.commands);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [sessionId]);

  // Auto-expand multiline textarea synchronously before paint (zero 1-frame collapse jitter)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const prevTop = el.scrollTop;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    el.scrollTop = prevTop;
  }, [draft, textareaRef]);

  // Close popovers on outside click or Escape key
  useEffect(() => {
    const anyOpen = modelMenuOpen || thinkingMenuOpen || contextPopoverOpen || contextPopoverPinned || sendMenuOpen;
    if (!anyOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(target)) {
        setModelMenuOpen(false);
      }
      if (thinkingMenuOpen && thinkingMenuRef.current && !thinkingMenuRef.current.contains(target)) {
        setThinkingMenuOpen(false);
      }
      if (
        (contextPopoverOpen || contextPopoverPinned) &&
        contextMenuRef.current &&
        !contextMenuRef.current.contains(target)
      ) {
        setContextPopoverOpen(false);
        setContextPopoverPinned(false);
      }
      if (sendMenuOpen && sendMenuRef.current && !sendMenuRef.current.contains(target)) {
        setSendMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setModelMenuOpen(false);
      setThinkingMenuOpen(false);
      setContextPopoverOpen(false);
      setContextPopoverPinned(false);
      setSendMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [modelMenuOpen, thinkingMenuOpen, contextPopoverOpen, contextPopoverPinned, sendMenuOpen]);

  useEffect(() => {
    return () => {
      if (contextHoverTimerRef.current) clearTimeout(contextHoverTimerRef.current);
    };
  }, []);

  // Detect active autocomplete mode: `/command`, `/command arg`, or `@file`
  const slashMatch = useMemo(() => {
    if (!draft.startsWith("/")) return null;
    const firstSpace = draft.indexOf(" ");
    if (firstSpace === -1) {
      const query = draft.slice(1).toLowerCase();
      const filtered = commands.filter(
        (c) =>
          c.name.toLowerCase().includes(query) ||
          (c.description?.toLowerCase().includes(query) ?? false),
      );
      return { kind: "command" as const, query, items: filtered.slice(0, 12) };
    }
    const commandName = draft.slice(1, firstSpace);
    const prefix = draft.slice(firstSpace + 1);
    return { kind: "arg" as const, commandName, prefix };
  }, [draft, commands]);

  const atMatch = useMemo(() => {
    if (slashMatch) return null;
    const m = /(?:^|\s)@([^\s]*)$/.exec(draft);
    if (!m) return null;
    return { query: m[1], fullMatch: m[0] };
  }, [draft, slashMatch]);

  // Fetch extension argument completions when typing `/<ext-cmd> <arg>`
  useEffect(() => {
    if (!sessionId || !slashMatch || slashMatch.kind !== "arg") {
      setArgCompletions([]);
      return;
    }
    const cmd = commands.find((c) => c.name === slashMatch.commandName && c.source === "extension");
    if (!cmd) {
      setArgCompletions([]);
      return;
    }
    const timer = setTimeout(() => {
      void api
        .getCompletions(sessionId, slashMatch.commandName, slashMatch.prefix)
        .then((res) => {
          setArgCompletions(res.items);
          setActiveMenuIndex(0);
        })
        .catch(() => setArgCompletions([]));
    }, 100);
    return () => clearTimeout(timer);
  }, [sessionId, slashMatch, commands]);

  // Fetch workspace files when typing `@...`
  useEffect(() => {
    if (!sessionId || !atMatch) {
      setFileSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      void api
        .searchFiles(sessionId, atMatch.query)
        .then((res) => {
          setFileSuggestions(res.files);
          setActiveMenuIndex(0);
        })
        .catch(() => setFileSuggestions([]));
    }, 100);
    return () => clearTimeout(timer);
  }, [sessionId, atMatch]);

  const activeCompletionCount =
    slashMatch?.kind === "command"
      ? commandMenuDismissed
        ? 0
        : slashMatch.items.length
      : slashMatch?.kind === "arg"
        ? argCompletions.length
        : atMatch
          ? fileSuggestions.length
          : 0;

  useEffect(() => {
    setActiveMenuIndex(0);
  }, [activeCompletionCount]);

  const acceptCompletion = (index: number) => {
    if (slashMatch?.kind === "command") {
      const cmd = slashMatch.items[index];
      if (!cmd) return;
      onDraftChange(`/${cmd.name} `);
      textareaRef.current?.focus();
    } else if (slashMatch?.kind === "arg") {
      const item = argCompletions[index];
      if (!item) return;
      onDraftChange(`/${slashMatch.commandName} ${item.value}`);
      setArgCompletions([]);
      textareaRef.current?.focus();
    } else if (atMatch) {
      const file = fileSuggestions[index];
      if (!file) return;
      const prefix = draft.slice(0, draft.length - atMatch.query.length);
      onDraftChange(`${prefix}${file.relativePath} `);
      setFileSuggestions([]);
      textareaRef.current?.focus();
    }
  };

  const addImageFiles = useCallback(
    async (files: FileList | File[]) => {
      setAttachmentNotice(null);
      const next: ImageAttachmentInput[] = [];
      let totalBytes = images.reduce((sum, img) => sum + Math.floor((img.data.length * 3) / 4), 0);
      let skippedReason: string | null = null;

      for (const file of Array.from(files)) {
        if (!isSafeRasterImageMimeType(file.type)) {
          skippedReason = "Only PNG, JPEG, WebP, and GIF images are supported.";
          continue;
        }
        if (images.length + next.length >= MAX_ATTACHMENTS) {
          skippedReason = `Maximum ${MAX_ATTACHMENTS} image attachments per message.`;
          break;
        }
        if (file.size > MAX_SINGLE_IMAGE_BYTES) {
          skippedReason = `"${file.name}" exceeds the 10 MB image limit.`;
          continue;
        }
        if (totalBytes + file.size > MAX_TOTAL_IMAGE_BYTES) {
          skippedReason = "Combined attachments exceed the 16 MB upload limit.";
          break;
        }
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const result = String(reader.result || "");
            const comma = result.indexOf(",");
            resolve(comma >= 0 ? result.slice(comma + 1) : result);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        totalBytes += file.size;
        next.push({ data, mimeType: file.type, name: file.name });
      }
      if (next.length > 0) setImages((prev) => [...prev, ...next]);
      if (skippedReason) setAttachmentNotice(skippedReason);
    },
    [images],
  );

  const handleSubmit = async () => {
    if (disabled || sending) return;
    if (!draft.trim() && images.length === 0) return;
    const textToSend = draft;
    const imagesToSend = images;
    const originSessionId = sessionId;
    setSending(true);
    setAttachmentNotice(null);
    onDraftChange("");
    setImages([]);
    try {
      await onSend(textToSend, imagesToSend, behavior);
    } catch {
      // Restore draft only if the user is still on the originating session
      if (sessionIdRef.current === originSessionId) {
        onDraftChange(textToSend);
        setImages(imagesToSend);
      }
    } finally {
      setSending(false);
    }
  };

  const currentModelInfo = useMemo(
    () =>
      models.find(
        (m) => currentModel && m.provider === currentModel.provider && m.id === currentModel.id,
      ) ?? null,
    [models, currentModel],
  );

  const availableThinkingLevels = useMemo<readonly ThinkingLevel[]>(
    () =>
      currentModelInfo?.supportedThinkingLevels?.length
        ? currentModelInfo.supportedThinkingLevels
        : THINKING_LEVELS,
    [currentModelInfo],
  );

  const favoriteModelSet = useMemo(() => new Set(favoriteModels), [favoriteModels]);

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
    );
  }, [models, modelFilter]);

  const { favoritedModels, regularModels } = useMemo(() => {
    const favs: LocalModelInfo[] = [];
    const rest: LocalModelInfo[] = [];
    for (const m of filteredModels) {
      if (favoriteModelSet.has(`${m.provider}/${m.id}`)) favs.push(m);
      else rest.push(m);
    }
    return { favoritedModels: favs, regularModels: rest };
  }, [filteredModels, favoriteModelSet]);

  const hasInput = draft.trim().length > 0 || images.length > 0;
  const canSend = hasInput && !sending && !disabled;
  const showStopOnly = isRunning && !hasInput;

  return (
    <div className="w-full">
      {/* Pending Queued / Steered Messages Strip */}
      {queuedPrompts.length > 0 && (
        <div className="mb-2 space-y-1">
          {queuedPrompts.map((item) => {
            const isSteer = item.behavior === "steer";
            return (
              <div
                key={item.id}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                  isSteer
                    ? "bg-[var(--steer-soft)] border-[var(--steer)]/35"
                    : "bg-[var(--accent-soft)] border-[var(--accent)]/35"
                }`}
              >
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                    isSteer
                      ? "bg-[var(--steer)]/20 text-[var(--steer)]"
                      : "bg-[var(--accent)]/20 text-[var(--accent)]"
                  }`}
                >
                  {isSteer ? <Zap className="w-2.5 h-2.5" /> : <ListEnd className="w-2.5 h-2.5" />}
                  {isSteer ? "Steer" : "Queued"}
                </span>
                <span className="truncate flex-1 text-[var(--text-primary)]">{item.text}</span>
                {item.imageCount > 0 && (
                  <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                    +{item.imageCount} img
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void onRemoveQueued(item.id)}
                  aria-label="Remove pending message"
                  className="p-0.5 rounded hover:bg-black/15 text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Main Composer Card */}
      <div
        className={`relative rounded-2xl border bg-[var(--bg-surface)] transition-colors ${
          isRunning
            ? behavior === "steer"
              ? "border-[var(--steer)]/55 shadow-[0_0_0_1px_rgba(245,158,11,0.16)]"
              : "border-[var(--accent)]/45 shadow-[0_0_0_1px_rgba(108,140,255,0.14)]"
            : "border-[var(--border-strong)] focus-within:border-[var(--accent)]"
        }`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files?.length) {
            void addImageFiles(e.dataTransfer.files);
          }
        }}
      >
        {/* Slash / File Autocomplete Popover */}
        {activeCompletionCount > 0 && (
          <div
            className="absolute left-0 right-0 bottom-full mb-2 z-30 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] py-1.5 max-h-60 overflow-y-auto"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {slashMatch?.kind === "command" &&
              slashMatch.items.map((cmd, idx) => (
                <button
                  key={cmd.name}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    acceptCompletion(idx);
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-xs ${
                    idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-[var(--accent)]">/{cmd.name}</span>
                    {cmd.description && (
                      <span className="ml-2 text-[var(--text-secondary)] truncate">
                        {cmd.description}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] shrink-0">
                    {cmd.source}
                  </span>
                </button>
              ))}

            {slashMatch?.kind === "arg" &&
              argCompletions.map((item, idx) => (
                <button
                  key={`${item.value}-${idx}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    acceptCompletion(idx);
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-xs ${
                    idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="font-mono text-[var(--text-primary)]">{item.label}</span>
                  {item.description && (
                    <span className="text-[var(--text-muted)] truncate">{item.description}</span>
                  )}
                </button>
              ))}

            {atMatch &&
              fileSuggestions.map((file, idx) => (
                <button
                  key={file.path}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    acceptCompletion(idx);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs ${
                    idx === activeMenuIndex ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {file.isDir ? (
                    <Folder className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  )}
                  <span className="font-mono truncate text-[var(--text-primary)]">
                    {file.relativePath}
                  </span>
                </button>
              ))}
          </div>
        )}

        {/* Attached Image Thumbnails */}
        {(images.length > 0 || attachmentNotice) && (
          <div className="px-3.5 pt-3 space-y-1.5">
            {images.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {images.map((img, i) => (
                  <div key={i} className="relative group">
                    <img
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt={img.name || "Attachment"}
                      className="h-14 w-14 object-cover rounded-lg border border-[var(--border-subtle)]"
                    />
                    <button
                      type="button"
                      onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] flex items-center justify-center text-[var(--text-primary)]"
                      aria-label="Remove image"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {attachmentNotice && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--danger)]">
                <span>{attachmentNotice}</span>
                <button
                  type="button"
                  onClick={() => setAttachmentNotice(null)}
                  className="underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files && files.length > 0) {
              const hasImg = Array.from(files).some((f) => f.type.startsWith("image/"));
              if (hasImg) {
                e.preventDefault();
                void addImageFiles(files);
              }
            }
          }}
          onKeyDown={(e) => {
            if (activeCompletionCount > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveMenuIndex((i) => (i + 1) % activeCompletionCount);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveMenuIndex((i) => (i - 1 + activeCompletionCount) % activeCompletionCount);
                return;
              }
              if (e.key === "Tab") {
                e.preventDefault();
                acceptCompletion(activeMenuIndex);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                // If the user already typed an exact single slash command (e.g. "/compact"),
                // submit it immediately on Enter instead of forcing a second Enter press.
                const isExactSingleCommand =
                  slashMatch?.kind === "command" &&
                  slashMatch.items.length === 1 &&
                  slashMatch.items[0].name.toLowerCase() === slashMatch.query;
                if (!isExactSingleCommand) {
                  e.preventDefault();
                  acceptCompletion(activeMenuIndex);
                  return;
                }
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setCommandMenuDismissed(true);
                setArgCompletions([]);
                setFileSuggestions([]);
                return;
              }
            }

            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={
            isRunning
              ? behavior === "steer"
                ? "Steer active run at next interruption point..."
                : "Queue follow-up instruction for after current run..."
              : "Ask anything… (/ for commands, @ for files, ! for shell)"
          }
          className="w-full resize-none bg-transparent px-3.5 pt-3.5 pb-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none max-h-[220px] leading-relaxed"
        />

        {/* Bottom Controls Bar */}
        <div className="px-3.5 pb-2.5 pt-1 min-h-[42px] flex items-center justify-between gap-2">
          {/* Left Controls: Attach, Model, Thinking, Context (no overflow clipping so popovers float freely) */}
          <div className="flex items-center gap-1.5 min-w-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void addImageFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach image"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            {/* Local Model Selector */}
            <div ref={modelMenuRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => {
                  setModelMenuOpen((v) => !v);
                  setThinkingMenuOpen(false);
                  setContextPopoverOpen(false);
                  setContextPopoverPinned(false);
                  setSendMenuOpen(false);
                  setModelFilter("");
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors max-w-[190px]"
              >
                <span className="truncate font-mono text-[11.5px]">
                  {currentModel?.id || "Select model"}
                </span>
                {currentModelInfo?.vision && (
                  <Eye className="w-3 h-3 text-[var(--accent)] shrink-0" aria-label="Vision model" />
                )}
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              </button>

              {modelMenuOpen && (
                <div
                  className="absolute left-0 bottom-full mb-2 z-50 w-72 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] overflow-hidden"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <div className="p-2 border-b border-[var(--border-subtle)]">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        autoFocus
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const top = favoritedModels[0] ?? regularModels[0];
                            if (top) {
                              e.preventDefault();
                              setModelMenuOpen(false);
                              void onSelectModel(top.provider, top.id);
                            }
                          }
                        }}
                        placeholder="Filter local Llama models..."
                        className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                  </div>
                  <div className="max-h-72 overflow-y-auto p-1">
                    {(() => {
                      const renderModelRow = (m: LocalModelInfo, isFav: boolean) => {
                        const key = `${m.provider}/${m.id}`;
                        const selected =
                          currentModel?.provider === m.provider && currentModel?.id === m.id;
                        return (
                          <div
                            key={key}
                            className={`flex items-center gap-1 rounded-lg transition-colors ${
                              selected
                                ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleFavoriteModel(key);
                              }}
                              aria-label={`${isFav ? "Remove" : "Add"} ${m.id} ${isFav ? "from" : "to"} favorites`}
                              className={`pl-2 pr-1 py-1.5 transition-colors shrink-0 ${
                                isFav
                                  ? "text-[var(--steer)] hover:opacity-80"
                                  : "text-[var(--text-muted)]/55 hover:text-[var(--steer)]"
                              }`}
                            >
                              <Star className={`w-3.5 h-3.5 ${isFav ? "fill-current" : ""}`} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setModelMenuOpen(false);
                                void onSelectModel(m.provider, m.id);
                              }}
                              className="flex-1 min-w-0 flex items-center justify-between gap-2 pr-2.5 py-1.5 text-left text-xs"
                            >
                              <span className="font-mono text-[11.5px] font-medium truncate">
                                {m.id}
                              </span>
                              <span className="flex items-center gap-1.5 shrink-0 text-[10px] text-[var(--text-muted)]">
                                {m.vision && <Eye className="w-3 h-3 text-[var(--accent)]" />}
                                {m.reasoning && <Brain className="w-3 h-3" />}
                                <span className="font-mono">
                                  {Math.round(m.contextWindow / 1024)}k
                                </span>
                              </span>
                            </button>
                          </div>
                        );
                      };

                      return (
                        <>
                          {favoritedModels.length > 0 && (
                            <>
                              <div className="px-2 pt-1 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                                Favorites
                              </div>
                              {favoritedModels.map((m) => renderModelRow(m, true))}
                            </>
                          )}
                          {favoritedModels.length > 0 && regularModels.length > 0 && (
                            <>
                              <div className="my-1.5 border-t border-[var(--border-subtle)]" />
                              <div className="px-2 pt-0.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                                All Models
                              </div>
                            </>
                          )}
                          {regularModels.map((m) => renderModelRow(m, false))}
                          {filteredModels.length === 0 && (
                            <div className="py-4 text-center text-xs text-[var(--text-muted)]">
                              No matching local models
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

            {/* Reasoning Level Selector */}
            <div ref={thinkingMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  setThinkingMenuOpen((v) => !v);
                  setModelMenuOpen(false);
                  setContextPopoverOpen(false);
                  setContextPopoverPinned(false);
                  setSendMenuOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors"
              >
                <Brain className="w-3 h-3 text-[var(--accent)]" />
                <span className="capitalize text-[11.5px]">{thinkingLevel}</span>
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
              </button>

              {thinkingMenuOpen && (
                <div
                  className="absolute left-0 bottom-full mb-2 z-50 w-36 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-1"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  {availableThinkingLevels.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => {
                        setThinkingMenuOpen(false);
                        void onSelectThinking(lvl);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs capitalize transition-colors ${
                        thinkingLevel === lvl
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span>{lvl}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Web Access / Subagents Control (optional — only rendered when withdrawable packages exist) */}
            {webAccessControlAvailable && (
              <CapabilityPill
                icon={Globe}
                label="Web"
                disabled={noWebAccess}
                locked={Boolean(sessionId)}
                disabledLabel={
                  sessionId
                    ? "Web tools disabled and locked for this conversation"
                    : "Web tools disabled for new chat (click to enable)"
                }
                enabledLabel={
                  sessionId
                    ? "Web tools enabled and locked for this conversation"
                    : "Web tools enabled for new chat (click to disable)"
                }
                onToggle={onToggleNoWebAccess}
              />
            )}

            {/* Command Gate Control (optional — only rendered when command-gate extension exists) */}
            {commandGateAvailable && (
              <CapabilityPill
                icon={ShieldCheck}
                label="Gate"
                disabled={noCommandGate}
                locked={Boolean(sessionId)}
                disabledLabel={
                  sessionId
                    ? "Command gate disabled and locked for this conversation"
                    : "Command gate disabled for new chat (click to enable)"
                }
                enabledLabel={
                  sessionId
                    ? "Command gate enabled and locked for this conversation"
                    : "Command gate enabled for new chat (click to disable)"
                }
                onToggle={onToggleNoCommandGate}
              />
            )}

            {/* Context Usage & Session Token Details Hover Popover */}
            {(contextUsage || sessionTokens.total > 0) && (() => {
              const ctxTokens = contextUsage?.tokens ?? null;
              const ctxWindow =
                contextUsage?.contextWindow ?? currentModelInfo?.contextWindow ?? 0;
              const ctxPercent =
                contextUsage?.percent ??
                (ctxTokens !== null && ctxWindow > 0 ? (ctxTokens / ctxWindow) * 100 : null);
              const clampedPercent =
                ctxPercent !== null ? Math.min(100, Math.max(0, ctxPercent)) : 0;
              const barColor =
                clampedPercent >= 90
                  ? "bg-[var(--danger)]"
                  : clampedPercent >= 75
                    ? "bg-[var(--steer)]"
                    : "bg-[var(--accent)]";
              const isOpen = contextPopoverOpen || contextPopoverPinned;

              return (
                <div
                  ref={contextMenuRef}
                  className="relative shrink-0"
                  onMouseEnter={() => {
                    if (contextHoverTimerRef.current) {
                      clearTimeout(contextHoverTimerRef.current);
                      contextHoverTimerRef.current = null;
                    }
                    setContextPopoverOpen(true);
                  }}
                  onMouseLeave={() => {
                    if (contextPopoverPinned) return;
                    contextHoverTimerRef.current = setTimeout(() => {
                      setContextPopoverOpen(false);
                    }, 140);
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setModelMenuOpen(false);
                      setThinkingMenuOpen(false);
                      setSendMenuOpen(false);
                      const next = !contextPopoverPinned;
                      setContextPopoverPinned(next);
                      setContextPopoverOpen(next);
                    }}
                    aria-expanded={isOpen}
                    aria-label="Context and token usage details"
                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                      isOpen
                        ? "bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-strong)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border-transparent"
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    <span>
                      {ctxPercent !== null
                        ? `${Math.round(ctxPercent)}%`
                        : formatTokens(ctxTokens ?? sessionTokens.total)}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="absolute left-0 bottom-full pb-2 z-50">
                      <div
                        className="w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-3 text-xs"
                        style={{ boxShadow: "var(--shadow-popover)" }}
                      >
                        {/* Context Window Bar */}
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-medium text-[var(--text-primary)]">
                            Context window
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                            {ctxPercent !== null ? `${ctxPercent.toFixed(1)}%` : "—"}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--bg-hover)] overflow-hidden mb-1.5">
                          <div
                            className={`h-full rounded-full transition-all ${barColor}`}
                            style={{ width: `${clampedPercent}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          <span>
                            {ctxTokens !== null ? ctxTokens.toLocaleString() : "0"} used
                          </span>
                          <span>
                            {ctxWindow > 0 ? `${ctxWindow.toLocaleString()} max` : "—"}
                          </span>
                        </div>

                        {/* Cumulative Session Token Breakdown */}
                        <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-1">
                          <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)] mb-1">
                            Session tokens
                          </div>
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                              <ArrowUp className="w-3 h-3 text-[var(--text-muted)]" />
                              Sent (input)
                            </span>
                            <span className="font-mono tabular-nums text-[var(--text-primary)]">
                              {sessionTokens.input.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                              <ArrowDown className="w-3 h-3 text-[var(--text-muted)]" />
                              Generated (output)
                            </span>
                            <span className="font-mono tabular-nums text-[var(--text-primary)]">
                              {sessionTokens.output.toLocaleString()}
                            </span>
                          </div>
                          {sessionTokens.cacheRead > 0 && (
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[var(--text-secondary)]">Cache read</span>
                              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                {sessionTokens.cacheRead.toLocaleString()}
                              </span>
                            </div>
                          )}
                          {sessionTokens.cacheWrite > 0 && (
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[var(--text-secondary)]">Cache write</span>
                              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                {sessionTokens.cacheWrite.toLocaleString()}
                              </span>
                            </div>
                          )}
                          <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--border-subtle)]/60">
                            <span className="font-medium text-[var(--text-secondary)]">Total</span>
                            <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                              {sessionTokens.total.toLocaleString()}
                            </span>
                          </div>
                        </div>

                        {/* Dedicated Compact Action */}
                        <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)]">
                          <button
                            type="button"
                            disabled={isRunning || !sessionId}
                            onClick={() => {
                              setContextPopoverOpen(false);
                              setContextPopoverPinned(false);
                              void onCompact();
                            }}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                          >
                            <Minimize2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Compact context</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Run Elapsed Counter (timer only, no staging text) */}
            {isRunning && runtime.startedAt && (
              <span className="inline-flex items-center px-1.5 py-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                {formatRunElapsed(runtime.startedAt, nowTick)}
              </span>
            )}
          </div>

          {/* Right Controls: Stop-only when running & empty, otherwise Split Send Button (with embedded Queue/Steer selector) */}
          <div className="flex items-center gap-2 ml-auto shrink-0">
            {showStopOnly ? (
              <button
                type="button"
                onClick={() => void onStop()}
                aria-label="Stop execution"
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/40 text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <div ref={sendMenuRef} className="relative">
                <div
                  className={`inline-flex items-stretch h-8 rounded-lg transition-all ${
                    isRunning && behavior === "steer"
                      ? "bg-[var(--steer)] text-white"
                      : canSend
                        ? "pi-ice-send"
                        : "pi-ice-surface border pi-ice-border"
                  }`}
                >
                  <button
                    type="button"
                    disabled={!canSend}
                    onClick={() => void handleSubmit()}
                    aria-label={
                      isRunning
                        ? behavior === "steer"
                          ? "Steer active run"
                          : "Queue message"
                        : "Send message"
                    }
                    className={`inline-flex items-center justify-center pl-2.5 pr-2 rounded-l-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                      isRunning && behavior === "steer"
                        ? "hover:bg-black/10"
                        : canSend
                          ? "hover:bg-white/10"
                          : ""
                    }`}
                  >
                    <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                  </button>

                  <span
                    className={`w-px my-1.5 ${
                      canSend || (isRunning && behavior === "steer")
                        ? "bg-white/30"
                        : "pi-ice-divider"
                    }`}
                    aria-hidden="true"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setSendMenuOpen((v) => !v);
                      setModelMenuOpen(false);
                      setThinkingMenuOpen(false);
                      setContextPopoverOpen(false);
                      setContextPopoverPinned(false);
                    }}
                    aria-label="Send options"
                    aria-expanded={sendMenuOpen}
                    className={`inline-flex items-center justify-center px-1.5 rounded-r-lg transition-colors ${
                      isRunning && behavior === "steer"
                        ? "hover:bg-black/10"
                        : "hover:bg-white/15"
                    }`}
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>

                {sendMenuOpen && (
                  <div
                    className="absolute right-0 bottom-full mb-2 z-50 w-56 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-1.5 text-xs"
                    style={{ boxShadow: "var(--shadow-popover)" }}
                  >
                    <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      While agent is running
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setBehavior("queue");
                        onChangeRunningBehavior?.("queue");
                        setSendMenuOpen(false);
                      }}
                      className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                        behavior === "queue"
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <CornerDownRight className="w-3.5 h-3.5 mt-0.5 text-[var(--accent)] shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium leading-tight">Queue</div>
                        <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                          Send after current run finishes
                        </div>
                      </div>
                      {behavior === "queue" && (
                        <Check className="w-3.5 h-3.5 mt-0.5 text-[var(--accent)] shrink-0" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setBehavior("steer");
                        onChangeRunningBehavior?.("steer");
                        setSendMenuOpen(false);
                      }}
                      className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-left transition-colors mt-0.5 ${
                        behavior === "steer"
                          ? "bg-[var(--steer-soft)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Zap className="w-3.5 h-3.5 mt-0.5 text-[var(--steer)] shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium leading-tight">Steer</div>
                        <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                          Redirect at next interruption point
                        </div>
                      </div>
                      {behavior === "steer" && (
                        <Check className="w-3.5 h-3.5 mt-0.5 text-[var(--steer)] shrink-0" />
                      )}
                    </button>

                    {isRunning && (
                      <>
                        <div className="my-1.5 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setSendMenuOpen(false);
                            void onStop();
                          }}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors"
                        >
                          <Square className="w-3 h-3 fill-current shrink-0" />
                          <span className="font-medium">Stop execution</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
