import { useId, type ReactNode } from "react";
import { cx } from "./cx";

export interface RadioOption<T> {
  value: T;
  label: ReactNode;
  /** One line under the label, such as what the choice costs. */
  description?: ReactNode;
}

export interface RadioListProps<T extends string | number> {
  value: T | undefined;
  options: readonly RadioOption<T>[];
  onChange: (value: T) => void;
  /** Shared radio name. Defaults to a generated one. */
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** Layout only: margin or width. */
  className?: string;
}

/**
 * One choice out of a few, each with a line of description, as a stack of
 * native radios. Arrow keys move between them. The chosen row carries a
 * brand edge, like a chosen segment.
 */
export function RadioList<T extends string | number>({
  value,
  options,
  onChange,
  name,
  className,
  ...aria
}: RadioListProps<T>) {
  const fallbackName = useId();
  return (
    <div role="radiogroup" {...aria} className={cx("flex flex-col gap-1.5", className)}>
      {options.map((option) => (
        <label
          key={String(option.value)}
          className={cx(
            "flex min-h-control cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-0.5",
            "rounded-control border border-line px-3 py-2 transition-colors",
            "hover:bg-surface-hover pointer-coarse:min-h-touch",
            "has-checked:border-brand has-checked:ring-1 has-checked:ring-brand",
            "has-focus-visible:outline-focus has-focus-visible:outline-offset-2",
            "has-focus-visible:outline-focus-ring",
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
          <span className="font-chrome text-ui-md font-medium text-text-strong">
            {option.label}
          </span>
          {option.description !== undefined && (
            <span className="text-ui-sm text-text-muted">{option.description}</span>
          )}
        </label>
      ))}
    </div>
  );
}
