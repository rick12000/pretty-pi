import { ArrowDown, GitBranch, Layers, Terminal, X } from "lucide-react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { extractTextFromRawContent } from "@shared/content";
import type { ActiveToolExecution, DisplayMessage } from "@shared/contracts";
import logoIconDark from "../../assets/logo-icon-dark.png";
import logoIcon from "../../assets/logo-icon.png";
import { useEscapeKey } from "../../lib/ui-hooks";
import { AnsiView } from "../ui/AnsiView";
import { MarkdownRenderer } from "../MarkdownRenderer";
import { ConversationNavigator } from "./ConversationNavigator";
import { AssistantMessageRow, UserMessageRow } from "./MessageRows";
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

  useEscapeKey(Boolean(lightboxSrc), () => setLightboxSrc(null));

  const registerTurnEl = useCallback(
    (id: string, el: HTMLDivElement | null) => {
      if (el) turnElementMapRef.current.set(id, el);
      else turnElementMapRef.current.delete(id);
    },
    [turnElementMapRef],
  );

  const toolResultsById = useMemo(() => {
    const map = new Map<string, DisplayMessage>();
    for (const msg of messages) {
      if (msg.role === "toolResult" && msg.toolCallId) map.set(msg.toolCallId, msg);
    }
    return map;
  }, [messages]);

  const activeToolsById = useMemo(() => {
    const map = new Map<string, ActiveToolExecution>();
    for (const tool of activeTools) map.set(tool.toolCallId, tool);
    return map;
  }, [activeTools]);

  const turns = useMemo<TurnAnchor[]>(() => {
    const list: TurnAnchor[] = [];
    for (const msg of messages) {
      if (msg.role !== "user") continue;
      const text = extractTextFromRawContent(msg.content).replace(/\s+/g, " ").trim();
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
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    stickToBottomRef.current = nearBottom;
    setIsAtBottom(nearBottom);
  }, [scrollContainerRef]);

  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      stickToBottomRef.current = true;
      setIsAtBottom(true);
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    },
    [scrollContainerRef],
  );

  useLayoutEffect(() => {
    stickToBottomRef.current = true;
    setIsAtBottom(true);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sessionId, scrollContainerRef]);

  useLayoutEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingMessage, activeTools, loading, scrollContainerRef]);

  const settledMessages = useMemo(
    () => messages.filter((m) => m.role !== "toolResult"),
    [messages],
  );

  const renderedMessages = useMemo(() => {
    if (!streamingMessage || settledMessages.some((m) => m.id === streamingMessage.id)) {
      return settledMessages;
    }
    return [...settledMessages, streamingMessage];
  }, [settledMessages, streamingMessage]);

  const streamingId = streamingMessage?.id ?? null;

  const settledToolCallIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of settledMessages) {
      for (const b of m.content) {
        if (b.type === "toolCall" && b.toolCallId) ids.add(b.toolCallId);
      }
    }
    return ids;
  }, [settledMessages]);

  const renderedToolCallIds = useMemo(() => {
    if (!streamingMessage) return settledToolCallIds;
    const ids = new Set<string>(settledToolCallIds);
    for (const b of streamingMessage.content) {
      if (b.type === "toolCall" && b.toolCallId) ids.add(b.toolCallId);
    }
    return ids;
  }, [settledToolCallIds, streamingMessage]);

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

    for (const msg of settledMessages) {
      if (msg.role === "user") {
        finalizeRound();
        lastAsst = null;
        roundUserTs = msg.timestamp;
        roundTexts = [];
      } else if (msg.role === "assistant") {
        const plain = extractTextFromRawContent(msg.content).trim();
        if (plain) roundTexts.push(plain);
        lastAsst = msg;
      }
    }
    if (!isRunning && !streamingId) finalizeRound();
    return map;
  }, [settledMessages, isRunning, streamingId]);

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
                decoding="async"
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
            <div key={sessionId ?? "__new__"} className="space-y-1">
              {(() => {
                let turnIdx = 0;
                let asstInTurn = 0;
                return renderedMessages.map((msg) => {
                  if (msg.role === "user") {
                    turnIdx++;
                    asstInTurn = 0;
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
                    const asstKey = `asst-${turnIdx}-${asstInTurn++}`;
                    const roundMeta = roundEndMetaById.get(msg.id);
                    return (
                      <AssistantMessageRow
                        key={asstKey}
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
                  const text = extractTextFromRawContent(msg.content);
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
                });
              })()}

              {isRunning && !streamingMessage && activeTools.length === 0 && (
                <div className="py-3 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse-dot" />
                  <span>{isCompacting ? "Compacting context…" : "Waiting for response…"}</span>
                </div>
              )}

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

      <ConversationNavigator
        turns={turns}
        scrollContainerRef={scrollContainerRef}
        turnElementMapRef={turnElementMapRef}
      />

      {!isAtBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)] shadow-lg hover:bg-[var(--bg-hover)] transition-colors"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>{isRunning ? "Follow live output" : "Jump to latest"}</span>
        </button>
      )}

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
