import { useRef, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/shared/ui/kit";
import type { TreeAction } from "@/features/workspace/TreeRow";

export function FileContextMenu({
  actions,
  children,
}: {
  actions: TreeAction[];
  children: ReactNode;
}) {
  const trigger = useRef<HTMLElement>(null);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        ref={trigger}
        render={
          <div
            className="flex min-h-0 flex-1 flex-col"
            onKeyDown={(event) => {
              if (
                event.defaultPrevented ||
                !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              const target = event.target as HTMLElement;
              const rect = target.getBoundingClientRect();
              target.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  button: 2,
                  clientX: rect.left + 16,
                  clientY: rect.bottom,
                }),
              );
            }}
          >
            {children}
          </div>
        }
      />
      <ContextMenuContent
        width="lg"
        finalFocus={() => {
          requestAnimationFrame(() => {
            if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
            const target =
              document.querySelector<HTMLElement>("[data-file-name-input]") ??
              trigger.current?.querySelector<HTMLElement>("[data-tree-row], [data-file-tree-root]");
            target?.focus({ preventScroll: true });
          });
          return false;
        }}
      >
        {actions.map((action) => (
          <div key={action.label}>
            {action.separated && <MenuSeparator />}
            <MenuItem
              icon={action.icon}
              shortcut={action.shortcut}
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
