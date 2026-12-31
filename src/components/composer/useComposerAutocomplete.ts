import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ArgumentCompletionItem,
  FileSuggestionItem,
  SlashCommandItem,
} from "@shared/contracts";
import { api } from "../../api";

export function useComposerAutocomplete(
  sessionId: string | null,
  draft: string,
  onDraftChange: (text: string) => void,
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
) {
  const [commands, setCommands] = useState<SlashCommandItem[]>([]);
  const [argCompletions, setArgCompletions] = useState<ArgumentCompletionItem[]>([]);
  const [fileSuggestions, setFileSuggestions] = useState<FileSuggestionItem[]>([]);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const [activeMenuIndex, setActiveMenuIndex] = useState(0);

  useEffect(() => {
    setCommandMenuDismissed((prev) => (prev ? false : prev));
  }, [sessionId, draft]);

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
    return {
      kind: "arg" as const,
      commandName: draft.slice(1, firstSpace),
      prefix: draft.slice(firstSpace + 1),
    };
  }, [draft, commands]);

  const atMatch = useMemo(() => {
    if (slashMatch) return null;
    const m = /(?:^|\s)@([^\s]*)$/.exec(draft);
    return m ? { query: m[1], fullMatch: m[0] } : null;
  }, [draft, slashMatch]);

  useEffect(() => {
    if (!sessionId || !slashMatch || slashMatch.kind !== "arg") {
      setArgCompletions((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const cmd = commands.find((c) => c.name === slashMatch.commandName && c.source === "extension");
    if (!cmd) {
      setArgCompletions((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const timer = setTimeout(() => {
      void api
        .getCompletions(sessionId, slashMatch.commandName, slashMatch.prefix)
        .then((res) => {
          setArgCompletions(res.items);
          setActiveMenuIndex(0);
        })
        .catch(() => setArgCompletions((prev) => (prev.length === 0 ? prev : [])));
    }, 100);
    return () => clearTimeout(timer);
  }, [sessionId, slashMatch, commands]);

  useEffect(() => {
    if (!sessionId || !atMatch) {
      setFileSuggestions((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const timer = setTimeout(() => {
      void api
        .searchFiles(sessionId, atMatch.query)
        .then((res) => {
          setFileSuggestions(res.files);
          setActiveMenuIndex(0);
        })
        .catch(() => setFileSuggestions((prev) => (prev.length === 0 ? prev : [])));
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
    setActiveMenuIndex((prev) => (prev === 0 ? prev : 0));
  }, [activeCompletionCount]);

  const acceptCompletion = useCallback(
    (index: number) => {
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
    },
    [slashMatch, atMatch, argCompletions, fileSuggestions, draft, onDraftChange, textareaRef],
  );

  const dismiss = useCallback(() => {
    setCommandMenuDismissed(true);
    setArgCompletions([]);
    setFileSuggestions([]);
  }, []);

  return {
    slashMatch,
    atMatch,
    argCompletions,
    fileSuggestions,
    activeCompletionCount,
    activeMenuIndex,
    setActiveMenuIndex,
    acceptCompletion,
    dismiss,
  };
}
