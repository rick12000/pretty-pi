import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { extractTextFromRawContent } from "../../shared/content.js";
import type {
  AssistantDeltaEvent,
  ContextUsageInfo,
  ImageAttachmentInput,
} from "../../shared/contracts.js";

export type CoalesceableDelta = Extract<
  AssistantDeltaEvent,
  { type: "thinking_delta" | "text_delta" | "toolcall_delta" }
>;

export function isCoalesceableDelta(delta: AssistantDeltaEvent): delta is CoalesceableDelta {
  return (
    delta.type === "thinking_delta" ||
    delta.type === "text_delta" ||
    delta.type === "toolcall_delta"
  );
}

export function toSdkImages(images?: ImageAttachmentInput[]): ImageContent[] | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({
    type: "image" as const,
    data: img.data,
    mimeType: img.mimeType,
  }));
}

export function extractToolUpdateText(partialResult: unknown): string {
  if (!partialResult || typeof partialResult !== "object") return "";
  return extractTextFromRawContent((partialResult as { content?: unknown }).content);
}

export function toContextUsage(session: AgentSession): ContextUsageInfo | null {
  try {
    const usage = session.getContextUsage();
    if (!usage) return null;
    return {
      tokens: usage.tokens,
      contextWindow: usage.contextWindow,
      percent: usage.percent,
    };
  } catch {
    return null;
  }
}

/**
 * Projects a Pi SDK `assistantMessageEvent` into our lean wire `AssistantDeltaEvent`,
 * matching `pi-web/lib/agent-event-wire.ts` (including extracting toolCall id/name
 * from `partial.content[contentIndex]` when omitted on start/delta).
 */
export function toAssistantDeltaEvent(raw: unknown): AssistantDeltaEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const ev = raw as Record<string, unknown>;
  const type = ev.type;
  const contentIndex = typeof ev.contentIndex === "number" ? ev.contentIndex : -1;
  if (contentIndex < 0) return null;

  const extractToolMeta = (): { id?: string; toolName?: string } => {
    const partial = ev.partial as { content?: unknown } | undefined;
    if (!partial || !Array.isArray(partial.content)) return {};
    const block = partial.content[contentIndex];
    if (!block || typeof block !== "object") return {};
    const b = block as Record<string, unknown>;
    const id =
      typeof b.id === "string"
        ? b.id
        : typeof b.toolCallId === "string"
          ? b.toolCallId
          : undefined;
    const toolName =
      typeof b.name === "string"
        ? b.name
        : typeof b.toolName === "string"
          ? b.toolName
          : undefined;
    return { id, toolName };
  };

  switch (type) {
    case "thinking_start":
      return { type: "thinking_start", contentIndex };
    case "thinking_delta":
      return typeof ev.delta === "string"
        ? { type: "thinking_delta", contentIndex, delta: ev.delta }
        : null;
    case "thinking_end":
      return typeof ev.content === "string"
        ? { type: "thinking_end", contentIndex, content: ev.content }
        : null;
    case "text_start":
      return { type: "text_start", contentIndex };
    case "text_delta":
      return typeof ev.delta === "string"
        ? { type: "text_delta", contentIndex, delta: ev.delta }
        : null;
    case "text_end":
      return typeof ev.content === "string"
        ? { type: "text_end", contentIndex, content: ev.content }
        : null;
    case "toolcall_start": {
      const meta = extractToolMeta();
      return {
        type: "toolcall_start",
        contentIndex,
        id: typeof ev.id === "string" ? ev.id : meta.id,
        toolName: typeof ev.toolName === "string" ? ev.toolName : meta.toolName,
      };
    }
    case "toolcall_delta": {
      if (typeof ev.delta !== "string") return null;
      const meta = extractToolMeta();
      return {
        type: "toolcall_delta",
        contentIndex,
        delta: ev.delta,
        id: typeof ev.id === "string" ? ev.id : meta.id,
        toolName: typeof ev.toolName === "string" ? ev.toolName : meta.toolName,
      };
    }
    case "toolcall_end": {
      const tc = ev.toolCall as Record<string, unknown> | undefined;
      if (!tc || typeof tc !== "object") return null;
      const toolCallId =
        typeof tc.id === "string"
          ? tc.id
          : typeof tc.toolCallId === "string"
            ? tc.toolCallId
            : `tc-${contentIndex}`;
      const toolName =
        typeof tc.name === "string"
          ? tc.name
          : typeof tc.toolName === "string"
            ? tc.toolName
            : "tool";
      const input =
        tc.arguments && typeof tc.arguments === "object" && !Array.isArray(tc.arguments)
          ? (tc.arguments as Record<string, unknown>)
          : tc.input && typeof tc.input === "object" && !Array.isArray(tc.input)
            ? (tc.input as Record<string, unknown>)
            : {};
      return {
        type: "toolcall_end",
        contentIndex,
        toolCall: { toolCallId, toolName, input },
      };
    }
    default:
      return null;
  }
}
