import { Minus, Plus } from "lucide-react";
import { cx } from "./cx";

export interface StepperProps {
  value: number;
  /** The value as shown, such as "14 px". */
  display: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** Names the buttons: "Decrease {noun}". */
  noun: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

const STEP_BUTTON =
  "flex size-7 items-center justify-center rounded text-text-muted transition-colors " +
  "hover:bg-surface-hover hover:text-text-strong disabled:pointer-events-none " +
  "disabled:opacity-40 focus-visible:outline-focus focus-visible:-outline-offset-2 " +
  "focus-visible:outline-focus-ring pointer-coarse:size-touch";

/** A number with a step down and a step up. The value is announced as it changes. */
export function Stepper({
  value,
  display,
  min,
  max,
  step = 1,
  onChange,
  noun,
  className,
  ...aria
}: StepperProps) {
  return (
    <div
      role="group"
      {...aria}
      className={cx(
        "inline-flex items-center rounded-control border border-line bg-surface-sunken p-0.5",
        className,
      )}
    >
      <button
        type="button"
        aria-label={`Decrease ${noun}`}
        disabled={value <= min}
        onClick={() => onChange(value - step)}
        className={STEP_BUTTON}
      >
        <Minus className="size-4" aria-hidden />
      </button>
      <output
        aria-live="polite"
        className="min-w-14 text-center font-chrome text-ui-md font-medium text-text-strong tabular-nums"
      >
        {display}
      </output>
      <button
        type="button"
        aria-label={`Increase ${noun}`}
        disabled={value >= max}
        onClick={() => onChange(value + step)}
        className={STEP_BUTTON}
      >
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  );
}
