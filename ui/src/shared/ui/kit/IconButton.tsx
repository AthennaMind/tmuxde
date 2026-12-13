import type { ComponentPropsWithoutRef, Ref } from "react";
import { cx } from "./cx";
import { Spinner } from "./Spinner";
import type { IconType } from "./types";

export type IconButtonVariant = "ghost" | "secondary" | "primary" | "danger";
export type IconButtonSize = "sm" | "md" | "lg" | "xl";

type NativeButton = Omit<
  ComponentPropsWithoutRef<"button">,
  "className" | "children" | "aria-label" | "aria-pressed"
>;

export interface IconButtonProps extends NativeButton {
  /** Accessible name, set as aria-label. The icon is hidden, so it is required. */
  label: string;
  icon: IconType;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  /** Toggle state. Sets aria-pressed and the selected look. Keep the label constant. */
  pressed?: boolean;
  /** Busy: shows a spinner in place of the icon and ignores clicks. */
  loading?: boolean;
  /** Turns the icon itself, for a refresh that is running but still clickable. */
  spinning?: boolean;
  /** Layout only: margin, grid or flex placement. */
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

const BASE =
  "inline-flex shrink-0 items-center justify-center rounded-control border " +
  "transition-[background-color,border-color,color,scale] duration-150 ease-out " +
  "active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 " +
  "disabled:pointer-events-none disabled:opacity-40";

const VARIANT: Record<IconButtonVariant, string> = {
  // A pressed toggle takes the brand color, so on and off differ by more
  // than a faint fill.
  ghost:
    "border-transparent bg-transparent text-text-muted hover:bg-surface-hover " +
    "hover:text-text-strong aria-pressed:bg-surface-hover aria-pressed:text-brand",
  secondary:
    "border-line-control bg-surface-raised text-text hover:bg-surface-hover " +
    "hover:text-text-strong aria-pressed:bg-surface-hover aria-pressed:text-text-strong",
  primary: "border-transparent bg-brand text-brand-contrast hover:bg-brand-hover",
  danger:
    "border-signal-failed-surface bg-signal-failed-surface text-signal-failed " +
    "hover:border-signal-failed",
};

// Every size reaches the 44px target on a coarse pointer. sm is one sidebar
// row, md the control square of a panel header, lg is 44px everywhere and xl
// a thumb pad key.
const SIZE: Record<IconButtonSize, string> = {
  sm: "size-row pointer-coarse:size-touch",
  md: "size-control pointer-coarse:size-touch",
  lg: "size-touch",
  xl: "size-12",
};

const ICON: Record<IconButtonSize, string> = {
  sm: "size-4",
  md: "size-4",
  lg: "size-4",
  xl: "size-5",
};

/** A square button that shows only an icon. Its label is the accessible name. */
export function IconButton({
  label,
  icon: Icon,
  variant = "ghost",
  size = "md",
  pressed,
  loading = false,
  spinning = false,
  className,
  ref,
  type = "button",
  onClick,
  ...button
}: IconButtonProps) {
  return (
    <button
      {...button}
      ref={ref}
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      onClick={(event) => {
        if (loading) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      className={cx(BASE, VARIANT[variant], SIZE[size], loading && "cursor-wait", className)}
    >
      {loading ? (
        <Spinner />
      ) : (
        <Icon
          className={cx(ICON[size], spinning && "animate-spin motion-reduce:animate-none")}
          aria-hidden
        />
      )}
    </button>
  );
}
