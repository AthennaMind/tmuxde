import type { ReactNode } from "react";
import {
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Clock,
  TriangleAlert,
  X,
} from "lucide-react";
import type { ThemeScheme } from "@/protocol";
import { controlFrame, controlSize, cx } from "@/shared/ui/kit";
import { Part } from "./BuilderScenePart";
import type { ScenePartId } from "./sceneTokens";

/*
 * The kit half of the preview scene: buttons, fields, toggles, badges,
 * text, signal callouts, a dialog over its scrim, a menu, a toast and a
 * scrollbar. Each mock copies the look of its kit primitive in plain
 * elements, so nothing here opens, focuses or portals out of the scene.
 * When a primitive changes its look, its mock here follows.
 */

/** A settings card: rows on the raised surface with faint dividers. */
function Card({
  title,
  first = false,
  className,
  children,
}: {
  title: string;
  first?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-2", className)}>
      <Part
        part="cardTitle"
        as="p"
        repeat={!first}
        className="font-chrome text-ui-lg font-semibold text-text-strong"
      >
        {title}
      </Part>
      <Part
        part="card"
        as="div"
        repeat={!first}
        className="divide-y divide-line-subtle rounded-panel border border-line bg-surface-raised"
      >
        {children}
      </Part>
    </div>
  );
}

function SettingRow({
  name,
  hint,
  first = false,
  children,
}: {
  name: string;
  hint: string;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
      <div className="min-w-0 flex-1 basis-36 space-y-0.5">
        <Part
          part="settingName"
          as="p"
          repeat={!first}
          className="font-chrome text-ui-md font-medium text-text"
        >
          {name}
        </Part>
        <Part
          part="settingHint"
          as="p"
          repeat={!first}
          className="text-ui-sm leading-5 text-pretty text-text-muted"
        >
          {hint}
        </Part>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** The kit Button at size md, see `Button.tsx`. */
const BUTTON =
  "inline-flex h-control shrink-0 items-center justify-center gap-2 rounded-control border px-3 " +
  "font-chrome text-ui-md font-medium whitespace-nowrap select-none pointer-coarse:h-touch";

const BUTTON_LOOK = {
  primary: "border-transparent bg-brand text-brand-contrast",
  primaryHover: "border-transparent bg-brand-hover text-brand-contrast",
  secondary: "border-line-control bg-surface-raised text-text",
  ghost: "border-transparent bg-transparent text-text-muted",
  danger: "border-signal-failed-surface bg-signal-failed-surface text-signal-failed",
} as const;

function ButtonMock({
  part,
  look,
  repeat,
  className,
  children,
}: {
  part: ScenePartId;
  look: keyof typeof BUTTON_LOOK;
  repeat?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Part part={part} repeat={repeat} className={cx(BUTTON, BUTTON_LOOK[look], className)}>
      {children}
    </Part>
  );
}

/** The kit Badge at size md, see `Badge.tsx`. */
const BADGE =
  "inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 font-chrome text-ui-xs " +
  "font-medium whitespace-nowrap";

function SwitchMock({ on }: { on: boolean }) {
  return (
    <Part
      part={on ? "switchOn" : "switchOff"}
      className={cx(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent",
        on ? "bg-brand" : "bg-line-strong",
      )}
    >
      <span
        className={cx(
          "block size-4 rounded-full shadow-ambient",
          on ? "translate-x-4 bg-surface-base" : "bg-text-muted",
        )}
      />
    </Part>
  );
}

function CheckboxMock({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 font-chrome text-ui-md text-text">
      <Part
        part={on ? "checkboxOn" : "checkboxOff"}
        className={cx(
          "flex size-4 shrink-0 items-center justify-center rounded-sm",
          on ? "bg-brand text-brand-contrast" : "border border-line-control bg-surface-sunken",
        )}
      >
        {on && <Check aria-hidden className="size-3" strokeWidth={3} />}
      </Part>
      {children}
    </span>
  );
}

/** Buttons, fields, toggles, focus and badges in a settings card. */
export function SceneControls({ className }: { className?: string }) {
  return (
    <Card title="Controls" first className={className}>
      <SettingRow name="Buttons" hint="Primary, hovered, secondary, ghost, danger and off." first>
        <ButtonMock part="buttonPrimary" look="primary">
          Save
        </ButtonMock>
        <ButtonMock part="buttonPrimaryHover" look="primaryHover">
          Save
        </ButtonMock>
        <ButtonMock part="buttonSecondary" look="secondary">
          Cancel
        </ButtonMock>
        <ButtonMock part="buttonGhost" look="ghost">
          Skip
        </ButtonMock>
        <ButtonMock part="buttonDanger" look="danger">
          Delete
        </ButtonMock>
        <ButtonMock part="buttonDisabled" look="secondary" className="opacity-50">
          Off
        </ButtonMock>
      </SettingRow>
      <SettingRow name="Fields" hint="A value, a placeholder and a select.">
        <Part part="input" className={cx(controlFrame, controlSize.md, "flex w-32 items-center")}>
          tmuxde
        </Part>
        <Part
          part="placeholder"
          className={cx(controlFrame, controlSize.md, "flex w-32 items-center text-text-faint")}
        >
          Search files
        </Part>
        <Part
          part="select"
          className={cx(
            controlFrame,
            controlSize.md,
            "flex w-28 items-center justify-between gap-2 pe-2",
          )}
        >
          Dark
          <ChevronDown aria-hidden className="size-4 shrink-0 text-text-muted" />
        </Part>
      </SettingRow>
      <SettingRow name="Toggles" hint="Switches and checkboxes, on and off.">
        <SwitchMock on />
        <SwitchMock on={false} />
        <CheckboxMock on>Wrap</CheckboxMock>
        <CheckboxMock on={false}>Hidden</CheckboxMock>
      </SettingRow>
      <SettingRow name="Focus" hint="The ring a keyboard moves.">
        <ButtonMock
          part="focused"
          look="secondary"
          className="outline-focus outline-offset-2 outline-focus-ring"
        >
          Focused
        </ButtonMock>
      </SettingRow>
      <SettingRow name="Badges" hint="Marks, a tooltip and progress.">
        <Part part="badge" className={cx(BADGE, "border-transparent bg-surface-hover text-text")}>
          Yours
        </Part>
        <Part part="badgeOutline" className={cx(BADGE, "border-line-strong text-text-muted")}>
          Built in
        </Part>
        <Part
          part="badgeWarning"
          className={cx(BADGE, "border-transparent bg-signal-blocked-surface text-signal-blocked")}
        >
          2 issues
        </Part>
        <Part
          part="tooltip"
          className="rounded-control bg-surface-inverse px-2 py-1 font-chrome text-ui-sm text-text-inverse"
        >
          Copied
        </Part>
        <Part
          part="progress"
          className="block h-1.5 w-20 overflow-hidden rounded-full bg-surface-sunken"
        >
          <span className="block h-full w-2/3 rounded-full bg-brand-fill" />
        </Part>
      </SettingRow>
    </Card>
  );
}

/** The text ramp, a link and a selection. */
export function SceneText({ className }: { className?: string }) {
  return (
    <Card title="Text" className={className}>
      <div className="space-y-1 px-3 py-2.5">
        <Part
          part="textStrong"
          as="p"
          className="font-chrome text-ui-lg font-semibold text-text-strong"
        >
          Strong text for titles
        </Part>
        <Part part="textBody" as="p" className="text-ui-md text-text">
          Body text reads here. Every color comes from the draft.
        </Part>
        <Part part="textMuted" as="p" className="text-ui-md text-text-muted">
          Muted text for labels and icons.
        </Part>
        <Part part="textSubtle" as="p" className="text-ui-sm text-text-subtle">
          Subtle hint, edited 2 minutes ago.
        </Part>
        <Part part="textFaint" as="p" className="text-ui-sm text-text-faint">
          Faint placeholder and disabled text.
        </Part>
        <p className="text-ui-md text-text">
          Read the{" "}
          <Part part="link" className="text-brand underline underline-offset-2">
            theme reference
          </Part>{" "}
          and{" "}
          <Part part="selection" className="bg-selection-background text-selection-foreground">
            select any text
          </Part>{" "}
          to see the selection.
        </p>
      </div>
    </Card>
  );
}

const SIGNALS = [
  {
    part: "calloutDone",
    box: "border-signal-done/40 bg-signal-done-surface",
    icon: "text-signal-done",
    Icon: CircleCheck,
    text: "Saved. Both themes are in use.",
  },
  {
    part: "calloutBlocked",
    box: "border-signal-blocked/40 bg-signal-blocked-surface",
    icon: "text-signal-blocked",
    Icon: TriangleAlert,
    text: "Waiting for the agent to reconnect.",
  },
  {
    part: "calloutStalled",
    box: "border-signal-stalled/40 bg-signal-stalled-surface",
    icon: "text-signal-stalled",
    Icon: Clock,
    text: "No output for 5 minutes.",
  },
  {
    part: "calloutFailed",
    box: "border-signal-failed/40 bg-signal-failed-surface",
    icon: "text-signal-failed",
    Icon: CircleAlert,
    text: "Save failed. Try again.",
  },
  {
    part: "calloutAgent",
    box: "border-signal-agent/40 bg-signal-agent-surface",
    icon: "text-signal-agent",
    Icon: Bot,
    text: "An agent works in this pane.",
  },
] as const;

/** Each signal as a callout, like the kit Callout. */
export function SceneSignals({ className }: { className?: string }) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-2", className)}>
      {SIGNALS.map(({ part, box, icon, Icon, text }) => (
        <Part
          key={part}
          part={part}
          as="div"
          className={cx(
            "flex items-start gap-2 rounded-control border px-3 py-2 text-ui-md text-text",
            box,
          )}
        >
          <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", icon)} />
          <span className="min-w-0 flex-1 text-pretty">{text}</span>
        </Part>
      ))}
    </div>
  );
}

/** Kit list row, see `overlayStyles.ts`. */
const MENU_ROW =
  "relative flex min-h-row items-center gap-2 rounded-control px-2 pointer-coarse:min-h-touch";

/**
 * A dialog over its scrim, on a scrap of page. The scrim is not a token,
 * so it takes the kit's black at the draft's scheme.
 */
export function SceneDialog({ scheme, className }: { scheme: ThemeScheme; className?: string }) {
  return (
    <Part
      part="backdrop"
      as="div"
      className={cx(
        "relative overflow-hidden rounded-panel border bg-surface-base p-4 text-text-muted",
        className,
      )}
    >
      <div className="space-y-2">
        <span className="block h-2 w-2/3 rounded-full bg-current opacity-40" />
        <span className="block h-2 w-1/2 rounded-full bg-current opacity-40" />
        <span className="block h-2 w-3/4 rounded-full bg-current opacity-40" />
      </div>
      <span className={cx("absolute inset-0", scheme === "dark" ? "bg-black/60" : "bg-black/40")} />
      <Part
        part="dialog"
        as="div"
        className="relative mx-auto mt-3 flex w-full max-w-80 flex-col rounded-panel border border-line-strong bg-surface-base text-text shadow-float"
      >
        <Part
          part="dialogTitle"
          as="div"
          className="flex min-h-bar items-center border-b border-line px-4 py-2.5 font-chrome text-ui-md font-semibold text-text-strong"
        >
          Delete Night Owl?
        </Part>
        <div className="p-4">
          <Part part="dialogText" as="p" className="text-ui-md text-pretty text-text-muted">
            It goes away on every device that uses it.
          </Part>
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
          <ButtonMock part="buttonSecondary" look="secondary" repeat>
            Cancel
          </ButtonMock>
          <ButtonMock part="buttonDanger" look="danger" repeat>
            Delete
          </ButtonMock>
        </div>
      </Part>
    </Part>
  );
}

/** A menu with a highlighted item, like the kit Menu. */
export function SceneMenu({ className }: { className?: string }) {
  return (
    <Part
      part="menu"
      as="div"
      className={cx(
        "w-52 shrink-0 rounded-panel border border-line-strong bg-surface-base p-1 font-chrome text-ui-md text-text",
        className,
      )}
    >
      <div className={MENU_ROW}>
        Rename
        <Part part="menuShortcut" className="ms-auto shrink-0 ps-4 text-ui-sm text-text-muted">
          F2
        </Part>
      </div>
      <Part
        part="menuHighlight"
        as="div"
        className={cx(MENU_ROW, "bg-surface-hover text-text-strong")}
      >
        Duplicate
        <Part
          part="menuShortcut"
          repeat
          className="ms-auto shrink-0 ps-4 text-ui-sm text-text-muted"
        >
          Ctrl D
        </Part>
      </Part>
      <div className={MENU_ROW}>Export</div>
      <Part part="menuSeparator" as="div" className="-mx-1 py-1">
        <span className="block h-px bg-line" />
      </Part>
      <Part part="menuDanger" as="div" className={cx(MENU_ROW, "text-signal-failed")}>
        Delete
      </Part>
    </Part>
  );
}

/** A toast, like the kit Toaster's. */
export function SceneToast({ className }: { className?: string }) {
  return (
    <Part
      part="toast"
      as="div"
      className={cx(
        "relative flex items-start gap-2.5 rounded-panel border border-line-strong bg-surface-base py-2.5 ps-3 pe-10 text-text",
        className,
      )}
    >
      <Part part="toastIcon" className="mt-0.5 flex shrink-0 text-signal-done">
        <CircleCheck aria-hidden className="size-4" />
      </Part>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-chrome text-ui-md font-semibold text-text-strong">Theme saved</span>
        <span className="text-ui-md text-text-muted">Night Owl is in use here.</span>
      </span>
      <span className="absolute end-1.5 top-1.5 flex size-row items-center justify-center rounded-control text-text-muted">
        <X aria-hidden className="size-4" />
      </span>
    </Part>
  );
}

/** A list with its scrollbars: the thumb at rest and under the pointer. */
export function SceneScroller({ className }: { className?: string }) {
  return (
    <Part
      part="scroller"
      as="div"
      className={cx(
        "relative h-28 overflow-hidden rounded-panel border bg-surface-base py-1 ps-3 pe-5 font-chrome text-ui-md text-text",
        className,
      )}
    >
      {["agent-alpha", "agent-beta", "build", "docs", "release", "tests"].map((name) => (
        <span key={name} className="flex h-row items-center">
          {name}
        </span>
      ))}
      <Part
        part="scrollbar"
        as="div"
        className="absolute inset-y-1 end-0.5 flex w-3 justify-center"
      >
        <span className="mt-2 block h-10 w-1.5 rounded-full bg-scrollbar-thumb" />
      </Part>
      <Part
        part="scrollbarHover"
        as="div"
        className="absolute inset-x-1 bottom-0.5 flex h-3 items-center"
      >
        <span className="ms-6 block h-1.5 w-20 rounded-full bg-scrollbar-thumb-hover" />
      </Part>
    </Part>
  );
}
