import { useId, type ReactNode } from "react";
import { Slider as BaseSlider } from "@base-ui/react/slider";
import { fieldHint, fieldLabel } from "./controlStyles";
import { cx } from "./cx";
import { trackGradient } from "./swatchColor";

export interface SliderProps {
  /** Visible name over the track. */
  label: ReactNode;
  /** Reads the label to screen readers only, for a row that shows the name itself. */
  hideLabel?: boolean;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Step of Page Up, Page Down and Shift with an arrow. Defaults to ten steps. */
  largeStep?: number;
  /** Every move: a drag, a press on the track or a key. */
  onValueChange: (value: number) => void;
  /** Once a drag or a key press ends. */
  onValueCommitted?: (value: number) => void;
  /** The value as shown beside the label and read to screen readers, such as "42%". */
  format: (value: number) => string;
  hint?: ReactNode;
  /**
   * Colors along the track, such as the stops of one color channel. Only
   * `#rrggbb` and `#rrggbbaa` from our own color math paint. A translucent
   * track draws over a checkerboard. Without stops the track fills up to
   * the thumb in the brand color.
   */
  track?: readonly string[];
  disabled?: boolean;
  /** Layout only: margin, width or grid placement. */
  className?: string;
}

/**
 * A number on a track, on Base UI's slider. Arrows step, Page keys and
 * Shift take a large step, Home and End jump to the ends. The value shows
 * beside the label in the caller's format and is read the same way. The
 * control is one row high, and 44px on a coarse pointer.
 */
export function Slider({
  label,
  hideLabel,
  value,
  min,
  max,
  step = 1,
  largeStep,
  onValueChange,
  onValueCommitted,
  format,
  hint,
  track,
  disabled,
  className,
}: SliderProps) {
  const labelId = useId();
  const hintId = useId();
  const gradient = trackGradient(track);
  return (
    <BaseSlider.Root
      value={value}
      min={min}
      max={max}
      step={step}
      largeStep={largeStep ?? step * 10}
      disabled={disabled}
      onValueChange={(next) => onValueChange(Array.isArray(next) ? next[0]! : (next as number))}
      onValueCommitted={
        onValueCommitted
          ? (next) => onValueCommitted(Array.isArray(next) ? next[0]! : (next as number))
          : undefined
      }
      aria-labelledby={labelId}
      className={cx("flex min-w-0 flex-col gap-1 data-disabled:opacity-50", className)}
    >
      <div className={cx("flex items-baseline justify-between gap-2", hideLabel && "sr-only")}>
        <span id={labelId} className={cx(fieldLabel, "min-w-0 truncate")}>
          {label}
        </span>
        <span aria-hidden className="shrink-0 font-chrome text-ui-sm text-text-muted tabular-nums">
          {format(value)}
        </span>
      </div>
      <BaseSlider.Control className="flex h-row touch-none items-center select-none pointer-coarse:h-touch">
        <BaseSlider.Track
          className={cx(
            "relative w-full rounded-full",
            gradient ? "h-3 border border-line-control bg-checkerboard" : "h-1 bg-line-strong",
          )}
        >
          {gradient ? (
            <span
              aria-hidden
              className="absolute inset-0 rounded-full"
              style={{ backgroundImage: gradient }}
            />
          ) : (
            <BaseSlider.Indicator className="rounded-full bg-brand" />
          )}
          <BaseSlider.Thumb
            // Our own label id, so the input is named from the first render.
            aria-labelledby={labelId}
            aria-describedby={hint ? hintId : undefined}
            getAriaValueText={(_formatted, current) => format(current)}
            className={cx(
              "size-4 rounded-full border-2 border-surface-base bg-text-strong shadow-ambient",
              "ring-1 ring-line-strong select-none pointer-coarse:size-5",
              "has-focus-visible:outline-focus has-focus-visible:outline-offset-2",
              "has-focus-visible:outline-focus-ring data-dragging:scale-110",
              "transition-transform duration-100 motion-reduce:transition-none",
            )}
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
      {hint && (
        <p id={hintId} className={fieldHint}>
          {hint}
        </p>
      )}
    </BaseSlider.Root>
  );
}
