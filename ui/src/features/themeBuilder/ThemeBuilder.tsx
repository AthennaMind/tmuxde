import { useId, useState } from "react";
import { ChevronLeft, Palette, Plus, SlidersHorizontal } from "lucide-react";
import { openThemeBuilder } from "@/features/settings/settingsViewStore";
import { childThemes } from "@/features/theming/themeEditing";
import { useThemingStore } from "@/features/theming/themingStore";
import { Button, Callout, IssueList, cx } from "@/shared/ui/kit";
import { BuilderDialogs, type BuilderConfirm } from "./BuilderDialogs";
import { BuilderHeader } from "./BuilderHeader";
import { BuilderPanels } from "./BuilderPanels";
import { BuilderScene } from "./BuilderScene";
import { hasUnsavedWork } from "./builderSession";
import type { BuilderTheme } from "./builderTheme";
import type { BuilderLayout } from "./builderTypes";
import { useThemeBuilderStore } from "./themeBuilderStore";
import { useBuilderKeys } from "./useBuilderKeys";
import { useBuilderPreview } from "./useBuilderPreview";
import { useBuilderTheme } from "./useBuilderTheme";

export interface ThemeBuilderProps {
  layout: BuilderLayout;
  /** Phone: Back leaves the builder. The drafts stay for later. */
  onBack?: () => void;
  /** The session ended, after a delete left no draft. */
  onClose: () => void;
  /** Layout only. */
  className?: string;
}

/**
 * The theme builder: a header bar, a control column and a live preview.
 * Desktop puts the controls in a column beside the preview. A phone stacks
 * them, with the preview in a strip on top that the header can hide.
 *
 * Drafts, history and options live in `themeBuilderStore.ts`, so they
 * outlive this view. While mounted, the active draft shows on the whole
 * app when its scheme is on screen. Unmount restores the saved theme.
 */
export function ThemeBuilder({ layout, onBack, onClose, className }: ThemeBuilderProps) {
  useBuilderPreview();
  useBuilderKeys();
  const view = useBuilderTheme();
  const dark = useBuilderTheme("dark");
  const light = useBuilderTheme("light");
  const drafts = useThemeBuilderStore((s) => s.drafts);
  const active = useThemeBuilderStore((s) => s.active);
  const linked = useThemeBuilderStore((s) => s.linked);
  const compare = useThemeBuilderStore((s) => s.compare);
  const inspecting = useThemeBuilderStore((s) => s.inspecting);
  const inspected = useThemeBuilderStore((s) => s.inspected);
  const phonePreview = useThemeBuilderStore((s) => s.phonePreview);
  const busy = useThemeBuilderStore((s) => s.busy);
  const pending = useThemeBuilderStore((s) => s.pending);
  const themes = useThemingStore((s) => s.themes);
  const selection = useThemingStore((s) => s.selection);
  const documentIssues = useThemingStore((s) => s.documentIssues);
  const [confirm, setConfirm] = useState<BuilderConfirm | null>(null);
  const previewId = useId();
  const store = useThemeBuilderStore.getState;

  if (!view) return <EmptyBuilder layout={layout} onBack={onBack} className={className} />;

  const views = [dark, light].filter((entry): entry is BuilderTheme => entry !== null);
  const errors = views.filter((entry) => entry.errors).length;
  // Names of the drafts whose saved theme changed elsewhere, which may be the pair's other side.
  const conflicts = views.filter((entry) => entry.conflicted).map((entry) => entry.shown.name);
  const unsaved = hasUnsavedWork({ drafts, active, linked }, themes);
  const inUse = views.every(
    (entry) =>
      entry.draft.savedId !== null &&
      (entry.scheme === "dark" ? selection.darkTheme : selection.lightTheme) ===
        entry.draft.savedId,
  );
  const canSave = errors === 0 && busy === null && (unsaved || !inUse);
  const saveHint =
    errors > 0 ? "Fix the errors to save." : canSave ? undefined : "Nothing to save.";

  const save = async (options: { overwrite?: boolean; repair?: boolean } = {}) => {
    setConfirm(null);
    const result = await store().save(options);
    if (result === "confirmOverwrite") setConfirm({ kind: "overwrite" });
    else if (result === "confirmRepair")
      setConfirm({ kind: "repair", overwrite: !!options.overwrite });
  };

  const remove = async () => {
    const result = await store().remove();
    setConfirm(null);
    if (result === "closed") onClose();
  };

  const scene = (
    <BuilderScene
      compiled={view.compiled}
      base={view.base}
      compare={compare}
      inspecting={inspecting}
      inspected={inspected}
      onInspect={(element) => store().inspect(element)}
      layout={layout}
      className="h-full"
    />
  );

  const controls = (
    <>
      <BuilderProblems view={view} otherErrors={errors - (view.errors ? 1 : 0)} />
      <BuilderPanels
        layout={layout}
        scheme={view.scheme}
        draft={view.draft}
        shown={view.shown}
        compiled={view.compiled}
        parent={view.parent}
        issues={view.issues}
        themes={themes}
      />
    </>
  );

  return (
    <div
      className={cx("flex min-h-0 flex-col bg-surface-base text-text", className)}
      data-theme-builder={layout}
    >
      <BuilderHeader
        layout={layout}
        onBack={onBack}
        view={view}
        bothSchemes={views.length === 2}
        unsaved={unsaved}
        canSave={canSave}
        saveHint={saveHint}
        previewId={previewId}
        onSave={() => void save()}
        onDiscard={() => setConfirm({ kind: "discard" })}
        onDelete={() => setConfirm({ kind: "delete" })}
      />
      {conflicts.length > 0 && (
        <div className="shrink-0 border-b border-line px-3 py-2">
          <Callout tone="warning">
            {conflicts.length === 1 && conflicts[0] === view.shown.name
              ? "This theme changed"
              : `${conflicts.join(" and ")} changed`}{" "}
            in another browser after you opened it. Save asks before it replaces that version with
            yours. Discard shows the new version.
          </Callout>
        </div>
      )}
      {layout === "desktop" ? (
        <div className="flex min-h-0 flex-1">
          <aside
            aria-label="Theme controls"
            className="w-95 max-w-[45%] shrink-0 overflow-y-auto overscroll-contain border-e border-line"
          >
            {controls}
          </aside>
          <section aria-label="Preview" className="relative min-w-0 flex-1 overflow-auto">
            {scene}
          </section>
        </div>
      ) : (
        <>
          {/* Stays in the tree while hidden, so the header toggle always controls it. */}
          <section
            id={previewId}
            aria-label="Preview"
            hidden={!phonePreview}
            className="relative h-[38dvh] shrink-0 overflow-hidden border-b border-line"
          >
            {phonePreview && scene}
          </section>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
            {controls}
          </div>
        </>
      )}
      <BuilderDialogs
        confirm={confirm}
        onDismiss={() => setConfirm(null)}
        name={view.shown.name}
        conflicts={conflicts}
        unsaved={view.draft.savedId === null}
        paired={views.length === 2}
        childCount={
          view.draft.savedId === null ? 0 : childThemes(themes, view.draft.savedId).length
        }
        documentIssues={documentIssues}
        deleting={busy === "delete"}
        pendingOpen={pending !== null}
        onDiscard={() => store().discard()}
        onDelete={() => void remove()}
        onSave={(options) => void save(options)}
        onConfirmOpen={() => store().confirmPending()}
        onCancelOpen={() => store().cancelPending()}
      />
    </div>
  );
}

/** Problems of the active draft. Errors are why Save is off. */
function BuilderProblems({ view, otherErrors }: { view: BuilderTheme; otherErrors: number }) {
  if (view.issues.length === 0 && otherErrors === 0) return null;
  return (
    <section aria-label="Problems" className="space-y-2 border-b border-line px-4 py-3">
      <p className="text-ui-sm leading-5 text-text-muted">
        {view.errors
          ? "Fix the errors to save. Warnings do not stop Save."
          : "Warnings do not stop Save."}
        {otherErrors > 0 && " The other theme of the pair has errors too."}
      </p>
      <IssueList issues={view.issues} />
    </section>
  );
}

/** Nothing open, as after a reload with no stored session or a dropped draft. */
function EmptyBuilder({
  layout,
  onBack,
  className,
}: {
  layout: BuilderLayout;
  onBack?: () => void;
  className?: string;
}) {
  return (
    <div className={cx("flex min-h-0 flex-col bg-surface-base text-text", className)}>
      {onBack && (
        <div className="flex min-h-bar shrink-0 items-center border-b border-line px-2">
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            aria-label="Theming, back"
            onClick={onBack}
          >
            Back
          </Button>
        </div>
      )}
      <div
        className={cx(
          "flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center",
          layout === "phone" ? "py-10" : "py-16",
        )}
      >
        <Palette aria-hidden className="size-7 text-text-faint" />
        <p className="font-chrome text-ui-md text-text">No theme open</p>
        <p className="max-w-sm text-ui-sm leading-5 text-text-muted">
          Start a new theme, or customize the theme on screen.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={Plus}
            onClick={() => openThemeBuilder({ kind: "new" })}
          >
            New theme
          </Button>
          <Button
            size="sm"
            icon={SlidersHorizontal}
            onClick={() => openThemeBuilder({ kind: "theme", themeId: null })}
          >
            Customize current theme
          </Button>
        </div>
      </div>
    </div>
  );
}
