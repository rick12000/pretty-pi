import type {
  AssistantDeltaEvent,
  DisplayContentBlock,
  DisplayMessage,
} from "./contracts.js";

/**
 * Pure reducer applying a streaming Pi SDK assistant delta event onto a
 * DisplayMessage, matching pi-web's streaming-message.ts semantics:
 * - `*_start` initializes an empty block at `contentIndex` (so reasoning / tool
 *   cards appear immediately and never double-render initial snapshot tokens)
 * - `*_delta` appends incrementally
 * - `*_end` commits authoritative final content / parsed arguments
 */
export function applyAssistantDelta(
  message: DisplayMessage,
  event: AssistantDeltaEvent,
): DisplayMessage {
  const idx = event.contentIndex;
  if (!Number.isInteger(idx) || idx < 0) return message;

  const content: DisplayContentBlock[] = [...message.content];

  switch (event.type) {
    case "thinking_start": {
      content[idx] = { type: "thinking", thinking: "" };
      return { ...message, content };
    }
    case "thinking_delta": {
      const cur = content[idx];
      if (cur?.type === "thinking") {
        content[idx] = { type: "thinking", thinking: cur.thinking + event.delta };
      } else {
        content[idx] = { type: "thinking", thinking: event.delta };
      }
      return { ...message, content };
    }
    case "thinking_end": {
      content[idx] = { type: "thinking", thinking: event.content };
      return { ...message, content };
    }
    case "text_start": {
      content[idx] = { type: "text", text: "" };
      return { ...message, content };
    }
    case "text_delta": {
      const cur = content[idx];
      if (cur?.type === "text") {
        content[idx] = { type: "text", text: cur.text + event.delta };
      } else {
        content[idx] = { type: "text", text: event.delta };
      }
      return { ...message, content };
    }
    case "text_end": {
      content[idx] = { type: "text", text: event.content };
      return { ...message, content };
    }
    case "toolcall_start": {
      const cur = content[idx];
      content[idx] = {
        type: "toolCall",
        toolCallId: event.id ?? (cur?.type === "toolCall" ? cur.toolCallId : `tc-${idx}`),
        toolName: event.toolName ?? (cur?.type === "toolCall" ? cur.toolName : "tool"),
        input: {},
        rawInput: "",
      };
      return { ...message, content };
    }
    case "toolcall_delta": {
      const cur = content[idx];
      if (cur?.type === "toolCall") {
        content[idx] = {
          ...cur,
          toolCallId: event.id || cur.toolCallId,
          toolName: event.toolName || cur.toolName,
          rawInput: (cur.rawInput ?? "") + event.delta,
        };
      } else {
        content[idx] = {
          type: "toolCall",
          toolCallId: event.id ?? `tc-${idx}`,
          toolName: event.toolName ?? "tool",
          input: {},
          rawInput: event.delta,
        };
      }
      return { ...message, content };
    }
    case "toolcall_end": {
      content[idx] = {
        type: "toolCall",
        toolCallId: event.toolCall.toolCallId,
        toolName: event.toolCall.toolName,
        input: event.toolCall.input,
      };
      return { ...message, content };
    }
    default:
      return message;
  }
}
