import { PanelLeftClose } from "lucide-react";
import { useShortcutTitle } from "@/features/keybindings/shortcutLabel";
import { cx } from "@/shared/ui/kit";
import { useUiStore } from "./uiStore";

/**
 * Top row of a sidebar view.
 *
 * 44px, the same as the file tab strip beside it, so both bottom borders line
 * up when a file is open.
 */
export function PanelHeader({
  title,
  children,
  className,
  showSidebarToggle = true,
}: {
  title: React.ReactNode;
  /** View actions, drawn before the collapse button. */
  children?: React.ReactNode;
  className?: string;
  showSidebarToggle?: boolean;
}) {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const hideLabel = useShortcutTitle("Hide sidebar", "sidebar.toggle");
  return (
    <div className={cx("flex min-h-11 shrink-0 items-center gap-1 border-b ps-3 pe-1", className)}>
      <h2 className="min-w-0 flex-1 truncate font-chrome text-ui-md font-medium">{title}</h2>
      {children}
      {showSidebarToggle && (
        <PanelIconButton label={hideLabel} onClick={toggleSidebar} icon={PanelLeftClose} />
      )}
    </div>
  );
}

export function PanelIconButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  pressed,
  spinning,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  spinning?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-hover hover:text-text disabled:opacity-40",
        pressed ? "bg-surface-hover text-text" : "text-text-muted",
      )}
    >
      <Icon className={cx("h-4 w-4", spinning && "animate-spin motion-reduce:animate-none")} />
    </button>
  );
}

/** Icon button in the header row of a main-area tab. Children are the icon. */
export function HeaderButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand aria-pressed:bg-surface-hover aria-pressed:text-text"
    >
      {children}
    </button>
  );
}
