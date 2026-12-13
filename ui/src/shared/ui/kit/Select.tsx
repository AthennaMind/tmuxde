import type { ReactNode } from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { controlFrame, controlSize, type ControlSize } from "./controlStyles";
import { cx } from "./cx";
import {
  listBackdrop,
  listItem,
  listItemTone,
  listPanel,
  panel,
  positioner,
} from "./overlayStyles";

export interface SelectOption<T extends string> {
  value: T;
  label: ReactNode;
}

export interface SelectProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  /** Id of the trigger, for a label elsewhere that points at it. */
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  disabled?: boolean;
  size?: ControlSize;
  /** Edge of the trigger the list lines up with when it opens below. */
  align?: "start" | "end";
  /** Layout only: width or flex placement of the trigger. */
  className?: string;
}

/**
 * One value from a short list, as a trigger and a floating list. The trigger
 * reads as a text field. The list is a menu panel with a check on the value.
 */
export function Select<T extends string>({
  value,
  onValueChange,
  options,
  id,
  disabled,
  size = "md",
  align = "start",
  className,
  ...aria
}: SelectProps<T>) {
  const items = options.map((option) => ({ value: option.value, label: option.label }));
  return (
    <BaseSelect.Root
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next as T);
      }}
    >
      {/* The wrapper takes the caller's width. The trigger fills it. */}
      <div className={cx("flex min-w-0", className)}>
        <BaseSelect.Trigger
          id={id}
          aria-label={aria["aria-label"]}
          aria-labelledby={aria["aria-labelledby"]}
          aria-describedby={aria["aria-describedby"]}
          className={cx(
            controlFrame,
            controlSize[size],
            "flex cursor-default items-center justify-between gap-2 pe-2 text-start",
            "data-popup-open:border-text-faint",
          )}
        >
          <BaseSelect.Value className="min-w-0 truncate" />
          <BaseSelect.Icon className="flex shrink-0 text-text-muted">
            <ChevronDown className="size-4" aria-hidden />
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
      </div>
      <BaseSelect.Portal>
        <BaseSelect.Backdrop className={listBackdrop} />
        <BaseSelect.Positioner
          className={positioner}
          sideOffset={6}
          align={align}
          alignItemWithTrigger={false}
        >
          <BaseSelect.Popup className={cx(panel, listPanel, "min-w-(--anchor-width)")}>
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className={cx(listItem, listItemTone.default, "cursor-pointer pe-8")}
                >
                  <BaseSelect.ItemText className="min-w-0 truncate">
                    {option.label}
                  </BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator className="absolute end-2 flex">
                    <Check className="size-4 text-brand" aria-hidden />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
