import { createContext, useContext, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { cx } from "@/shared/ui/kit";
import { SCENE_PARTS, partAttributes, type ScenePartId } from "./sceneTokens";

/** What a scene shows of inspect mode. */
export interface SceneInspectState {
  inspecting: boolean;
  /** Parts take focus in inspect mode. Off for the base side of a compare. */
  focusable: boolean;
  /** The part the inspector shows. */
  picked: ScenePartId | null;
  /** The part under the pointer. */
  hovered: ScenePartId | null;
  /** The token the inspector is on. Other parts it paints get an outline. */
  token: string | null;
  /**
   * The one part Tab reaches, so the scene is one tab stop. Arrow keys
   * move between parts. Focus on a part makes it the tab stop.
   */
  tabStop: ScenePartId;
}

const IDLE: SceneInspectState = {
  inspecting: false,
  focusable: false,
  picked: null,
  hovered: null,
  token: null,
  tabStop: "page",
};

const SceneInspectContext = createContext<SceneInspectState>(IDLE);

/** Inspect state for every part below it. */
export function SceneInspectProvider({
  value,
  children,
}: {
  value: SceneInspectState;
  children: ReactNode;
}) {
  return <SceneInspectContext value={value}>{children}</SceneInspectContext>;
}

type InspectMark = "picked" | "hover" | "shared";

function markOf(state: SceneInspectState, part: ScenePartId): InspectMark | undefined {
  if (!state.inspecting) return undefined;
  if (state.picked === part) return "picked";
  if (state.hovered === part) return "hover";
  // The page holds everything, so an outline there would say nothing.
  if (state.token && part !== "page" && SCENE_PARTS[part].tokens.includes(state.token)) {
    return "shared";
  }
  return undefined;
}

/**
 * Outlines of inspect mode, drawn in the draft's focus ring color. Inset,
 * so a part inside a clipped box still shows its whole outline. The picked
 * part is solid, the hovered one dashed, other uses of the token faint.
 * The picked, hovered and focused part also get an inner band in the base
 * surface color, so the mark shows on a fill as bright as the ring, such as
 * the primary button.
 */
const INSPECTABLE =
  "cursor-pointer data-inspect:-outline-offset-2 focus-visible:-outline-offset-2 " +
  "focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-surface-base " +
  "data-[inspect=picked]:outline-2 data-[inspect=picked]:outline-solid " +
  "data-[inspect=picked]:outline-focus-ring data-[inspect=picked]:ring-4 " +
  "data-[inspect=picked]:ring-inset data-[inspect=picked]:ring-surface-base " +
  "data-[inspect=hover]:outline-2 data-[inspect=hover]:outline-dashed " +
  "data-[inspect=hover]:outline-focus-ring data-[inspect=hover]:ring-4 " +
  "data-[inspect=hover]:ring-inset data-[inspect=hover]:ring-surface-base " +
  "data-[inspect=shared]:outline-1 data-[inspect=shared]:outline-dashed " +
  "data-[inspect=shared]:outline-focus-ring/60";

type PartTag = "div" | "span" | "p" | "li" | "ul" | "code";

export interface PartProps extends Omit<
  HTMLAttributes<HTMLElement>,
  "className" | "children" | "role" | "id"
> {
  part: ScenePartId;
  /** Role while the part is not a button of inspect mode, such as `img` on the scene root. */
  role?: "img";
  as?: PartTag;
  /**
   * Another element of a part already in the scene, such as the second
   * keyword. It shows the same outlines, but takes no focus of its own.
   */
  repeat?: boolean;
  /** Look of the mock element. Only the draft's variables reach it. */
  className?: string;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
}

/**
 * One element of the scene that paints with tokens. It carries its part's
 * `data-theme-tokens` and `data-theme-label`. In inspect mode it shows its
 * outline, and on a scene that takes focus it is a button that Enter or
 * Space picks. Only the scene's tab stop is in the Tab order; arrow keys
 * reach the others. The scene root handles those keys and the clicks.
 */
export function Part({
  part,
  as = "span",
  repeat = false,
  role,
  tabIndex,
  className,
  children,
  ref,
  ...rest
}: PartProps) {
  const state = useContext(SceneInspectContext);
  const mark = markOf(state, part);
  const focusable = state.inspecting && state.focusable && !repeat;
  // One tag for typing. Every option takes the same attributes here.
  const Tag = as as "span";
  return (
    <Tag
      {...rest}
      {...partAttributes(part)}
      ref={ref as Ref<HTMLSpanElement>}
      data-inspect={mark}
      role={focusable ? "button" : role}
      tabIndex={focusable ? (state.tabStop === part ? 0 : -1) : tabIndex}
      aria-label={focusable ? SCENE_PARTS[part].label : rest["aria-label"]}
      aria-pressed={focusable ? mark === "picked" : undefined}
      className={cx(className, state.inspecting && INSPECTABLE)}
    >
      {children}
    </Tag>
  );
}
