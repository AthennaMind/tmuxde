import type { ReactNode } from "react";
import { fieldError, fieldHint, fieldLabel } from "./controlStyles";
import { cx } from "./cx";

export interface FieldIds {
  /** Id of the control. The label points at it. */
  controlId: string;
  /** Id of the label, for a second control that the same label names. */
  labelId: string;
  /** Space separated ids of the hint and the error, or undefined when neither shows. */
  describedBy: string | undefined;
}

export interface FieldProps {
  /** Id of the control inside. */
  id: string;
  label: ReactNode;
  /** Reads the label to screen readers only, for a field whose placeholder says the same. */
  hideLabel?: boolean;
  hint?: ReactNode;
  /** Shown under the control and read as part of its description. */
  error?: ReactNode;
  /** Layout only: margin, width or grid placement. */
  className?: string;
  children: (ids: FieldIds) => ReactNode;
}

/** Ids of the messages under a field, for its control's aria-describedby. */
function fieldMessageIds(id: string, hint: unknown, error: unknown): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

/**
 * A label, a control, a hint and an error, wired by id. The control comes
 * from the render function, which receives the ids to put on it.
 */
export function Field({ id, label, hideLabel, hint, error, className, children }: FieldProps) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <label id={`${id}-label`} htmlFor={id} className={hideLabel ? "sr-only" : fieldLabel}>
        {label}
      </label>
      {children({
        controlId: id,
        labelId: `${id}-label`,
        describedBy: fieldMessageIds(id, hint, error),
      })}
      {hint && (
        <p id={`${id}-hint`} className={fieldHint}>
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className={fieldError}>
          {error}
        </p>
      )}
    </div>
  );
}
