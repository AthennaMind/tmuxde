import type { ThemeScheme } from "@/protocol";
import { useThemingStore } from "@/features/theming/themingStore";
import { builderTheme, type BuilderTheme } from "./builderTheme";
import { useThemeBuilderStore } from "./themeBuilderStore";

/**
 * The compiled draft of one scheme, the active one by default, with its
 * parent, its saved version, issues and state. Null without a draft. Every
 * caller shares one compile per edit.
 */
export function useBuilderTheme(scheme?: ThemeScheme): BuilderTheme | null {
  const drafts = useThemeBuilderStore((s) => s.drafts);
  const active = useThemeBuilderStore((s) => s.active);
  const themes = useThemingStore((s) => s.themes);
  return builderTheme(drafts, scheme ?? active, themes);
}
