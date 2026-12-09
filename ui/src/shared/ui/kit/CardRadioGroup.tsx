import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cx } from "./cx";

export interface CardRadioOption<T extends string> {
  value: T;
  /** Name under the card. It names the radio. */
  label: ReactNode;
  /** Card content above the name, such as a preview. Hidden from assistive tech. */
  preview: ReactNode;
  /** Short marks after the name, such as a Badge. They are read with the name. */
  badges?: ReactNode;
  /** Buttons under the name, such as Edit. They sit outside the radio. */
  actions?: ReactNode;
}

export type CardRadioWidth = "sm" | "md";

export interface CardRadioGroupProps<T extends string> {
  value: T | undefined;
  options: readonly CardRadioOption<T>[];
  onChange: (value: T) => void;
  /** Shared radio name. Defaults to a generated one. */
  name?: string;
  /** Narrowest card. `sm` fits a small swatch, `md` a small screen mock. */
  cardWidth?: CardRadioWidth;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Layout only: margin or width. */
  className?: string;
}

const GRID: Record<CardRadioWidth, string> = {
  sm: "grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]",
  md: "grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]",
};

/**
 * One choice out of many, as a grid of cards. Each card is a native radio
 * with a preview the caller draws, its name and a check mark.
 *
 * Native radios with a shared name give arrow key movement and the checked
 * state to assistive tech, as in SegmentedControl. The inputs are visually
 * hidden and the label is the card. The chosen card carries a brand edge and
 * ring and shows the check, so the choice never rests on color alone. A focus
 * outline follows the radio, not the action buttons. Actions sit outside the
 * label, since a label may not hold a second control.
 */
export function CardRadioGroup<T extends string>({
  value,
  options,
  onChange,
  name,
  cardWidth = "sm",
  className,
  ...aria
}: CardRadioGroupProps<T>) {
  const fallbackName = useId();
  return (
    <div role="radiogroup" {...aria} className={cx("grid gap-2", GRID[cardWidth], className)}>
      {options.map((option) => (
        <div
          key={option.value}
          className={cx(
            "group flex min-w-0 flex-col rounded-panel border border-line bg-surface-base p-1",
            "transition-colors hover:border-line-strong motion-reduce:transition-none",
            "has-checked:border-brand has-checked:ring-1 has-checked:ring-brand",
            "has-[input:focus-visible]:outline-focus has-[input:focus-visible]:outline-offset-2",
            "has-[input:focus-visible]:outline-focus-ring",
          )}
        >
          <label className="block min-w-0 cursor-pointer">
            <input
              type="radio"
              name={name ?? fallbackName}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <div aria-hidden>{option.preview}</div>
            <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5 pb-0.5">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="min-w-0 truncate font-chrome text-ui-md text-text">
                  {option.label}
                </span>
                {option.badges}
              </span>
              <Check
                aria-hidden
                className="size-3.5 shrink-0 text-brand opacity-0 group-has-checked:opacity-100"
              />
            </div>
          </label>
          {option.actions && (
            <div className="flex flex-wrap items-center gap-1 px-0.5 pt-1">{option.actions}</div>
          )}
        </div>
      ))}
    </div>
  );
}
