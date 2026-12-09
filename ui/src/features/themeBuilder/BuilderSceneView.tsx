import {
  memo,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type Ref,
  type UIEvent,
} from "react";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { cx } from "@/shared/ui/kit";
import { Part, SceneInspectProvider, type SceneInspectState } from "./BuilderScenePart";
import {
  SceneCommandLine,
  SceneDiff,
  SceneEditor,
  SceneGraph,
  SceneRail,
  SceneSidebar,
  SceneTabs,
  SceneTerminal,
} from "./BuilderSceneIde";
import {
  SceneControls,
  SceneDialog,
  SceneMenu,
  SceneScroller,
  SceneSignals,
  SceneText,
  SceneToast,
} from "./BuilderSceneKit";
import type { BuilderLayout } from "./builderTypes";
import { isScenePart, type ScenePartId } from "./sceneTokens";

/**
 * Body text of the sans surface, as `body` in `app/globals.css` sets it.
 * Constants that read the compiled variables, with today's values as the
 * fallbacks, so the scene starts from the same text the page has.
 */
const BODY_TEXT: CSSProperties = {
  fontWeight: "var(--ui-font-sans-weight, 400)",
  fontFeatureSettings: 'var(--ui-font-sans-features, "cv02", "cv03", "cv04", "ss01")',
  fontVariantLigatures: "var(--ui-font-sans-ligatures, normal)",
  letterSpacing: "var(--ui-font-sans-tracking, -0.003em)",
};

/** The desktop scene: an IDE window, then the kit on cards. Columns follow the scene's width. */
function DesktopScene({ compiled }: { compiled: CompiledScheme }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      <div className="flex h-[32rem] min-w-0 overflow-hidden rounded-panel border">
        <SceneRail className="hidden @sm:flex" />
        <SceneSidebar className="hidden w-52 shrink-0 border-e @2xl:flex" />
        <div className="flex min-w-0 flex-1 flex-col">
          <SceneTabs />
          <SceneEditor className="min-h-0 flex-1" />
          <div className="flex shrink-0 flex-col border-t">
            <SceneTerminal terminal={compiled.terminal} />
            <div className="border-t p-2">
              <SceneCommandLine />
            </div>
          </div>
        </div>
      </div>
      <div className="grid gap-4 @3xl:grid-cols-2">
        <SceneDiff />
        <SceneGraph />
        <SceneControls />
        <div className="flex min-w-0 flex-col gap-4">
          <SceneText />
          <SceneSignals />
        </div>
        <SceneDialog scheme={compiled.scheme} />
        <div className="flex min-w-0 flex-col gap-4 @lg:flex-row @lg:items-start">
          <SceneMenu />
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <SceneToast />
            <SceneScroller />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The phone scene: the same parts stacked, the terminal first, as a phone opens. */
function PhoneScene({ compiled }: { compiled: CompiledScheme }) {
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="overflow-hidden rounded-panel border">
        <SceneTabs />
        <SceneTerminal terminal={compiled.terminal} rows="short" />
        <div className="border-t p-2">
          <SceneCommandLine />
        </div>
      </div>
      <SceneEditor className="rounded-panel border" />
      <SceneSidebar className="flex rounded-panel border" />
      <SceneDiff />
      <SceneGraph />
      <SceneControls />
      <SceneText />
      <SceneSignals />
      <SceneDialog scheme={compiled.scheme} />
      <SceneMenu />
      <SceneToast />
      <SceneScroller />
    </div>
  );
}

/** The scene's elements. Kept apart, so a hover or a pick does not draw them again. */
const SceneContent = memo(function SceneContent({
  compiled,
  layout,
}: {
  compiled: CompiledScheme;
  layout: BuilderLayout;
}) {
  return layout === "phone" ? (
    <PhoneScene compiled={compiled} />
  ) : (
    <DesktopScene compiled={compiled} />
  );
});

/** The part under an event target, from its `data-scene-part`. */
function partAt(target: EventTarget | null): ScenePartId | null {
  if (!(target instanceof Element)) return null;
  const id = target.closest<HTMLElement>("[data-scene-part]")?.dataset.scenePart;
  return id && isScenePart(id) ? id : null;
}

export interface SceneViewProps {
  /** The theme to draw. Only its compiled variables reach the scene. */
  compiled: CompiledScheme;
  layout: BuilderLayout;
  /** Which version this is, such as Draft or Saved. Screen readers hear it. */
  side: string;
  inspecting: boolean;
  /** Parts take focus in inspect mode. Off for the base side of a compare. */
  focusable: boolean;
  picked: ScenePartId | null;
  /** The token the inspector is on. */
  token: string | null;
  /** A click, a tap, or Enter on a part in inspect mode. Null for none. */
  onPick: (part: ScenePartId | null) => void;
  onScroll?: (element: HTMLElement) => void;
  ref?: Ref<HTMLElement>;
  /** Layout only. */
  className?: string;
}

/**
 * One scoped scene. The compiled variables sit as inline style on its root,
 * like `ThemePreviewCard`, so the app's utilities inside paint the theme's
 * colors, fonts, sizes and corners, and nothing outside changes. The root
 * scrolls, so even its scrollbar is the theme's.
 *
 * In inspect mode a click or a tap picks the part under it instead of
 * acting, the pointer outlines the part under it, and Enter or Space picks
 * the part that has focus.
 */
export function SceneView({
  compiled,
  layout,
  side,
  inspecting,
  focusable,
  picked,
  token,
  onPick,
  onScroll,
  ref,
  className,
}: SceneViewProps) {
  const [hovered, setHovered] = useState<ScenePartId | null>(null);
  const state = useMemo<SceneInspectState>(
    () => ({
      inspecting,
      focusable,
      picked,
      hovered: inspecting ? hovered : null,
      token,
    }),
    [inspecting, focusable, picked, hovered, token],
  );
  const style = useMemo(
    () => ({ ...compiled.vars, ...BODY_TEXT, colorScheme: compiled.scheme }) as CSSProperties,
    [compiled],
  );

  const onClickCapture = (event: MouseEvent) => {
    if (!inspecting) return;
    event.preventDefault();
    event.stopPropagation();
    onPick(partAt(event.target));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!inspecting || !focusable || (event.key !== "Enter" && event.key !== " ")) return;
    const id = event.target instanceof HTMLElement ? event.target.dataset.scenePart : undefined;
    if (!id || !isScenePart(id)) return;
    event.preventDefault();
    onPick(id);
  };

  const onPointerOver = (event: PointerEvent) => {
    if (!inspecting) return;
    const id = partAt(event.target);
    if (id !== hovered) setHovered(id);
  };

  return (
    <SceneInspectProvider value={state}>
      <Part
        part="page"
        as="div"
        ref={ref}
        role="img"
        aria-label={`Preview of ${compiled.name}, ${side}`}
        tabIndex={0}
        data-scene-root=""
        style={style}
        onClickCapture={onClickCapture}
        onKeyDown={onKeyDown}
        onPointerOver={onPointerOver}
        onPointerLeave={() => setHovered(null)}
        onScroll={onScroll && ((event: UIEvent<HTMLElement>) => onScroll(event.currentTarget))}
        className={cx(
          "@container min-h-0 min-w-0 overflow-auto overscroll-contain bg-surface-base font-sans text-text",
          inspecting && "select-none",
          className,
        )}
      >
        <SceneContent compiled={compiled} layout={layout} />
      </Part>
    </SceneInspectProvider>
  );
}
