import { useEffect, useMemo, useState } from "react";
import { useThemeMode } from "@/theme/useTheme";
import { useThemingStore } from "@/features/theming/themingStore";
import { mermaidLook, mermaidLookKey, renderMermaid, type MermaidLook } from "./mermaid";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";

export function MarkdownMermaid({ source }: { source: string }) {
  const { resolvedTheme } = useThemeMode();
  const compiled = useThemingStore((state) => state.compiled[resolvedTheme]);
  const next = useMemo(() => mermaidLook(compiled), [compiled]);
  // The look as one object per key. A compile that changes nothing Mermaid
  // reads, such as a terminal color, keeps it and renders nothing.
  const [look, setLook] = useState<{ key: string; value: MermaidLook }>(() => ({
    key: mermaidLookKey(next),
    value: next,
  }));
  const nextKey = mermaidLookKey(next);
  if (look.key !== nextKey) setLook({ key: nextKey, value: next });
  const [result, setResult] = useState<{
    source: string;
    key: string;
    url?: string;
    failed?: boolean;
  }>();
  useEffect(() => {
    let cancelled = false;
    const { key, value } = look;
    void renderMermaid(source, value, () => cancelled).then(
      (url) => {
        if (!cancelled) setResult({ source, key, url });
      },
      () => {
        if (!cancelled) setResult({ source, key, failed: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, look]);
  // A new look keeps the last image of this source until its own arrives,
  // so a theme change does not collapse the diagram.
  const current = result?.source === source ? result : undefined;

  return (
    <figure className="overflow-hidden rounded-md border bg-surface-sunken">
      {current?.url ? (
        <div className="overflow-x-auto p-3">
          <img src={current.url} alt="Mermaid diagram" className="w-full" />
        </div>
      ) : (
        <p role="status" className="px-3 pt-3 text-sm text-text-muted">
          {current?.failed
            ? "Could not render Mermaid diagram. Check source below."
            : "Rendering diagram…"}
        </p>
      )}
      {current?.url ? (
        <details className="px-3 pb-3">
          <summary className="cursor-pointer text-sm text-text-muted">Diagram source</summary>
          <MarkdownCodeBlock language="mermaid" source={source} />
        </details>
      ) : (
        <div className="px-3 pb-3">
          <MarkdownCodeBlock language="mermaid" source={source} />
        </div>
      )}
    </figure>
  );
}
