import { Brain, ChevronLeft, ChevronRight, GitFork, Pencil } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { extractTextFromRawContent, safeDataImageUrl } from "@shared/content";
import type { ActiveToolExecution, DisplayMessage } from "@shared/contracts";
import { formatRoundDuration } from "../../lib/format";
import { MarkdownRenderer } from "../MarkdownRenderer";
import { CopyButton } from "../ui/CopyButton";
import { ToolCallCard } from "./ToolCallCard";

const ThinkingBlock = memo(function ThinkingBlock({
  thinking,
  streaming,
}: {
  thinking: string;
  streaming: boolean;
}) {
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
          {streaming ? `Reasoning…${elapsedSec >= 1 ? ` ${elapsedSec}s` : ""}` : "Reasoning"}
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

export const UserMessageRow = memo(function UserMessageRow({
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
  const text = extractTextFromRawContent(msg.content);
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

      <div className="mt-1 w-full flex items-center justify-end gap-2 min-h-[24px]">
        {msg.siblingBranches && msg.siblingBranches.total > 1 && (
          <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[11px] text-[var(--text-secondary)]">
            <button
              type="button"
              disabled={isRunning || msg.siblingBranches.index <= 0}
              onClick={() =>
                onSwitchBranch(msg.siblingBranches!.branchLeafIds[msg.siblingBranches!.index - 1])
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
              disabled={isRunning || msg.siblingBranches.index >= msg.siblingBranches.total - 1}
              onClick={() =>
                onSwitchBranch(msg.siblingBranches!.branchLeafIds[msg.siblingBranches!.index + 1])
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
            {text && <CopyButton text={text} label="Copy message" />}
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

interface AssistantMessageRowProps {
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
}

function areAssistantRowsEqual(
  prev: AssistantMessageRowProps,
  next: AssistantMessageRowProps,
): boolean {
  if (
    prev.msg !== next.msg ||
    prev.isLive !== next.isLive ||
    prev.sessionRunning !== next.sessionRunning ||
    prev.ephemeral !== next.ephemeral ||
    prev.roundEndCopyText !== next.roundEndCopyText ||
    prev.roundDurationMs !== next.roundDurationMs ||
    prev.showRoundFooter !== next.showRoundFooter ||
    prev.onOpenLightbox !== next.onOpenLightbox ||
    prev.onForkAtResponse !== next.onForkAtResponse
  ) {
    return false;
  }
  if (
    prev.toolResultsById === next.toolResultsById &&
    prev.activeToolsById === next.activeToolsById
  ) {
    return true;
  }
  for (const block of next.msg.content) {
    if (block.type !== "toolCall") continue;
    if (
      prev.toolResultsById.get(block.toolCallId) !== next.toolResultsById.get(block.toolCallId) ||
      prev.activeToolsById.get(block.toolCallId) !== next.activeToolsById.get(block.toolCallId)
    ) {
      return false;
    }
  }
  return true;
}

export const AssistantMessageRow = memo(function AssistantMessageRow({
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
}: AssistantMessageRowProps) {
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
                key={block.toolCallId || `tc-${idx}`}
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

      {showRoundFooter && (
        <div className="mt-2 pt-1 flex items-center gap-1 text-[var(--text-muted)]">
          {roundEndCopyText && <CopyButton text={roundEndCopyText} label="Copy response" />}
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
}, areAssistantRowsEqual);
