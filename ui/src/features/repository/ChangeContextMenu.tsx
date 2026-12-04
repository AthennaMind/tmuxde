import { useRef, useState, type ReactElement } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/shared/ui/kit";

export interface ChangeMenuAction {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
  disabled?: boolean;
  separated?: boolean;
  destructive?: boolean;
}

export function ChangeContextMenu({
  actions,
  children,
}: {
  actions: ChangeMenuAction[];
  children: ReactElement;
}) {
  const trigger = useRef<HTMLElement>(null);
  const [snapshot, setSnapshot] = useState<ChangeMenuAction[] | null>(null);
  return (
    <ContextMenu onOpenChange={(open) => setSnapshot(open ? actions : null)}>
      <ContextMenuTrigger
        ref={trigger}
        render={children}
        onContextMenu={(event) => {
          document
            .querySelectorAll("[data-change-menu-origin]")
            .forEach((element) => element.removeAttribute("data-change-menu-origin"));
          event.currentTarget.setAttribute("data-change-menu-origin", "");
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: rect.left + 16,
              clientY: rect.bottom,
            }),
          );
        }}
      />
      <ContextMenuContent
        width="lg"
        finalFocus={() => {
          requestAnimationFrame(() => {
            if (!document.querySelector('[role="alertdialog"]'))
              trigger.current?.focus({ preventScroll: true });
          });
          return false;
        }}
      >
        {(snapshot ?? actions).map((action) => (
          <div key={action.label}>
            {action.separated && <MenuSeparator />}
            <MenuItem
              icon={action.icon}
              disabled={action.disabled}
              tone={action.destructive ? "danger" : "default"}
              onSelect={action.onSelect}
            >
              {action.label}
            </MenuItem>
          </div>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
