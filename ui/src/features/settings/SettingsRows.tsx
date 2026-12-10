import { useId } from "react";
import { Badge, Switch, cx, type BadgeVariant } from "@/shared/ui/kit";

/**
 * Focus indicator for raw controls on this page.
 *
 * An outline, not a ring. Rings are box shadows, and forced colors mode
 * drops box shadows, so a ring based indicator vanishes there.
 */
export const settingsFocus =
  "focus-visible:outline-focus focus-visible:outline-offset-2 focus-visible:outline-focus-ring";

/** Same indicator on a wrapping label, for visually hidden native inputs. */
export const settingsLabelFocus =
  "has-[:focus-visible]:outline-focus has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus-ring";

/** The card that groups the rows of a section, edged like a panel. */
export const settingsCard =
  "divide-y divide-line-subtle rounded-panel border border-line bg-surface-raised";

/** Name of one setting, in the chrome face like the sidebar. */
export const settingsName = "block font-chrome text-ui-md font-medium text-text";

/** Help text under a name or a heading. Sans, since it reads as prose. */
export const settingsHint = "text-ui-sm leading-5 text-text-muted text-pretty";

export function SettingsSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  /**
   * Section wide controls beside the heading, such as Reset. They wrap under
   * the text when the row is too narrow for both.
   */
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2.5">
      <div
        className={cx(
          "flex flex-wrap justify-between gap-x-4 gap-y-2",
          // A lone heading centers on the action. With a description below it,
          // the action lines up with the bottom of the text.
          description ? "items-end" : "items-center",
        )}
      >
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <h2 id={headingId} className="text-ui-lg text-balance">
            {title}
          </h2>
          {description && <p className={settingsHint}>{description}</p>}
        </div>
        {action}
      </div>
      {children && <div className={settingsCard}>{children}</div>}
    </section>
  );
}

export interface RowIds {
  /** For the one control a `<label>` names: input or switch. */
  controlId: string;
  labelId: string;
  /** Undefined without a hint, so `aria-describedby` points at nothing real. */
  hintId: string | undefined;
}

/**
 * One setting: name and hint on the leading side, control on the trailing.
 *
 * The control wraps under the text once the row is too narrow for both, so
 * there is no breakpoint to keep in step with the sidebar width.
 */
export function SettingsRow({
  label,
  hint,
  stacked,
  textLabel,
  reveal,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  /**
   * The setting key, for a row a reveal can land on. It must be listed in
   * `REVEAL_ROW_KEYS` in `settingsReveal.ts`.
   */
  reveal?: string;
  /** Control under the text at full width. For grids and chip lists. */
  stacked?: boolean;
  /**
   * Name as plain text, not a `<label>`. For groups (radios, a stepper),
   * which point at it, and for buttons, which keep their own visible name.
   */
  textLabel?: boolean;
  children?: (ids: RowIds) => React.ReactNode;
}) {
  const base = useId();
  const ids: RowIds = {
    controlId: `${base}control`,
    labelId: `${base}label`,
    hintId: hint ? `${base}hint` : undefined,
  };
  const name = settingsName;
  return (
    <div
      data-settings-section={reveal}
      tabIndex={reveal ? -1 : undefined}
      className={cx(
        "flex gap-x-6 gap-y-2.5 px-4 py-3",
        stacked ? "flex-col" : "flex-wrap items-center justify-between",
        // A reveal focuses the row. The outline stays inside the card.
        reveal &&
          "scroll-mt-6 focus-visible:outline-focus focus-visible:-outline-offset-2 focus-visible:outline-focus-ring",
        // A reveal also tints the row for a moment, since a tap or click
        // shows no focus ring. The tint comes at once and fades. The card's
        // radius keeps it inside the card's corners.
        reveal &&
          "rounded-panel transition-[background-color] duration-700 ease-out data-revealed:bg-brand-subtle data-revealed:duration-0 motion-reduce:transition-none",
      )}
    >
      <div className={cx("min-w-0 space-y-0.5", !stacked && "flex-1 basis-56")}>
        {textLabel ? (
          <span id={ids.labelId} className={name}>
            {label}
          </span>
        ) : (
          <label id={ids.labelId} htmlFor={ids.controlId} className={name}>
            {label}
          </label>
        )}
        {hint && (
          <p id={ids.hintId} className={settingsHint}>
            {hint}
          </p>
        )}
      </div>
      {children && (
        <div className={stacked ? "min-w-0" : "max-w-full shrink-0"}>{children(ids)}</div>
      )}
    </div>
  );
}

/** A This device marker first, then the row's own hint. For settings kept per device. */
export function DeviceHint({ children }: { children?: React.ReactNode }) {
  return <HintLead lead="This device">{children}</HintLead>;
}

/** A short state marker, then the rest of a row's hint. */
export function HintLead({
  lead,
  variant = "outline",
  children,
}: {
  lead: string;
  /** `soft` fills the marker, for a value the user set. */
  variant?: BadgeVariant;
  children?: React.ReactNode;
}) {
  return (
    <>
      <Badge variant={variant} size="sm" className="mr-1">
        {lead}
      </Badge>
      {children ? <> {children}</> : null}
    </>
  );
}

/** A setting that is on or off. The label names the on state. */
export function SwitchRow({
  label,
  hint,
  reveal,
  checked,
  onChange,
}: {
  label: string;
  hint?: React.ReactNode;
  /** The setting key, for a row a reveal can land on. See `SettingsRow`. */
  reveal?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <SettingsRow label={label} hint={hint} reveal={reveal}>
      {(ids) => (
        <Switch
          id={ids.controlId}
          aria-labelledby={ids.labelId}
          aria-describedby={ids.hintId}
          checked={checked}
          onCheckedChange={onChange}
        />
      )}
    </SettingsRow>
  );
}
