import type { ReactNode, Ref } from "react";
import { cx } from "./cx";
import { isTranslucent, swatchColor } from "./swatchColor";

export type SwatchSize = "sm" | "md" | "tile";

export interface SwatchProps {
  /**
   * `#rrggbb` or `#rrggbbaa` from our own color math. Anything else, or
   * null, draws an empty dashed swatch.
   */
  color: string | null;
  /** Accessible name. A button reads it, a decorative swatch is hidden. */
  label: string;
  /** Tooltip on hover, such as the full palette key a narrow tile cuts. */
  title?: string;
  /** Text on a tile, such as a palette key. */
  children?: ReactNode;
  /** Hex for the text on a tile. Callers pick one that reads on the fill. */
  textColor?: string;
  /** `sm` sits in a row, `md` beside a field, `tile` is a palette tile with text. */
  size?: SwatchSize;
  /** The value is inherited, not set here. The edge is dashed. */
  inherited?: boolean;
  /** Marks the chosen swatch of a set with a ring and aria-pressed. */
  selected?: boolean;
  /** Makes the swatch a button. Without it the swatch is decorative. */
  onClick?: () => void;
  disabled?: boolean;
  /** Layout only: margin, width or grid placement. */
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

const SIZE: Record<SwatchSize, string> = {
  sm: "size-5",
  md: "size-control pointer-coarse:size-touch",
  // The caller sets the width, such as w-full in a grid cell.
  tile: "h-12 min-w-0 pointer-coarse:h-touch",
};

/**
 * One color as a filled box, over a checkerboard so alpha shows. As a
 * button it picks or opens that color. Only our own hex paints, never
 * typed text. A button swatch reaches 44px on a coarse pointer.
 */
export function Swatch({
  color,
  label,
  title,
  children,
  textColor,
  size = "md",
  inherited = false,
  selected,
  onClick,
  disabled,
  className,
  ref,
}: SwatchProps) {
  const fill = swatchColor(color);
  const ink = swatchColor(textColor);
  const classes = cx(
    "relative isolate inline-flex shrink-0 items-end overflow-hidden rounded-control border",
    fill ? (inherited ? "border-dashed border-line-strong" : "border-line-control") : "",
    !fill && "border-dashed border-line-strong bg-surface-sunken",
    fill && isTranslucent(fill) && "bg-checkerboard",
    SIZE[size],
    // A small swatch in a row still takes the whole touch target.
    onClick && size === "sm" && "pointer-coarse:size-touch",
    className,
  );
  const body = (
    <>
      {fill && (
        <span aria-hidden className="absolute inset-0 -z-10" style={{ backgroundColor: fill }} />
      )}
      {children !== undefined && (
        <span
          aria-hidden
          className="min-w-0 truncate px-1.5 pb-1 font-mono text-ui-xs"
          style={ink ? { color: ink } : undefined}
        >
          {children}
        </span>
      )}
    </>
  );
  if (!onClick) {
    return (
      <span aria-hidden title={title} className={classes}>
        {body}
      </span>
    );
  }
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        classes,
        "cursor-pointer transition-[scale] duration-150 active:scale-[0.97]",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
        "focus-visible:outline-focus focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
        "aria-pressed:ring-2 aria-pressed:ring-brand aria-pressed:ring-offset-2",
        "aria-pressed:ring-offset-surface-base disabled:cursor-not-allowed disabled:opacity-50",
      )}
    >
      {body}
    </button>
  );
}
