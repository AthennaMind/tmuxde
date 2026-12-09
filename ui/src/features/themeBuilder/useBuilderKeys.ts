import { useEffect } from "react";
import { isMacLike } from "@/features/keybindings/platform";
import { useThemeBuilderStore } from "./themeBuilderStore";

/** True for a field that takes typed text, where the field's own undo applies. */
function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !["button", "checkbox", "radio", "range", "color", "file", "submit", "reset"].includes(
    target.type,
  );
}

/**
 * Ctrl or Cmd with Z undoes a builder step, with Shift it redoes. Ctrl Y
 * redoes too, off Apple devices. Text fields and dialogs keep the keys.
 */
export function useBuilderKeys(): void {
  useEffect(() => {
    const mac = isMacLike();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.isComposing) return;
      const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      const redo = (key === "z" && event.shiftKey) || (!mac && key === "y" && !event.shiftKey);
      const undo = key === "z" && !event.shiftKey;
      if (!undo && !redo) return;
      if (isTextTarget(event.target)) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return;
      event.preventDefault();
      const store = useThemeBuilderStore.getState();
      if (redo) store.redo();
      else store.undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
