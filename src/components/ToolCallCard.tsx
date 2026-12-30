import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCode2,
  FileEdit,
  FolderSearch,
  Loader2,
  Terminal,
  Wrench,
} from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { ActiveToolExecution, DisplayMessage } from "@shared/contracts";
import { AnsiView } from "./AnsiView";

interface Props {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  rawInput?: string;
  result?: DisplayMessage;
  active?: ActiveToolExecution;
  sessionRunning?: boolean;
}

function summarizeInput(toolName: string, input: Record<string, unknown>): string {
  const pathVal = input.path ?? input.file ?? input.filePath ?? input.directory;
  if (typeof pathVal === "string" && pathVal.trim()) return pathVal.trim();
  const cmd = input.command;
  if (typeof cmd === "string" && cmd.trim()) {
    const first = cmd.trim().split(/\r?\n/, 1)[0];
    return first.length > 90 ? `${first.slice(0, 89)}…` : first;
  }
  const pattern = input.pattern ?? input.query;
  if (typeof pattern === "string" && pattern.trim()) return pattern.trim();
  const task = input.task;
  if (typeof task === "string" && task.trim()) {
    return task.length > 80 ? `${task.slice(0, 79)}…` : task;
  }
  const keys = Object.keys(input);
  if (keys.length === 0) return "";
  const firstVal = input[keys[0]];
  if (typeof firstVal === "string") {
    return firstVal.length > 70 ? `${firstVal.slice(0, 69)}…` : firstVal;
  }
  return toolName;
}

function ToolIcon({ name }: { name: string }) {
  const lower = name.toLowerCase();
  if (lower === "bash" || lower === "powershell" || lower.includes("shell")) {
    return <Terminal className="w-3.5 h-3.5" />;
  }
  if (lower === "edit" || lower === "write") {
    return <FileEdit className="w-3.5 h-3.5" />;
  }
  if (lower === "read" || lower === "read_pdf") {
    return <FileCode2 className="w-3.5 h-3.5" />;
  }
  if (lower === "grep" || lower === "find" || lower === "ls") {
    return <FolderSearch className="w-3.5 h-3.5" />;
  }
  return <Wrench className="w-3.5 h-3.5" />;
}

function DiffLines({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/);
  return (
    <pre className="font-mono text-[11.5px] leading-relaxed overflow-x-auto m-0 py-1">
      {lines.map((line, i) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@");
        return (
          <div
            key={i}
            className="px-2.5 whitespace-pre"
            style={{
              background: isAdd
                ? "var(--diff-add-bg)"
                : isDel
                  ? "var(--diff-del-bg)"
                  : undefined,
              color: isAdd
                ? "var(--diff-add-text)"
                : isDel
                  ? "var(--diff-del-text)"
                  : isHunk
                    ? "var(--accent)"
                    : "var(--text-secondary)",
            }}
          >
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.floor((ms % 60_000) / 1000)}s`;
}

export const ToolCallCard = memo(function ToolCallCard({
  toolName,
  input,
  rawInput,
  result,
  active,
  sessionRunning = false,
}: Props) {
  // Tool calls and results are collapsed by default and expandable
  const [expanded, setExpanded] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(() =>
    active ? Math.max(0, Date.now() - active.startedAt) : 0,
  );

  useEffect(() => {
    if (!active) return;
    setElapsedMs(Math.max(0, Date.now() - active.startedAt));
    const timer = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - active.startedAt));
    }, 500);
    return () => clearInterval(timer);
  }, [active]);

  const summary = useMemo(() => summarizeInput(toolName, input), [toolName, input]);

  const resultText = useMemo(() => {
    if (!result) return active?.partialOutput || "";
    return result.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n");
  }, [result, active?.partialOutput]);

  const resultImages = useMemo(() => {
    if (!result) return [];
    return result.content.filter(
      (b): b is { type: "image"; data?: string; mimeType: string; url?: string } =>
        b.type === "image",
    );
  }, [result]);

  // Render diff already returned by the tool (e.g. Pi's edit tool details.diff)
  const diffText = useMemo(() => {
    const rawDiff = result?.details?.diff;
    if (typeof rawDiff === "string" && rawDiff.trim()) return rawDiff;
    if (resultText && /^(@@ -\d+|diff --git )/m.test(resultText)) return resultText;
    return null;
  }, [result?.details, resultText]);

  const isRunning = Boolean(active) && !result;
  const isError = result?.isError === true;

  return (
    <div className="my-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]/60 transition-colors"
      >
        <ChevronRight
          className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 transition-transform duration-150 ${
            expanded ? "rotate-90" : ""
          }`}
        />
        <span className="text-[var(--text-muted)] shrink-0">
          <ToolIcon name={toolName} />
        </span>
        <span className="font-mono text-xs font-medium text-[var(--text-primary)] shrink-0">
          {toolName}
        </span>
        {summary && (
          <span className="text-xs font-mono text-[var(--text-muted)] truncate flex-1">
            {summary}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 shrink-0 text-[11px]">
          {isRunning ? (
            <>
              <span className="font-mono text-[var(--text-muted)]">{formatElapsed(elapsedMs)}</span>
              <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
            </>
          ) : isError ? (
            <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)]" aria-label="Failed" />
          ) : result ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" aria-label="Completed" />
          ) : sessionRunning ? (
            <Loader2 className="w-3.5 h-3.5 text-[var(--text-muted)] animate-spin" />
          ) : (
            <Clock
              className="w-3.5 h-3.5 text-[var(--text-muted)]"
              aria-label="No recorded result (in progress externally or interrupted)"
            />
          )}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-code)] text-xs">
          {/* Arguments */}
          {(Object.keys(input).length > 0 || (rawInput && rawInput.length > 0)) && (
            <div className="px-3 py-2 border-b border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">
                Input
              </div>
              <pre className="font-mono text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap break-all m-0 max-h-56 overflow-y-auto">
                {Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : rawInput}
              </pre>
            </div>
          )}

          {/* Diff or Output */}
          {(diffText || resultText || resultImages.length > 0) && (
            <div className="py-2">
              <div className="px-3 text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1 flex items-center justify-between">
                <span>{isError ? "Error Output" : diffText ? "Diff" : "Output"}</span>
              </div>
              {diffText ? (
                <div className="max-h-96 overflow-y-auto">
                  <DiffLines diff={diffText} />
                </div>
              ) : resultText ? (
                <div className="px-3 max-h-96 overflow-y-auto">
                  <AnsiView
                    text={resultText}
                    className={`text-[11.5px] leading-relaxed ${
                      isError ? "text-[var(--danger)]" : "text-[var(--text-secondary)]"
                    }`}
                  />
                </div>
              ) : null}

              {resultImages.length > 0 && (
                <div className="px-3 pt-2 flex flex-wrap gap-2">
                  {resultImages.map((img, i) => {
                    const src =
                      img.url && /^\/|^blob:|^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(img.url)
                        ? img.url
                        : img.data && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(img.mimeType)
                          ? `data:${img.mimeType};base64,${img.data}`
                          : "";
                    if (!src) return null;
                    return (
                      <img
                        key={i}
                        src={src}
                        alt="Tool output"
                        className="max-h-64 rounded-md border border-[var(--border-subtle)]"
                      />
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
