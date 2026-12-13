import { useId, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";

export interface SegmentOption<T> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  /** Inline style of one segment, such as the weight a weight picker shows. */
  style?: CSSProperties;
  /** Sets the label in the code face, for a picker of code settings. */
  mono?: boolean;
}

export interface SegmentedControlProps<T extends string | number> {
  value: T | undefined;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  /** Shared radio name. Defaults to a generated one. */
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

/**
 * One choice out of a few, as native radios.
 *
 * Native radios with a shared name give arrow key movement and the checked
 * state to assistive tech for free. The inputs are visually hidden and the
 * wrapping label is the segment. The chosen one carries a brand ring, since
 * surfaces alone sit near 1:1 here.
 */
export function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  name,
  className,
  ...aria
}: SegmentedControlProps<T>) {
  const fallbackName = useId();
  return (
    <div
      role="radiogroup"
      {...aria}
      className={cx(
        "inline-flex max-w-full flex-wrap gap-0.5 rounded-control border border-line",
        "bg-surface-sunken p-0.5",
        className,
      )}
    >
      {options.map((option) => (
        <label
          key={String(option.value)}
          style={option.style}
          className={cx(
            "flex min-h-7 cursor-pointer items-center justify-center gap-1.5 rounded px-2.5",
            "text-ui-md whitespace-nowrap text-text-muted transition-colors hover:text-text-strong",
            "pointer-coarse:min-h-touch",
            "has-checked:bg-surface-hover has-checked:text-text-strong",
            "has-checked:ring-1 has-checked:ring-brand",
            "has-focus-visible:outline-focus has-focus-visible:outline-offset-2",
            "has-focus-visible:outline-focus-ring",
            option.mono ? "font-mono" : "font-chrome",
          )}
        >
          <input
            type="radio"
            name={name ?? fallbackName}
            value={String(option.value)}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only"
          />
          {option.icon}
          {option.label}
        </label>
      ))}
    </div>
  );
}
