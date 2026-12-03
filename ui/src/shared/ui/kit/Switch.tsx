import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cx } from "./cx";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

/**
 * An on and off control. Off is a muted thumb on a strong line track, which
 * keeps 3:1 against cards. On is the brand track.
 */
export function Switch({ checked, onCheckedChange, className, ...props }: SwitchProps) {
  return (
    <BaseSwitch.Root
      {...props}
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      className={cx(
        "inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2",
        "border-transparent bg-line-strong transition-colors duration-150 ease-out",
        "data-checked:bg-brand data-disabled:cursor-not-allowed data-disabled:opacity-50",
        "motion-reduce:transition-none",
        className,
      )}
    >
      <BaseSwitch.Thumb
        className={cx(
          "pointer-events-none block size-4 rounded-full bg-text-muted shadow-ambient",
          "transition-[translate,background-color] duration-150 ease-out",
          "data-checked:translate-x-4 data-checked:bg-surface-base motion-reduce:transition-none",
        )}
      />
    </BaseSwitch.Root>
  );
}
