import type { AssistantDeltaEvent, SessionStreamEvent } from "../../shared/contracts.js";
import { type CoalesceableDelta, isCoalesceableDelta } from "./sdk-events.js";

const MESSAGE_UPDATE_COALESCE_MS = 33;
const TOOL_UPDATE_COALESCE_MS = 150;

/**
 * Coalesces rapid assistant token deltas (0ms first-token latency, then 33ms
 * batching per block) and throttles streaming tool output updates (150ms).
 */
export class StreamCoalescer {
  private deltaWindowTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDelta: { messageId: string; delta: CoalesceableDelta } | null = null;
  private toolUpdateTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingToolOutputs = new Map<string, string>();

  constructor(private readonly emit: (event: SessionStreamEvent) => void) {}

  sendAssistantDelta(messageId: string, delta: AssistantDeltaEvent): void {
    if (!isCoalesceableDelta(delta)) {
      this.flushDelta();
      this.emit({ type: "message_delta", messageId, delta });
      return;
    }

    if (!this.deltaWindowTimer) {
      this.emit({ type: "message_delta", messageId, delta });
      this.ensureDeltaTimer();
      return;
    }

    if (
      this.pendingDelta &&
      this.pendingDelta.messageId === messageId &&
      this.pendingDelta.delta.type === delta.type &&
      this.pendingDelta.delta.contentIndex === delta.contentIndex
    ) {
      this.pendingDelta = {
        messageId,
        delta: {
          ...this.pendingDelta.delta,
          ...delta,
          delta: this.pendingDelta.delta.delta + delta.delta,
        } as CoalesceableDelta,
      };
      this.ensureDeltaTimer();
      return;
    }

    this.flushDelta();
    this.pendingDelta = { messageId, delta };
    this.ensureDeltaTimer();
  }

  private ensureDeltaTimer(): void {
    if (this.deltaWindowTimer) return;
    this.deltaWindowTimer = setTimeout(() => this.endDeltaWindow(), MESSAGE_UPDATE_COALESCE_MS);
  }

  flushDelta(): void {
    if (this.deltaWindowTimer) {
      clearTimeout(this.deltaWindowTimer);
      this.deltaWindowTimer = null;
    }
    if (this.pendingDelta) {
      const item = this.pendingDelta;
      this.pendingDelta = null;
      this.emit({ type: "message_delta", messageId: item.messageId, delta: item.delta });
    }
  }

  scheduleToolUpdate(toolCallId: string, partialOutput: string): void {
    this.pendingToolOutputs.set(toolCallId, partialOutput);
    if (this.toolUpdateTimers.has(toolCallId)) return;
    const timer = setTimeout(() => {
      this.toolUpdateTimers.delete(toolCallId);
      const output = this.pendingToolOutputs.get(toolCallId);
      this.pendingToolOutputs.delete(toolCallId);
      if (output !== undefined) {
        this.emit({ type: "tool_execution_update", toolCallId, partialOutput: output });
      }
    }, TOOL_UPDATE_COALESCE_MS);
    this.toolUpdateTimers.set(toolCallId, timer);
  }

  clearToolUpdate(toolCallId: string): void {
    const timer = this.toolUpdateTimers.get(toolCallId);
    if (timer) clearTimeout(timer);
    this.toolUpdateTimers.delete(toolCallId);
    this.pendingToolOutputs.delete(toolCallId);
  }

  dispose(): void {
    if (this.deltaWindowTimer) {
      clearTimeout(this.deltaWindowTimer);
      this.deltaWindowTimer = null;
    }
    this.pendingDelta = null;
    for (const timer of this.toolUpdateTimers.values()) clearTimeout(timer);
    this.toolUpdateTimers.clear();
    this.pendingToolOutputs.clear();
  }

  private endDeltaWindow(): void {
    this.deltaWindowTimer = null;
    if (!this.pendingDelta) return;
    const item = this.pendingDelta;
    this.pendingDelta = null;
    this.emit({ type: "message_delta", messageId: item.messageId, delta: item.delta });
    this.deltaWindowTimer = setTimeout(() => this.endDeltaWindow(), MESSAGE_UPDATE_COALESCE_MS);
  }
}
