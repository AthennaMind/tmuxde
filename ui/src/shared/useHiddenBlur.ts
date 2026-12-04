import { useEffect } from "react";

/**
 * Blur the page while the tab is hidden.
 *
 * Phones screenshot the app for the app switcher, and that screenshot is
 * your shell. The `tmuxde-hidden` class in `globals.css` blurs it.
 */
export function useHiddenBlur(): void {
  useEffect(() => {
    const root = document.documentElement;
    const onVisibility = () =>
      root.classList.toggle("tmuxde-hidden", document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      root.classList.remove("tmuxde-hidden");
    };
  }, []);
}
