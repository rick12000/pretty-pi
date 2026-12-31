import {
  ArrowDown,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  GitBranch,
  GitFork,
  Layers,
  Pencil,
  Terminal,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ActiveToolExecution, DisplayMessage } from "@shared/contracts";
import { extractTextFromRawContent, isSafeRasterImageMimeType } from "@shared/contracts";
import logoIcon from "../assets/logo-icon.png";
import logoIconDark from "../assets/logo-icon-dark.png";
import { AnsiView } from "./AnsiView";
import { ConversationNavigator } from "./ConversationNavigator";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { ToolCallCard } from "./ToolCallCard";

export interface TurnAnchor {
  turnIndex: number;
  messageId: string;
  preview: string;
  timestamp: number;
}

interface Props {
  sessionId: string | null;
  ephemeral?: boolean;
  messages: DisplayMessage[];
  streamingMessage: DisplayMessage | null;
  activeTools: ActiveToolExecution[];
  isRunning: boolean;
  isCompacting?: boolean;
  loading?: boolean;
  extensionHeader: string[] | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  turnElementMapRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
  onEditMessage: (message: DisplayMessage) => void;
  onForkFromMessage: (message: DisplayMessage) => void;
  onForkAtResponse: (message: DisplayMessage) => void;
  onSwitchBranch: (leafId: string) => void;
}

const ThinkingBlock = memo(function ThinkingBlock({
  thinking,
  streaming,
}: {
  thinking: string;
  streaming: boolean;
}) {
  // Reasoning blocks collapsed by default and expandable at any time (streaming or finished)
  const [expanded, setExpanded] = useState(false);
  const startedAtRef = useRef<number>(Date.now());
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!streaming) return;
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [streaming]);

  return (
    <div className="my-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/50 transition-colors"
      >
        <ChevronRight
          className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 transition-transform duration-150 ${
            expanded ? "rotate-90" : ""
          }`}
        />
        <Brain
          className={`w-3.5 h-3.5 shrink-0 text-[var(--accent)] ${
            streaming ? "animate-pulse-dot" : ""
          }`}
        />
        <span className="font-medium tabular-nums">
          {streaming
            ? `Reasoning…${elapsedSec >= 1 ? ` ${elapsedSec}s` : ""}`
            : "Reasoning"}
        </span>
        <span className="text-[11px] text-[var(--text-muted)] ml-auto font-mono">
          {thinking.length > 0
            ? `${thinking.length.toLocaleString()} chars`
            : streaming
              ? "starting…"
              : ""}
        </span>
      </button>
      {expanded && (
        <div className="px-3 py-2.5 border-t border-[var(--border-subtle)] text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words bg-[var(--bg-code)]/55 max-h-96 overflow-y-auto">
          {thinking || (streaming ? "Thinking…" : "")}
        </div>
      )}
    </div>
  );
});

function safeDataImageUrl(img: { url?: string; data?: string; mimeType: string }): string {
  if (img.url && /^\/|^blob:|^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(img.url)) {
    return img.url;
  }
  if (img.data && isSafeRasterImageMimeType(img.mimeType)) {
    return `data:${img.mimeType};base64,${img.data}`;
  }
  return "";
}

function extractPlainText(msg: DisplayMessage): string {
  return extractTextFromRawContent(msg.content);
}

function CopyIconButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {});
      }}
      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
    >
      {copied ? (
        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
      ) : (
        <Copy className="w-3.5 h-3.5" />
      )}
    </button>
  );
}

const UserMessageRow = memo(function UserMessageRow({
  msg,
  isRunning,
  ephemeral,
  onRegisterEl,
  onOpenLightbox,
  onEditMessage,
  onForkFromMessage,
  onSwitchBranch,
}: {
  msg: DisplayMessage;
  isRunning: boolean;
  ephemeral: boolean;
  onRegisterEl: (id: string, el: HTMLDivElement | null) => void;
  onOpenLightbox: (src: string) => void;
  onEditMessage: (msg: DisplayMessage) => void;
  onForkFromMessage: (msg: DisplayMessage) => void;
  onSwitchBranch: (leafId: string) => void;
}) {
  const text = extractPlainText(msg);
  const images = msg.content.filter(
    (b): b is { type: "image"; data?: string; mimeType: string; url?: string } =>
      b.type === "image",
  );
  const isOptimistic = msg.id.startsWith("optimistic-");

  return (
    <div
      ref={(el) => onRegisterEl(msg.id, el)}
      data-turn-id={msg.id}
      className="group pt-5 pb-1.5 flex flex-col items-end"
    >
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-4 py-2.5">
        {text && (
          <div className="text-[14.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-primary)]">
            {text}
          </div>
        )}
        {images.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            {images.map((img, i) => {
              const src = safeDataImageUrl(img);
              if (!src) return null;
              return (
                <img
                  key={i}
                  src={src}
                  alt="Attached"
                  onClick={() => onOpenLightbox(src)}
                  className="max-h-48 rounded-lg border border-[var(--border-subtle)] cursor-zoom-in"
                />
              );
            })}
          </div>
        )}
      </div>

      {/* User turn footer: branch switcher + right-aligned actions */}
      <div className="mt-1 w-full flex items-center justify-end gap-2 min-h-[24px]">
        {msg.siblingBranches && msg.siblingBranches.total > 1 && (
          <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[11px] text-[var(--text-secondary)]">
            <button
              type="button"
              disabled={isRunning || msg.siblingBranches.index <= 0}
              onClick={() =>
                onSwitchBranch(
                  msg.siblingBranches!.branchLeafIds[msg.siblingBranches!.index - 1],
                )
              }
              className="p-0.5 hover:text-[var(--text-primary)] disabled:opacity-30"
              aria-label="Previous branch"
            >
              <ChevronLeft className="w-3 h-3" />
            </button>
            <span className="font-mono px-1 tabular-nums">
              {msg.siblingBranches.index + 1}/{msg.siblingBranches.total}
            </span>
            <button
              type="button"
              disabled={
                isRunning || msg.siblingBranches.index >= msg.siblingBranches.total - 1
              }
              onClick={() =>
                onSwitchBranch(
                  msg.siblingBranches!.branchLeafIds[msg.siblingBranches!.index + 1],
                )
              }
              className="p-0.5 hover:text-[var(--text-primary)] disabled:opacity-30"
              aria-label="Next branch"
            >
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {!isOptimistic && (
          <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5">
            {text && <CopyIconButton text={text} label="Copy message" />}
            {!isRunning && (
              <button
                type="button"
                onClick={() => onEditMessage(msg)}
                aria-label="Edit and resubmit"
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            {!ephemeral && (
              <button
                type="button"
                onClick={() => onForkFromMessage(msg)}
                aria-label="Fork into a new conversation from here"
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <GitFork className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function formatRoundDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

const AssistantMessageRow = memo(function AssistantMessageRow({
  msg,
  isLive,
  sessionRunning,
  ephemeral,
  roundEndCopyText,
  roundDurationMs,
  showRoundFooter,
  toolResultsById,
  activeToolsById,
  onOpenLightbox,
  onForkAtResponse,
}: {
  msg: DisplayMessage;
  isLive: boolean;
  sessionRunning: boolean;
  ephemeral: boolean;
  roundEndCopyText?: string;
  roundDurationMs?: number;
  showRoundFooter: boolean;
  toolResultsById: ReadonlyMap<string, DisplayMessage>;
  activeToolsById: ReadonlyMap<string, ActiveToolExecution>;
  onOpenLightbox: (src: string) => void;
  onForkAtResponse: (msg: DisplayMessage) => void;
}) {
  const isAborted = msg.stopReason === "aborted";
  const isError = msg.stopReason === "error" && Boolean(msg.errorMessage);
  const hasContent = msg.content.length > 0 || isError || isAborted;
  if (!hasContent && !isLive) return null;

  return (
    <div className="py-1.5">
      <div className="space-y-2.5">
        {msg.content.map((block, idx) => {
          if (block.type === "thinking") {
            const isBlockStreaming = isLive && idx === msg.content.length - 1;
            // Always show the collapsed reasoning bucket while streaming (even before
            // the first character arrives on thinking_start); once settled, hide empty blocks.
            if (!isBlockStreaming && !block.thinking.trim()) return null;
            return (
              <ThinkingBlock
                key={`think-${idx}`}
                thinking={block.thinking}
                streaming={isBlockStreaming}
              />
            );
          }
          if (block.type === "text") {
            if (!block.text.trim()) return null;
            return <MarkdownRenderer key={`text-${idx}`} content={block.text} />;
          }
          if (block.type === "toolCall") {
            return (
              <ToolCallCard
                key={`tc-${idx}`}
                toolCallId={block.toolCallId}
                toolName={block.toolName}
                input={block.input}
                rawInput={block.rawInput}
                result={toolResultsById.get(block.toolCallId)}
                active={activeToolsById.get(block.toolCallId)}
                sessionRunning={sessionRunning}
              />
            );
          }
          if (block.type === "image") {
            const src = safeDataImageUrl(block);
            if (!src) return null;
            return (
              <img
                key={`img-${idx}`}
                src={src}
                alt="Attachment"
                onClick={() => onOpenLightbox(src)}
                className="max-h-72 rounded-lg border border-[var(--border-subtle)] cursor-zoom-in"
              />
            );
          }
          return null;
        })}

        {isAborted && (
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-muted)]">
            <span>Stopped</span>
          </div>
        )}

        {isError && (
          <div className="rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
            {msg.errorMessage}
          </div>
        )}
      </div>

      {/* Per-round finished response actions (always visible at the end of every finished agent round) */}
      {showRoundFooter && (
        <div className="mt-2 pt-1 flex items-center gap-1 text-[var(--text-muted)]">
          {roundEndCopyText && <CopyIconButton text={roundEndCopyText} label="Copy response" />}
          {!ephemeral && (
            <button
              type="button"
              onClick={() => onForkAtResponse(msg)}
              aria-label="Fork into a new conversation from this response"
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <GitFork className="w-3.5 h-3.5" />
              <span>Fork</span>
            </button>
          )}
          {typeof roundDurationMs === "number" && roundDurationMs >= 0 && (
            <>
              <span className="text-[11px] opacity-60 px-0.5" aria-hidden="true">
                ·
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                {formatRoundDuration(roundDurationMs)}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
});

export const TranscriptView = memo(function TranscriptView({
  sessionId,
  ephemeral = false,
  messages,
  streamingMessage,
  activeTools,
  isRunning,
  isCompacting = false,
  loading = false,
  extensionHeader,
  scrollContainerRef,
  turnElementMapRef,
  onEditMessage,
  onForkFromMessage,
  onForkAtResponse,
  onSwitchBranch,
}: Props) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!lightboxSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxSrc(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxSrc]);

  const registerTurnEl = useCallback(
    (id: string, el: HTMLDivElement | null) => {
      if (el) turnElementMapRef.current.set(id, el);
      else turnElementMapRef.current.delete(id);
    },
    [turnElementMapRef],
  );

  // Map toolCallId -> toolResult message so each toolCall renders paired with its result
  const toolResultsById = useMemo(() => {
    const map = new Map<string, DisplayMessage>();
    for (const msg of messages) {
      if (msg.role === "toolResult" && msg.toolCallId) {
        map.set(msg.toolCallId, msg);
      }
    }
    return map;
  }, [messages]);

  const activeToolsById = useMemo(() => {
    const map = new Map<string, ActiveToolExecution>();
    for (const tool of activeTools) {
      map.set(tool.toolCallId, tool);
    }
    return map;
  }, [activeTools]);

  // Compute user-initiated turns for the right-hand navigator
  const turns = useMemo<TurnAnchor[]>(() => {
    const list: TurnAnchor[] = [];
    for (const msg of messages) {
      if (msg.role !== "user") continue;
      const text = extractPlainText(msg).replace(/\s+/g, " ").trim();
      list.push({
        turnIndex: list.length,
        messageId: msg.id,
        preview: text || "(image attachment)",
        timestamp: msg.timestamp,
      });
    }
    return list;
  }, [messages]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 72;
    stickToBottomRef.current = nearBottom;
    setIsAtBottom(nearBottom);
  }, [scrollContainerRef]);

  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      stickToBottomRef.current = true;
      setIsAtBottom(true);
      el.scrollTo({
        top: el.scrollHeight,
        behavior: smooth ? "smooth" : "auto",
      });
    },
    [scrollContainerRef],
  );

  // Reset scroll cleanly to bottom BEFORE paint when switching sessions (zero jump jitter)
  useLayoutEffect(() => {
    stickToBottomRef.current = true;
    setIsAtBottom(true);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sessionId, scrollContainerRef]);

  // Instant auto-scroll while streaming or after initial load settles (no CSS scroll-smooth jitter!)
  useLayoutEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingMessage, activeTools, loading, scrollContainerRef]);

  // Unified list keeping the streaming assistant message inside the same .map()
  // with the same key (`msg.id`) so Reasoning/Tool expand state survives message_end!
  const renderedMessages = useMemo(() => {
    const settled = messages.filter((m) => m.role !== "toolResult");
    if (!streamingMessage) return settled;
    if (settled.some((m) => m.id === streamingMessage.id)) return settled;
    return [...settled, streamingMessage];
  }, [messages, streamingMessage]);

  const streamingId = streamingMessage?.id ?? null;

  const renderedToolCallIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of renderedMessages) {
      for (const b of m.content) {
        if (b.type === "toolCall" && b.toolCallId) ids.add(b.toolCallId);
      }
    }
    return ids;
  }, [renderedMessages]);

  // Identify the final settled assistant message of each finished conversation round
  // so Copy + Fork render once at the bottom of every finished round (and at the bottom
  // of the latest finished response right above the composer).
  const roundEndMetaById = useMemo(() => {
    const map = new Map<string, { copyText: string; durationMs?: number }>();
    let lastAsst: DisplayMessage | null = null;
    let roundUserTs: number | null = null;
    let roundTexts: string[] = [];

    const finalizeRound = () => {
      if (!lastAsst || lastAsst.id === streamingId) return;
      const durationMs =
        typeof lastAsst.durationMs === "number"
          ? lastAsst.durationMs
          : roundUserTs !== null && lastAsst.timestamp >= roundUserTs
            ? lastAsst.timestamp - roundUserTs
            : undefined;
      map.set(lastAsst.id, { copyText: roundTexts.join("\n\n"), durationMs });
    };

    for (const msg of renderedMessages) {
      if (msg.role === "user") {
        finalizeRound();
        lastAsst = null;
        roundUserTs = msg.timestamp;
        roundTexts = [];
      } else if (msg.role === "assistant") {
        const plain = extractPlainText(msg).trim();
        if (plain) roundTexts.push(plain);
        lastAsst = msg;
      }
    }

    if (!isRunning) finalizeRound();
    return map;
  }, [renderedMessages, isRunning, streamingId]);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto px-8 sm:px-12 ${
          renderedMessages.length === 0 && !loading ? "py-4 flex flex-col" : "pt-8 pb-4"
        }`}
        style={{ scrollbarGutter: "stable both-edges" }}
      >
        <div
          className={`w-full max-w-[768px] mx-auto ${
            renderedMessages.length === 0 && !loading ? "flex-1 flex flex-col" : ""
          }`}
        >
          {/* Extension Header (if any) */}
          {extensionHeader && extensionHeader.length > 0 && (
            <div className="mb-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
              <AnsiView text={extensionHeader.join("\n")} />
            </div>
          )}

          {renderedMessages.length === 0 && !loading ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center">
              <img
                src={ephemeral ? logoIconDark : logoIcon}
                alt={ephemeral ? "Ephemeral chat" : "Pretty Pi"}
                draggable={false}
                className="block h-24 w-auto mx-auto object-contain mb-3 select-none"
              />
              <h2
                className={`text-3xl font-semibold tracking-tight leading-tight m-0 ${
                  ephemeral ? "text-[var(--ephemeral-title)]" : "text-[var(--text-primary)]"
                }`}
              >
                {ephemeral ? "Ephemeral chat" : "Chat with Pi"}
              </h2>
              <p
                className={`text-base mt-1.5 max-w-md mx-auto leading-relaxed m-0 ${
                  ephemeral ? "text-[var(--ephemeral-subtitle)]" : "text-[var(--text-secondary)]"
                }`}
              >
                {ephemeral
                  ? "This conversation will disappear when you move on from it"
                  : "What do you want to build today?"}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {renderedMessages.map((msg) => {
                if (msg.role === "user") {
                  return (
                    <UserMessageRow
                      key={msg.id}
                      msg={msg}
                      isRunning={isRunning}
                      ephemeral={ephemeral}
                      onRegisterEl={registerTurnEl}
                      onOpenLightbox={setLightboxSrc}
                      onEditMessage={onEditMessage}
                      onForkFromMessage={onForkFromMessage}
                      onSwitchBranch={onSwitchBranch}
                    />
                  );
                }

                if (msg.role === "assistant") {
                  const roundMeta = roundEndMetaById.get(msg.id);
                  return (
                    <AssistantMessageRow
                      key={msg.id}
                      msg={msg}
                      isLive={msg.id === streamingId}
                      sessionRunning={isRunning}
                      ephemeral={ephemeral}
                      roundEndCopyText={roundMeta?.copyText}
                      roundDurationMs={roundMeta?.durationMs}
                      showRoundFooter={Boolean(roundMeta)}
                      toolResultsById={toolResultsById}
                      activeToolsById={activeToolsById}
                      onOpenLightbox={setLightboxSrc}
                      onForkAtResponse={onForkAtResponse}
                    />
                  );
                }

                if (msg.role === "bashExecution") {
                  return (
                    <div
                      key={msg.id}
                      className="my-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-code)] overflow-hidden"
                    >
                      <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2 text-xs font-mono">
                        <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="truncate">{msg.command}</span>
                        {typeof msg.exitCode === "number" && (
                          <span
                            className={`ml-auto text-[10.5px] ${
                              msg.exitCode === 0 ? "text-[var(--success)]" : "text-[var(--danger)]"
                            }`}
                          >
                            exit {msg.exitCode}
                          </span>
                        )}
                      </div>
                      {msg.output && (
                        <div className="p-3 max-h-72 overflow-y-auto text-xs">
                          <AnsiView text={msg.output} />
                        </div>
                      )}
                    </div>
                  );
                }

                if (msg.role === "compactionSummary") {
                  return (
                    <div
                      key={msg.id}
                      className="my-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2 text-[var(--text-secondary)] font-medium mb-1">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Context compacted</span>
                        {typeof msg.tokensBefore === "number" && msg.tokensBefore > 0 && (
                          <span className="text-[var(--text-muted)] font-mono">
                            ({msg.tokensBefore.toLocaleString()} tokens)
                          </span>
                        )}
                      </div>
                      {msg.summary && (
                        <details>
                          <summary className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                            View summary
                          </summary>
                          <div className="mt-2 pt-2 border-t border-[var(--border-subtle)]">
                            <MarkdownRenderer content={msg.summary} />
                          </div>
                        </details>
                      )}
                    </div>
                  );
                }

                if (msg.role === "branchSummary") {
                  return (
                    <div
                      key={msg.id}
                      className="my-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2 text-xs text-[var(--text-secondary)]"
                    >
                      <div className="flex items-center gap-1.5 font-medium mb-1">
                        <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Branch summary</span>
                      </div>
                      {msg.summary && <MarkdownRenderer content={msg.summary} />}
                    </div>
                  );
                }

                if (msg.role === "custom") {
                  const text = extractPlainText(msg);
                  if (!text) return null;
                  return (
                    <div
                      key={msg.id}
                      className="my-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-3.5 py-2.5 text-xs"
                    >
                      {msg.customType && (
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1 font-mono">
                          {msg.customType}
                        </div>
                      )}
                      <MarkdownRenderer content={text} />
                    </div>
                  );
                }

                return null;
              })}

              {/* Immediate waiting indicator when running/compacting before streaming arrives */}
              {isRunning && !streamingMessage && activeTools.length === 0 && (
                <div className="py-3 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse-dot" />
                  <span>{isCompacting ? "Compacting context…" : "Waiting for response…"}</span>
                </div>
              )}

              {/* Orphaned running tools (if emitted before assistant block finishes) */}
              {activeTools
                .filter((t) => !renderedToolCallIds.has(t.toolCallId))
                .map((tool) => (
                  <div key={tool.toolCallId}>
                    <ToolCallCard
                      toolCallId={tool.toolCallId}
                      toolName={tool.toolName}
                      input={tool.args}
                      active={tool}
                      sessionRunning={isRunning}
                    />
                  </div>
                ))}
            </div>
          )}

          {renderedMessages.length > 0 && <div className="h-10" />}
        </div>
      </div>

      {/* Round indicators floating cleanly to the LEFT of the scrollbar (no divider line) */}
      <ConversationNavigator
        turns={turns}
        scrollContainerRef={scrollContainerRef}
        turnElementMapRef={turnElementMapRef}
      />

      {/* Jump to latest floating button */}
      {!isAtBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)] shadow-lg hover:bg-[var(--bg-hover)] transition-all"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>{isRunning ? "Follow live output" : "Jump to latest"}</span>
        </button>
      )}

      {/* Image lightbox */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6"
          onClick={() => setLightboxSrc(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-black/60 text-white hover:bg-black/80"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Full preview"
            className="max-w-full max-h-full rounded-lg shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
});
