import {
  memo,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type Ref,
  type UIEvent,
} from "react";
import type { ThemeSettingKey } from "@/features/settings/settingsBridge";
import { useThemeSettingSources } from "@/features/settings/useThemeSettingSources";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { useThemingStore } from "@/features/theming/themingStore";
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
import { sceneTextVars, type DeviceText } from "./sceneText";
import { isScenePart, partsNear, type PartBox, type ScenePartId } from "./sceneTokens";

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

/**
 * The user's own text settings, each while it wins over the theme. The
 * scene draws them in place of the draft's values, as this device would,
 * and the Typography panel says so beside each one.
 */
function useDeviceText(): DeviceText {
  const sources = useThemeSettingSources();
  const codeWeight = useTerminalStore((s) => s.codeWeight);
  const size = useTerminalStore((s) => s.fontSize);
  const weight = useTerminalStore((s) => s.terminalWeight);
  const boldWeight = useTerminalStore((s) => s.terminalBoldWeight);
  const lineHeight = useTerminalStore((s) => s.terminalLineHeight);
  const letterSpacing = useTerminalStore((s) => s.terminalLetterSpacing);
  // Only values the user set are here, see `ThemeSettingOverrides`.
  const overrides = useThemingStore((s) => s.settings);
  return useMemo(() => {
    const own = <T,>(key: ThemeSettingKey, value: T) =>
      sources[key] === "custom" ? value : undefined;
    return {
      code: {
        weight: own("editor.fontWeight", codeWeight),
        lineHeight: overrides.codeLineHeight,
        letterSpacing: overrides.codeLetterSpacing,
        ligatures: overrides.codeLigatures,
      },
      terminal: {
        size: own("terminal.fontSize", size),
        weight: own("terminal.fontWeight", weight),
        boldWeight: own("terminal.boldWeight", boldWeight),
        lineHeight: own("terminal.lineHeight", lineHeight),
        letterSpacing: own("terminal.letterSpacing", letterSpacing),
      },
    };
  }, [sources, codeWeight, size, weight, boldWeight, lineHeight, letterSpacing, overrides]);
}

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

/** Keys that move focus between the parts of a scene in inspect mode. */
const PART_MOVES: Readonly<Record<string, "next" | "previous" | "first" | "last">> = {
  ArrowDown: "next",
  ArrowRight: "next",
  ArrowUp: "previous",
  ArrowLeft: "previous",
  Home: "first",
  End: "last",
};

/** The parts of a scene that take focus and show, in page order, the root first. */
function focusableParts(root: HTMLElement): HTMLElement[] {
  const parts = root.querySelectorAll<HTMLElement>('[data-scene-part][role="button"]');
  return [root, ...parts].filter((part) => part.getClientRects().length > 0);
}

/** The part under an event target, from its `data-scene-part`. */
function partAt(target: EventTarget | null): ScenePartId | null {
  if (!(target instanceof Element)) return null;
  const id = target.closest<HTMLElement>("[data-scene-part]")?.dataset.scenePart;
  return id && isScenePart(id) ? id : null;
}

/** The boxes of every part a scene shows. Parts that take no room are left out. */
function partBoxes(root: HTMLElement): PartBox[] {
  const boxes: PartBox[] = [];
  for (const element of root.querySelectorAll<HTMLElement>("[data-scene-part]")) {
    const id = element.dataset.scenePart;
    if (!id || !isScenePart(id)) continue;
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
    if (width === 0 && height === 0) continue;
    boxes.push({ part: id, left, top, right, bottom });
  }
  return boxes;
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
  /**
   * A click, a tap, or Enter on a part in inspect mode. Null for none. A
   * tap on a coarse pointer also passes the parts within a finger's reach.
   */
  onPick: (part: ScenePartId | null, nearby?: ScenePartId[]) => void;
  onScroll?: (element: HTMLElement) => void;
  ref?: Ref<HTMLElement>;
  /** Layout only. */
  className?: string;
}

/**
 * One scoped scene. The compiled variables sit as inline style on its root,
 * like `ThemePreviewCard`, so the app's utilities inside paint the theme's
 * colors, fonts, sizes and corners, and nothing outside changes. The root
 * scrolls, so even its scrollbar is the theme's. Text settings the user
 * set win over the theme there too, see `sceneTextVars`.
 *
 * In inspect mode a click or a tap picks the part under it instead of
 * acting, the pointer outlines the part under it, and Enter or Space picks
 * the part that has focus. The scene is one tab stop: arrow keys, Home and
 * End move between parts, and Tab goes on to the inspector.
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
  const [tabStop, setTabStop] = useState<ScenePartId>("page");
  /** The kind of the last pointer down, so a click knows whether a finger made it. */
  const pointer = useRef<string | null>(null);
  const state = useMemo<SceneInspectState>(
    () => ({
      inspecting,
      focusable,
      picked,
      hovered: inspecting ? hovered : null,
      token,
      tabStop,
    }),
    [inspecting, focusable, picked, hovered, token, tabStop],
  );
  const device = useDeviceText();
  const style = useMemo(
    () =>
      ({
        ...compiled.vars,
        ...sceneTextVars(compiled.fonts, device),
        ...BODY_TEXT,
        colorScheme: compiled.scheme,
      }) as CSSProperties,
    [compiled, device],
  );

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!inspecting) return;
    event.preventDefault();
    event.stopPropagation();
    const part = partAt(event.target);
    // A finger covers small parts. The inspector then lists every part in reach.
    const touch = pointer.current === "touch" || pointer.current === "pen";
    const nearby =
      touch && part !== null
        ? partsNear(partBoxes(event.currentTarget), event.clientX, event.clientY)
        : undefined;
    onPick(part, nearby);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!inspecting || !focusable) return;
    const move = PART_MOVES[event.key];
    if (move) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const parts = focusableParts(event.currentTarget);
      const at = event.target instanceof HTMLElement ? parts.indexOf(event.target) : -1;
      const index =
        move === "first"
          ? 0
          : move === "last"
            ? parts.length - 1
            : Math.min(parts.length - 1, Math.max(0, at + (move === "next" ? 1 : -1)));
      event.preventDefault();
      parts[index]?.focus();
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    const id = event.target instanceof HTMLElement ? event.target.dataset.scenePart : undefined;
    if (!id || !isScenePart(id)) return;
    event.preventDefault();
    onPick(id);
  };

  // The part with focus is the scene's tab stop, so Tab comes back to it.
  const onFocus = (event: FocusEvent) => {
    if (!inspecting || !focusable) return;
    const id = event.target instanceof HTMLElement ? event.target.dataset.scenePart : undefined;
    if (id && isScenePart(id) && id !== tabStop) setTabStop(id);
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
        onPointerDownCapture={(event: PointerEvent) => {
          pointer.current = event.pointerType;
        }}
        onClickCapture={onClickCapture}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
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
