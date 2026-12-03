import { PanelLeftClose } from "lucide-react";
import { useShortcutTitle } from "@/features/keybindings/shortcutLabel";
import { IconButton, cx, type IconType } from "@/shared/ui/kit";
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
    <div
      className={cx(
        "flex min-h-bar shrink-0 items-center gap-1 border-b border-line ps-3 pe-1.5",
        className,
      )}
    >
      <h2 className="min-w-0 flex-1 truncate font-chrome text-ui-md font-medium">{title}</h2>
      {children}
      {showSidebarToggle && (
        <PanelIconButton label={hideLabel} onClick={toggleSidebar} icon={PanelLeftClose} />
      )}
    </div>
  );
}

/** Icon button in a panel header row: the kit's ghost square, titled. */
export function PanelIconButton({
  label,
  icon,
  onClick,
  disabled,
  pressed,
  spinning,
}: {
  label: string;
  icon: IconType;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  spinning?: boolean;
}) {
  return (
    <IconButton
      label={label}
      title={label}
      icon={icon}
      pressed={pressed}
      disabled={disabled}
      spinning={spinning}
      onClick={onClick}
    />
  );
}
