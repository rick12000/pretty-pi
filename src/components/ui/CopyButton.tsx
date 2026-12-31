import { Check, Copy } from "lucide-react";
import { useState } from "react";

interface Props {
  text: string;
  label?: string;
  showLabel?: boolean;
  className?: string;
}

export function CopyButton({ text, label = "Copy", showLabel = false, className = "" }: Props) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), showLabel ? 1600 : 1500);
      })
      .catch(() => {});
  };

  if (showLabel) {
    return (
      <button
        type="button"
        onClick={handleCopy}
        className={`inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors ${className}`}
      >
        {copied ? <Check className="w-3 h-3 text-[var(--success)]" /> : <Copy className="w-3 h-3" />}
        <span>{copied ? "Copied" : label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      aria-label={label}
      onClick={handleCopy}
      className={`p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors ${className}`}
    >
      {copied ? (
        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
      ) : (
        <Copy className="w-3.5 h-3.5" />
      )}
    </button>
  );
}
