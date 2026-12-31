import { AnsiUp } from "ansi_up";
import { memo, useMemo } from "react";

interface Props {
  text: string;
  className?: string;
}

export const AnsiView = memo(function AnsiView({ text, className = "" }: Props) {
  const html = useMemo(() => {
    const converter = new AnsiUp();
    converter.escape_html = true;
    converter.use_classes = false;
    return converter.ansi_to_html(text);
  }, [text]);
  return (
    <pre
      className={`font-mono whitespace-pre-wrap break-words m-0 ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
