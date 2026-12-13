import type { ComponentPropsWithoutRef, MouseEvent, ReactNode, Ref } from "react";
import { Link } from "react-router";
import { cx } from "./cx";
import { Spinner } from "./Spinner";
import type { IconType } from "./types";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

interface ButtonOwnProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. A loading button shows the spinner in its place. */
  icon?: IconType;
  /** Stretches the button over its container, for sheet rows and phone forms. */
  fullWidth?: boolean;
  /** Content alignment. `start` suits a list of actions in a sheet. */
  justify?: "center" | "start";
  /** Floats over content with the overlay shadow, such as a button on a selection. */
  elevated?: boolean;
  /** Lets a long label wrap onto a second line, for tiles in a narrow grid. */
  wrap?: boolean;
  /** Layout only: margin, width, grid or flex placement. */
  className?: string;
  children?: ReactNode;
}

type NativeButton = Omit<ComponentPropsWithoutRef<"button">, "className" | "children">;
type NativeAnchor = Omit<ComponentPropsWithoutRef<"a">, "className" | "children" | "href">;

export type ButtonAsButtonProps = ButtonOwnProps &
  NativeButton & {
    to?: undefined;
    /** Busy: keeps the label, shows a spinner and ignores clicks and submits. */
    loading?: boolean;
    ref?: Ref<HTMLButtonElement>;
  };

/** Navigation that looks like a button. A router link, so middle click works. */
export type ButtonAsLinkProps = ButtonOwnProps &
  NativeAnchor & {
    to: string;
    replace?: boolean;
    ref?: Ref<HTMLAnchorElement>;
  };

export type ButtonProps = ButtonAsButtonProps | ButtonAsLinkProps;

const BASE =
  "inline-flex shrink-0 items-center rounded-control border font-chrome font-medium " +
  "select-none transition-[background-color,border-color,color,scale] duration-150 " +
  "ease-out active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 " +
  "disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "border-transparent bg-brand text-brand-contrast hover:bg-brand-hover",
  secondary:
    "border-line-control bg-surface-raised text-text hover:bg-surface-hover " +
    "hover:text-text-strong aria-pressed:bg-surface-hover aria-pressed:text-text-strong",
  ghost:
    "border-transparent bg-transparent text-text-muted hover:bg-surface-hover " +
    "hover:text-text-strong aria-pressed:bg-surface-hover aria-pressed:text-text-strong",
  // A tinted fill at rest and a full outline on hover. It warns without
  // shouting in a row, and still reads as the risky choice in a dialog.
  danger:
    "border-signal-failed-surface bg-signal-failed-surface text-signal-failed " +
    "hover:border-signal-failed",
};

// Heights follow the density scale. xs fits a sidebar row, sm is one row
// high, md is the control height and lg the 44px touch row everywhere.
// Coarse pointers get the 44px target from sm up. xs stays compact for dense
// desktop toolbars.
const SIZE: Record<ButtonSize, string> = {
  xs: "h-6 gap-1 px-1.5 text-ui-sm",
  sm: "h-row gap-1.5 px-2.5 text-ui-md pointer-coarse:h-touch",
  md: "h-control gap-2 px-3 text-ui-md pointer-coarse:h-touch",
  lg: "h-touch gap-2 px-4 text-ui-lg",
};

// The same sizes as minimum heights, for a label that may wrap.
const SIZE_WRAP: Record<ButtonSize, string> = {
  xs: "min-h-6 gap-1 px-1.5 py-1 text-ui-sm",
  sm: "min-h-row gap-1.5 px-2.5 py-1 text-ui-md pointer-coarse:min-h-touch",
  md: "min-h-control gap-2 px-3 py-1.5 text-ui-md pointer-coarse:min-h-touch",
  lg: "min-h-touch gap-2 px-4 py-2 text-ui-lg",
};

const ICON: Record<ButtonSize, string> = {
  xs: "size-3.5 shrink-0",
  sm: "size-3.5 shrink-0",
  md: "size-4 shrink-0",
  lg: "size-4 shrink-0",
};

function classes(
  variant: ButtonVariant,
  size: ButtonSize,
  fullWidth: boolean,
  justify: "center" | "start",
  elevated: boolean,
  wrap: boolean,
  className: string | undefined,
): string {
  return cx(
    BASE,
    VARIANT[variant],
    wrap ? SIZE_WRAP[size] : SIZE[size],
    wrap ? "whitespace-normal" : "whitespace-nowrap",
    justify === "start" ? "justify-start text-start" : "justify-center",
    fullWidth && "w-full",
    elevated && "shadow-float",
    className,
  );
}

const isLink = (props: ButtonProps): props is ButtonAsLinkProps => typeof props.to === "string";

/**
 * The text button. Children render as given, so a plain label stays the
 * button's only text node and reads the same to tests and screen readers.
 */
export function Button(props: ButtonProps) {
  if (isLink(props)) {
    const {
      to,
      replace,
      variant = "secondary",
      size = "md",
      icon: Icon,
      fullWidth = false,
      justify = "center",
      elevated = false,
      wrap = false,
      className,
      children,
      ref,
      ...anchor
    } = props;
    return (
      <Link
        {...anchor}
        ref={ref}
        to={to}
        replace={replace}
        className={classes(variant, size, fullWidth, justify, elevated, wrap, className)}
      >
        {Icon && <Icon className={ICON[size]} aria-hidden />}
        {children}
      </Link>
    );
  }

  const {
    variant = "secondary",
    size = "md",
    icon: Icon,
    fullWidth = false,
    justify = "center",
    elevated = false,
    wrap = false,
    loading = false,
    className,
    children,
    ref,
    type = "button",
    onClick,
    ...button
  } = props;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      // Stops a submit button from submitting its form a second time.
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  return (
    <button
      {...button}
      ref={ref}
      type={type}
      onClick={handleClick}
      aria-disabled={loading || button["aria-disabled"] || undefined}
      aria-busy={loading || button["aria-busy"] || undefined}
      className={classes(variant, size, fullWidth, justify, elevated, wrap, className)}
    >
      {loading ? <Spinner /> : Icon && <Icon className={ICON[size]} aria-hidden />}
      {children}
    </button>
  );
}
