import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyFailureReason, copyText } from "@/shared/clipboard";
import { useAlertStore } from "@/shared/alertStore";
import { RepositorySyntaxLine } from "@/features/repository/RepositorySyntaxLine";
import { useCodeSyntax } from "@/features/repository/useSyntaxTokens";

/** A fenced block in a Markdown preview: language label, copy, Shiki colors. */
export function MarkdownCodeBlock({ language, source }: { language?: string; source: string }) {
  const text = source.replace(/\n$/, "");
  const lines = text.split("\n");
  const tokens = useCodeSyntax(language, text);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <figure className="markdown-code overflow-hidden rounded-md border bg-surface-sunken">
      <div className="flex h-8 items-center justify-between border-b ps-3 pe-1 text-code-meta text-text-muted pointer-coarse:h-11">
        <span>{language || "text"}</span>
        <button
          type="button"
          onClick={() => {
            void copyText(text).then((ok) => {
              setCopied(ok);
              // The button says nothing on failure. The alert says why.
              if (!ok) useAlertStore.getState().push("error", copyFailureReason());
            });
          }}
          aria-label={copied ? "Copied code" : "Copy code"}
          className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-focus-thin focus-visible:ring-focus-ring pointer-coarse:h-10"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span aria-hidden="true">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-3 font-mono text-code">
        <code>
          {lines.map((line, index) => (
            <span key={index} className="block">
              <RepositorySyntaxLine line={line} tokens={tokens?.[index]} />
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
