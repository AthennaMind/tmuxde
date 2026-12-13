import { useEffect, useState } from "react";
import { useThemingStore } from "@/features/theming/themingStore";
import { useThemeMode } from "@/theme/useTheme";
import { appPreview, createBuilderPreview } from "./builderPreview";
import { useThemeBuilderStore } from "./themeBuilderStore";

/**
 * Show the active draft on the whole app while the builder is mounted, its
 * scheme is on screen and "Preview on app" is on. Applies at most once a
 * frame. Unmount restores the saved theme at once, so closing the tab,
 * Back and the phone hiding Settings all end the preview.
 */
export function useBuilderPreview(): void {
  const { resolvedTheme } = useThemeMode();
  const drafts = useThemeBuilderStore((s) => s.drafts);
  const active = useThemeBuilderStore((s) => s.active);
  const linked = useThemeBuilderStore((s) => s.linked);
  const previewOnApp = useThemeBuilderStore((s) => s.previewOnApp);
  const themes = useThemingStore((s) => s.themes);
  const selection = useThemingStore((s) => s.selection);
  const [show] = useState(createBuilderPreview);
  const entry = appPreview({
    session: { drafts, active, linked },
    previewOnApp,
    screen: resolvedTheme,
    themes,
    selection,
  });

  useEffect(() => {
    show(entry);
  }, [show, entry]);
  useEffect(() => () => show(null), [show]);
}
