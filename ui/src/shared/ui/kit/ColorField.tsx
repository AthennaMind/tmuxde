import { useId, type ReactNode, type Ref } from "react";
import { RotateCcw } from "lucide-react";
import { colorFieldView, colorFromPicker } from "./colorFieldValue";
import { controlFrame, controlSize, type ControlSize } from "./controlStyles";
import { cx } from "./cx";
import { Field } from "./Field";
import { IconButton } from "./IconButton";

export interface ColorFieldProps {
  /** Id of the text field. Defaults to a generated one. */
  id?: string;
  label: ReactNode;
  /** Reads the label to screen readers only, for a row that shows the name itself. */
  hideLabel?: boolean;
  hint?: ReactNode;
  /** Shown under the field and read as part of its description. */
  error?: ReactNode;
  /** The color as text, as stored or typed. Empty means unset. */
  value: string;
  /** Each edit of the text, and each pick as `#rrggbb` or `#rrggbbaa`. */
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** The value in effect while unset. Shown as the placeholder and in the swatch. */
  inherited?: string;
  /** Shows a reset button while the field holds a value of its own. */
  onReset?: () => void;
  /** Accessible name of the reset button. */
  resetLabel?: string;
  /** Read after the label as the picker's name. */
  pickerLabel?: string;
  /** sm fits a settings row, md is the form field, lg a phone toolbar. */
  size?: ControlSize;
  disabled?: boolean;
  /** Layout only: margin, width or grid placement. */
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

const SWATCH: Record<ControlSize, string> = {
  sm: "size-row pointer-coarse:size-touch",
  md: "size-control pointer-coarse:size-touch",
  lg: "size-touch",
};

/**
 * One color: a swatch that opens the native color picker, a text field for
 * exact values in any CSS color form the theme engine reads, and an
 * optional reset. Label, hint and error are wired like Field.
 *
 * While unset the field shows the inherited value as its placeholder and in
 * a dashed swatch. A value that does not parse marks the field invalid and
 * empties the swatch. The swatch and the picker only ever show our own hex
 * output. The native picker has no alpha, so a pick keeps the alpha of the
 * color on show.
 */
export function ColorField({
  id,
  label,
  hideLabel,
  hint,
  error,
  value,
  onChange,
  onBlur,
  inherited,
  onReset,
  resetLabel = "Reset",
  pickerLabel = "picker",
  size = "md",
  disabled,
  className,
  ref,
}: ColorFieldProps) {
  const fallbackId = useId();
  const controlId = id ?? fallbackId;
  const pickerNameId = `${controlId}-picker`;
  const view = colorFieldView(value, inherited);
  const invalid = !!error || !view.valid;

  return (
    <Field
      id={controlId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      error={error}
      className={className}
    >
      {({ describedBy, labelId }) => (
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cx(
              "relative shrink-0 overflow-hidden rounded-control border bg-surface-sunken",
              view.set ? "border-line-control" : "border-dashed border-line-strong",
              "has-focus-visible:outline-focus has-focus-visible:outline-offset-2",
              "has-focus-visible:outline-focus-ring",
              disabled && "opacity-50",
              SWATCH[size],
            )}
          >
            <span
              aria-hidden
              className="absolute inset-0"
              style={view.swatch ? { backgroundColor: view.swatch } : undefined}
            />
            <input
              type="color"
              value={view.picker}
              disabled={disabled}
              aria-labelledby={`${labelId} ${pickerNameId}`}
              aria-describedby={describedBy}
              onChange={(event) => {
                const next = colorFromPicker(event.target.value, value, inherited);
                if (next !== null) onChange(next);
              }}
              className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
            <span id={pickerNameId} hidden>
              {pickerLabel}
            </span>
          </span>
          <input
            ref={ref}
            id={controlId}
            type="text"
            value={value}
            disabled={disabled}
            placeholder={inherited}
            onChange={(event) => onChange(event.target.value)}
            onBlur={onBlur}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={cx(controlFrame, controlSize[size])}
          />
          {onReset && (
            <IconButton
              icon={RotateCcw}
              label={resetLabel}
              size={size}
              disabled={disabled}
              onClick={onReset}
              // Hidden, not removed, so the text field keeps its width.
              className={cx(!view.set && "invisible")}
            />
          )}
        </div>
      )}
    </Field>
  );
}
