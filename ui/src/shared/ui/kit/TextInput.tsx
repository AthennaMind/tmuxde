import { useId, type ComponentPropsWithoutRef, type ReactNode, type Ref } from "react";
import { controlFrame, controlSize, type ControlSize } from "./controlStyles";
import { cx } from "./cx";
import { Field } from "./Field";

type NativeInput = Omit<ComponentPropsWithoutRef<"input">, "className" | "children" | "size">;

export interface TextInputProps extends NativeInput {
  /**
   * Visible label above the input. Leave it out when the input sits in a row
   * that labels it, and pass aria-label or aria-labelledby instead.
   */
  label?: ReactNode;
  hideLabel?: boolean;
  hint?: ReactNode;
  /** Marks the input invalid and reads as part of its description. */
  error?: ReactNode;
  /** sm fits a settings row, md is the form field, lg a phone toolbar. */
  size?: ControlSize;
  /** Content alignment, `end` for a number. */
  align?: "start" | "end";
  /** Monospace text, for paths, names and commands. */
  monospace?: boolean;
  /**
   * `field` is the framed control. `bare` drops the frame, for an input that
   * sits inside a bar which draws the frame, such as terminal search.
   */
  variant?: "field" | "bare";
  /** Layout only: margin, width or flex placement of the field. */
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

/** A one line text field, with its label, hint and error when given. */
export function TextInput({
  label,
  hideLabel,
  hint,
  error,
  size = "md",
  align = "start",
  monospace = false,
  variant = "field",
  className,
  id,
  ref,
  type = "text",
  ...input
}: TextInputProps) {
  const fallbackId = useId();
  const inputClass = cx(
    variant === "field"
      ? controlFrame
      : "w-full min-w-0 bg-transparent px-1 text-text outline-none placeholder:text-text-faint",
    controlSize[size],
    align === "end" && "text-end tabular-nums",
    monospace && "font-mono",
  );
  if (label === undefined) {
    // The wrapper takes the caller's layout, so a width there never competes
    // with the input's own full width.
    return (
      <div className={cx("flex min-w-0", className)}>
        <input
          {...input}
          ref={ref}
          id={id}
          type={type}
          aria-invalid={error ? true : input["aria-invalid"]}
          className={inputClass}
        />
      </div>
    );
  }
  const controlId = id ?? fallbackId;
  return (
    <Field
      id={controlId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      error={error}
      className={className}
    >
      {({ describedBy }) => (
        <input
          {...input}
          ref={ref}
          id={controlId}
          type={type}
          aria-invalid={error ? true : input["aria-invalid"]}
          aria-describedby={cx(describedBy, input["aria-describedby"]) || undefined}
          className={inputClass}
        />
      )}
    </Field>
  );
}
