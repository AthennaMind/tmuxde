import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { savedVersion } from "@/features/theming/themeDraft";
import { useThemingStore } from "@/features/theming/themingStore";
import { Button, cx } from "@/shared/ui/kit";
import { BuilderInspector } from "./BuilderInspector";
import { leaveInspect } from "./inspectFocus";
import { SceneView } from "./BuilderSceneView";
import type { BuilderLayout, CompareMode, InspectedElement } from "./builderTypes";
import { SCENE_PARTS, compareLabels, partByLabel, type ScenePartId } from "./sceneTokens";
import { useThemeBuilderStore } from "./themeBuilderStore";
import { OVERLAY_SELECTOR, isTextTarget } from "./useBuilderKeys";
import { useBuilderTheme } from "./useBuilderTheme";

export interface BuilderSceneProps {
  /** The active draft compiled. Draw only from its `vars`, set on a scoped container. */
  compiled: CompiledScheme;
  /** The saved version, or the theme as it opened, compiled. Compare shows it. */
  base: CompiledScheme;
  compare: CompareMode;
  /** Clicks and taps pick an element and call `onInspect` instead of acting. */
  inspecting: boolean;
  /** The picked element, for its outline and the inspector. */
  inspected: InspectedElement | null;
  /** Pick an element, or null to clear. The frame stores it in the builder store. */
  onInspect: (element: InspectedElement | null) => void;
  /** Desktop fills the right area. Phone fits the strip above the controls. */
  layout: BuilderLayout;
  /** Layout only. */
  className?: string;
}

/**
 * Escape leaves inspect mode, from the builder or the page body. An open
 * dialog, sheet, menu or list keeps Escape for itself, and so does a text
 * field. Focus on a part goes back to its scene, since the part stops
 * taking focus. Focus in the inspector goes to the Inspect toggle, since
 * the inspector closes.
 */
function useInspectEscape(inspecting: boolean): void {
  useEffect(() => {
    if (!inspecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(OVERLAY_SELECTOR) || isTextTarget(target)) return;
      if (target && target !== document.body && !target.closest("[data-theme-builder]")) return;
      leaveInspect(target);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspecting]);
}

/** A note over the scene in the app's own look, such as which version shows. */
function SceneBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "flex min-h-row shrink-0 items-center gap-2 border-b border-line px-3 py-1 font-chrome text-ui-sm text-text-muted",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Scroll position as a share of the range, so two scenes of different heights stay in step. */
function scrollShare(element: HTMLElement): number {
  const range = element.scrollHeight - element.clientHeight;
  return range > 0 ? element.scrollTop / range : 0;
}

/**
 * The preview scene: a scoped mock of the IDE drawn only from the draft's
 * compiled variables, with inspect mode and compare.
 *
 * Inspect: the pointer outlines the part under it, and a click, a tap or
 * Enter picks it through `onInspect`. The inspector lists the picked
 * part's tokens and remaps them. It is a column beside the scene on a
 * desktop and a sheet on a phone. Other parts that use the token the
 * inspector is on get a faint outline. Escape leaves inspect mode.
 *
 * Compare: `split` draws the saved version, or the theme as it opened,
 * beside the draft, with their scroll in step. `toggle` draws one of them
 * and a button swaps. A label says which is which.
 */
export function BuilderScene({
  compiled,
  base,
  compare,
  inspecting,
  inspected,
  onInspect,
  layout,
  className,
}: BuilderSceneProps) {
  const view = useBuilderTheme();
  const themes = useThemingStore((s) => s.themes);
  const [showBase, setShowBase] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const draftRef = useRef<HTMLElement>(null);
  const baseRef = useRef<HTMLElement>(null);
  /** The scene the last sync moved, so its own scroll event does not echo back. */
  const synced = useRef<HTMLElement | null>(null);
  useInspectEscape(inspecting);

  const phone = layout === "phone";
  const labels = compareLabels(view !== null && savedVersion(view.draft, themes) !== undefined);
  const picked = inspecting && inspected ? (partByLabel(inspected.label) ?? null) : null;
  const activeToken =
    picked !== null && inspected
      ? token !== null && inspected.tokens.includes(token)
        ? token
        : (inspected.tokens[0] ?? null)
      : null;

  const pick = (part: ScenePartId | null, nearby?: ScenePartId[]) =>
    onInspect(
      part === null
        ? null
        : {
            label: SCENE_PARTS[part].label,
            tokens: [...SCENE_PARTS[part].tokens],
            ...(nearby && nearby.length > 1
              ? { nearby: nearby.map((id) => SCENE_PARTS[id].label) }
              : {}),
          },
    );

  const sync = (from: HTMLElement) => {
    if (synced.current === from) {
      synced.current = null;
      return;
    }
    const to = from === draftRef.current ? baseRef.current : draftRef.current;
    if (!to) return;
    const top = scrollShare(from) * (to.scrollHeight - to.clientHeight);
    if (Math.abs(to.scrollTop - top) < 1) return;
    synced.current = to;
    to.scrollTop = top;
  };

  const scene = {
    layout,
    inspecting,
    picked,
    token: activeToken,
    onPick: pick,
  };
  const showingBase = compare === "toggle" && showBase;

  return (
    <div className={cx("flex min-h-0 min-w-0", className)} data-builder-scene={compare}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {phone && inspecting && (
          <SceneBar>
            <p className="min-w-0 flex-1">Tap a part to see its colors.</p>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => useThemeBuilderStore.getState().setInspect(false)}
            >
              Done
            </Button>
          </SceneBar>
        )}
        {compare === "toggle" && (
          <SceneBar>
            <p className="min-w-0 flex-1 truncate" aria-live="polite">
              Showing{" "}
              <span className="font-medium text-text">
                {showingBase ? labels.base : labels.draft}
              </span>
            </p>
            <Button
              size="sm"
              variant="secondary"
              aria-pressed={showBase}
              onClick={() => setShowBase(!showBase)}
            >
              Show {labels.base.toLowerCase()}
            </Button>
          </SceneBar>
        )}
        {compare === "split" ? (
          <div className={cx("flex min-h-0 flex-1", phone ? "flex-col" : "flex-row")}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <SceneBar>{labels.base}</SceneBar>
              <SceneView
                {...scene}
                ref={baseRef}
                compiled={base}
                side={labels.base}
                focusable={false}
                onScroll={sync}
                className="flex-1"
              />
            </div>
            <div
              className={cx(
                "flex min-h-0 min-w-0 flex-1 flex-col border-line",
                phone ? "border-t" : "border-s",
              )}
            >
              <SceneBar>
                <span className="font-medium text-text">{labels.draft}</span>
              </SceneBar>
              <SceneView
                {...scene}
                ref={draftRef}
                compiled={compiled}
                side={labels.draft}
                focusable
                onScroll={sync}
                className="flex-1"
              />
            </div>
          </div>
        ) : (
          <SceneView
            {...scene}
            compiled={showingBase ? base : compiled}
            side={showingBase ? labels.base : labels.draft}
            focusable
            className="flex-1"
          />
        )}
      </div>
      {phone ? (
        <BuilderInspector
          layout="phone"
          inspected={picked !== null ? inspected : null}
          activeToken={activeToken}
          onActiveToken={setToken}
        />
      ) : (
        inspecting && (
          <BuilderInspector
            layout="desktop"
            inspected={picked !== null ? inspected : null}
            activeToken={activeToken}
            onActiveToken={setToken}
            className="w-80 max-w-[50%] shrink-0 border-s border-line"
          />
        )
      )}
    </div>
  );
}
