import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { contrastReport } from "@/features/theming/contrastReport";
import type { ThemeDraft } from "@/features/theming/themeDraft";
import { scrollWithin } from "@/shared/scrollWithin";
import { Badge } from "@/shared/ui/kit";
import { Disclosure } from "@/shared/ui/kit/Disclosure";
import { BuilderPanelAdvanced } from "./BuilderPanelAdvanced";
import { BuilderPanelContrast } from "./BuilderPanelContrast";
import type { PanelProps } from "./BuilderPanelFields";
import { BuilderPanelJson } from "./BuilderPanelJson";
import { BuilderPanelLayout } from "./BuilderPanelLayout";
import { BuilderPanelPalette } from "./BuilderPanelPalette";
import { BuilderPanelRoles } from "./BuilderPanelRoles";
import { BuilderPanelShadows } from "./BuilderPanelShadows";
import { BuilderPanelStart } from "./BuilderPanelStart";
import { BuilderPanelTerminal } from "./BuilderPanelTerminal";
import { BuilderPanelTypography } from "./BuilderPanelTypography";
import { BUILDER_PANELS, type BuilderLayout, type BuilderPanelId } from "./builderTypes";
import { issueCounts, tokenTarget } from "./panelModel";
import { useThemeBuilderStore } from "./themeBuilderStore";

export interface BuilderPanelsProps {
  layout: BuilderLayout;
  /** The active scheme. Edits go to `useThemeBuilderStore.getState().edit(scheme, change, key)`. */
  scheme: ThemeScheme;
  /** The draft as edited. Empty strings mean unset. */
  draft: ThemeDraft;
  /** The draft as it previews and saves: clean and named. */
  shown: ThemeEntry;
  /** The draft compiled. */
  compiled: CompiledScheme;
  /** The parent compiled, for the values unset fields inherit. */
  parent: CompiledScheme;
  /** Problems of the draft. Errors block Save. Paths name fields, such as `colors.text`. */
  issues: DocumentIssue[];
  /** Saved user themes. */
  themes: readonly ThemeEntry[];
}

const TITLES: Readonly<Record<BuilderPanelId, string>> = {
  start: "Start",
  palette: "Palette",
  roles: "Roles",
  contrast: "Contrast",
  typography: "Typography",
  layout: "Layout",
  shadows: "Shadows",
  terminal: "Terminal",
  advanced: "Advanced",
  json: "JSON",
};

/** Id of a panel's section, for links and scrolls. */
function sectionId(panel: BuilderPanelId): string {
  return `theme-builder-${panel}`;
}

function CountBadge({ count, noun }: { count: number; noun: string }) {
  if (count === 0) return null;
  return (
    <Badge size="sm" tone="warning">
      {count}
      <span className="sr-only">
        {" "}
        {noun}
        {count === 1 ? "" : "s"}
      </span>
    </Badge>
  );
}

/**
 * The control column: Start, Palette, Roles, Contrast, Typography, Layout,
 * Shadows, Terminal, Advanced and JSON, each a section that opens and
 * closes. Open sections live in the builder store, so they survive a
 * scheme switch and a reload of the view. A section header counts the
 * issues in it, and Contrast counts failing pairs.
 *
 * Every edit goes through the store, so Undo covers it. Typography and
 * Layout edit both sides of a linked pair. A reveal from the inspector or
 * the Contrast panel scrolls to its section, or to a token's row, and
 * focuses it.
 *
 * Start comes first for a new theme. For a saved one it moves to the end,
 * as a way to begin another theme.
 */
export function BuilderPanels({
  layout,
  scheme,
  draft,
  shown,
  compiled,
  parent,
  issues,
  themes,
}: BuilderPanelsProps) {
  const openPanels = useThemeBuilderStore((s) => s.openPanels);
  const reveal = useThemeBuilderStore((s) => s.reveal);
  const rootRef = useRef<HTMLDivElement>(null);
  // A reveal made before this column mounted is old news.
  const handled = useRef(reveal?.seq ?? 0);
  const counts = issueCounts(issues);
  const report = useMemo(() => contrastReport(compiled.colors), [compiled]);
  const order: BuilderPanelId[] =
    draft.savedId === null
      ? [...BUILDER_PANELS]
      : [...BUILDER_PANELS.filter((panel) => panel !== "start"), "start"];

  useEffect(() => {
    if (!reveal || reveal.seq === handled.current) return;
    handled.current = reveal.seq;
    let frame = 0;
    // Two frames: the section renders its rows, then the column lays out.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root) return;
        const row = reveal.token
          ? root.querySelector<HTMLElement>(tokenTarget(reveal.panel, reveal.token))
          : null;
        const target = row ?? root.querySelector<HTMLElement>(`#${sectionId(reveal.panel)}`);
        if (!target) return;
        const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        // The control column only. On a phone the builder sits in a host that clips.
        scrollWithin(target, row ? "center" : "start", still ? "auto" : "smooth");
        target
          .querySelector<HTMLElement>("button, input, [tabindex]")
          ?.focus({ preventScroll: true });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  const props: PanelProps = {
    layout,
    scheme,
    draft,
    theme: draft.theme,
    shown,
    compiled,
    parent,
    issues,
    themes,
    edit: (change, coalesceKey) =>
      useThemeBuilderStore.getState().edit(scheme, change, coalesceKey),
  };
  // Type and layout are shared by both sides of a linked pair.
  const shared: PanelProps = {
    ...props,
    edit: (change, coalesceKey) => useThemeBuilderStore.getState().editShared(change, coalesceKey),
  };

  const body = (panel: BuilderPanelId): ReactNode => {
    switch (panel) {
      case "start":
        return <BuilderPanelStart {...props} />;
      case "palette":
        return <BuilderPanelPalette {...props} />;
      case "roles":
        return <BuilderPanelRoles {...props} />;
      case "contrast":
        return <BuilderPanelContrast {...props} report={report} />;
      case "typography":
        return <BuilderPanelTypography {...shared} />;
      case "layout":
        return <BuilderPanelLayout {...shared} />;
      case "shadows":
        return <BuilderPanelShadows {...props} />;
      case "terminal":
        return <BuilderPanelTerminal {...props} />;
      case "advanced":
        return <BuilderPanelAdvanced {...props} />;
      case "json":
        return <BuilderPanelJson {...props} />;
    }
  };

  return (
    <div ref={rootRef} data-builder-scheme={scheme}>
      {order.map((panel) => (
        <div key={panel} data-builder-panel={panel}>
          <Disclosure
            id={sectionId(panel)}
            title={
              panel === "start" && draft.savedId !== null ? "Start a new theme" : TITLES[panel]
            }
            open={openPanels.includes(panel)}
            onOpenChange={(open) => useThemeBuilderStore.getState().setPanelOpen(panel, open)}
            badge={
              panel === "contrast" ? (
                <CountBadge count={report.failing} noun="failing pair" />
              ) : (
                <CountBadge count={counts[panel] ?? 0} noun="issue" />
              )
            }
          >
            {/* Keyed by scheme, so local state such as a selected color starts over on a switch. */}
            <div key={scheme}>{body(panel)}</div>
          </Disclosure>
        </div>
      ))}
    </div>
  );
}
