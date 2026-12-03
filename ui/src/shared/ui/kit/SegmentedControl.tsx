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
        "inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-line-subtle",
        "bg-surface-sunken p-[3px]",
        className,
      )}
    >
      {options.map((option) => (
        <label
          key={String(option.value)}
          style={option.style}
          className={cx(
            "flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3",
            "text-[13px] whitespace-nowrap text-text-muted transition-colors hover:text-text-strong",
            "pointer-coarse:min-h-11",
            "has-checked:bg-surface-raised has-checked:text-text-strong has-checked:shadow-sm",
            "has-checked:ring-1 has-checked:ring-brand",
            "has-focus-visible:outline-2 has-focus-visible:outline-offset-2",
            "has-focus-visible:outline-brand",
            option.mono && "font-mono",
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
