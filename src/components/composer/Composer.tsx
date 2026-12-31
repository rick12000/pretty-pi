import { Globe, Paperclip, ShieldCheck, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isSessionActive } from "@shared/content";
import type {
  ContextUsageInfo,
  ImageAttachmentInput,
  LocalModelInfo,
  QueuedPromptItem,
  RunningSendBehavior,
  SessionRuntimeStatus,
  ThinkingLevel,
} from "@shared/contracts";
import { THINKING_LEVELS } from "@shared/contracts";
import { formatRunElapsed } from "../../lib/format";
import { CapabilityPill } from "../ui/CapabilityPill";
import { AutocompletePopover } from "./AutocompletePopover";
import { ContextUsagePopover, type SessionTokenTotals } from "./ContextUsagePopover";
import { ModelPicker } from "./ModelPicker";
import { QueuedPromptsStrip } from "./QueuedPromptsStrip";
import { SendSplitButton } from "./SendSplitButton";
import { ThinkingPicker } from "./ThinkingPicker";
import { useComposerAutocomplete } from "./useComposerAutocomplete";
import { useImageAttachments } from "./useImageAttachments";

export type { SessionTokenTotals };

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
  const [behavior, setBehavior] = useState<RunningSendBehavior>(defaultRunningBehavior);
  const [sending, setSending] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());
  const sessionIdRef = useRef<string | null>(sessionId);
  sessionIdRef.current = sessionId;

  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalTextareaRef ?? internalTextareaRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isRunning = isSessionActive(runtime);
  const attachments = useImageAttachments(sessionId);
  const ac = useComposerAutocomplete(sessionId, draft, onDraftChange, textareaRef);

  useEffect(() => setBehavior(defaultRunningBehavior), [defaultRunningBehavior]);

  useEffect(() => {
    if (!isRunning || !runtime.startedAt) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isRunning, runtime.startedAt]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const prevTop = el.scrollTop;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    el.scrollTop = prevTop;
  }, [draft, textareaRef]);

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

  const handleSubmit = async () => {
    if (disabled || sending) return;
    if (!draft.trim() && attachments.images.length === 0) return;
    const textToSend = draft;
    const imagesToSend = attachments.images;
    const originSessionId = sessionId;
    setSending(true);
    onDraftChange("");
    attachments.clearImages();
    try {
      await onSend(textToSend, imagesToSend, behavior);
    } catch {
      if (sessionIdRef.current === originSessionId) {
        onDraftChange(textToSend);
        attachments.setImages(imagesToSend);
      }
    } finally {
      setSending(false);
    }
  };

  const hasInput = draft.trim().length > 0 || attachments.images.length > 0;
  const canSend = hasInput && !sending && !disabled;
  const showStopOnly = isRunning && !hasInput;

  return (
    <div className="w-full">
      <QueuedPromptsStrip items={queuedPrompts} onRemove={(id) => void onRemoveQueued(id)} />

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
          if (e.dataTransfer.files?.length) void attachments.addImageFiles(e.dataTransfer.files);
        }}
      >
        {ac.activeCompletionCount > 0 && (
          <AutocompletePopover
            slashMatch={ac.slashMatch}
            atMatch={ac.atMatch}
            argCompletions={ac.argCompletions}
            fileSuggestions={ac.fileSuggestions}
            activeMenuIndex={ac.activeMenuIndex}
            onAccept={ac.acceptCompletion}
          />
        )}

        {(attachments.images.length > 0 || attachments.attachmentNotice) && (
          <div className="px-3.5 pt-3 space-y-1.5">
            {attachments.images.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.images.map((img, i) => (
                  <div key={i} className="relative group">
                    <img
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt={img.name || "Attachment"}
                      className="h-14 w-14 object-cover rounded-lg border border-[var(--border-subtle)]"
                    />
                    <button
                      type="button"
                      onClick={() => attachments.removeImage(i)}
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] flex items-center justify-center text-[var(--text-primary)]"
                      aria-label="Remove image"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {attachments.attachmentNotice && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--danger)]">
                <span>{attachments.attachmentNotice}</span>
                <button
                  type="button"
                  onClick={() => attachments.setAttachmentNotice(null)}
                  className="underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files && files.length > 0 && Array.from(files).some((f) => f.type.startsWith("image/"))) {
              e.preventDefault();
              void attachments.addImageFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (ac.activeCompletionCount > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                ac.setActiveMenuIndex((i) => (i + 1) % ac.activeCompletionCount);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                ac.setActiveMenuIndex((i) => (i - 1 + ac.activeCompletionCount) % ac.activeCompletionCount);
                return;
              }
              if (e.key === "Tab") {
                e.preventDefault();
                ac.acceptCompletion(ac.activeMenuIndex);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                const isExactSingleCommand =
                  ac.slashMatch?.kind === "command" &&
                  ac.slashMatch.items.length === 1 &&
                  ac.slashMatch.items[0].name.toLowerCase() === ac.slashMatch.query;
                if (!isExactSingleCommand) {
                  e.preventDefault();
                  ac.acceptCompletion(ac.activeMenuIndex);
                  return;
                }
              }
              if (e.key === "Escape") {
                e.preventDefault();
                ac.dismiss();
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

        <div className="px-3.5 pb-2.5 pt-1 min-h-[42px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void attachments.addImageFiles(e.target.files);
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

            <ModelPicker
              models={models}
              favoriteModels={favoriteModels}
              currentModel={currentModel}
              currentModelInfo={currentModelInfo}
              onSelectModel={onSelectModel}
              onToggleFavoriteModel={onToggleFavoriteModel}
            />

            <ThinkingPicker
              value={thinkingLevel}
              options={availableThinkingLevels}
              onSelect={onSelectThinking}
            />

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

            <ContextUsagePopover
              contextUsage={contextUsage}
              sessionTokens={sessionTokens}
              fallbackContextWindow={currentModelInfo?.contextWindow ?? 0}
              canCompact={!isRunning && Boolean(sessionId)}
              onCompact={onCompact}
            />

            {isRunning && runtime.startedAt && (
              <span className="inline-flex items-center px-1.5 py-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                {formatRunElapsed(runtime.startedAt, nowTick)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto shrink-0">
            <SendSplitButton
              isRunning={isRunning}
              canSend={canSend}
              showStopOnly={showStopOnly}
              behavior={behavior}
              onSubmit={() => void handleSubmit()}
              onStop={onStop}
              onChangeBehavior={(next) => {
                setBehavior(next);
                onChangeRunningBehavior?.(next);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
