import { SlidersHorizontal } from "lucide-react";
import { runCommand } from "@/features/keybindings/commands";
import { revealSetting, settingSearchEntries } from "@/features/settings/settingsReveal";
import type { PaletteFocus } from "./paletteContext";
import type { PaletteItem } from "./PalettePrimitives";

/**
 * Words beside the label of the Settings command. Its label has no verb,
 * so "open" lets "open settings" find it, as the command title says.
 */
export const SETTINGS_KEYWORDS = ["open", "preferences", "theme", "font"];

/**
 * The same for Theming settings. No "colors": "color theme" should find
 * the theme picker first.
 */
export const THEMING_SETTINGS_KEYWORDS = ["open", "preferences", "theme", "font", "appearance"];

/**
 * One palette entry per setting row a reveal can land on. A search finds
 * it by the row's name, description, section or key. Each opens Settings
 * on the row's tab, then scrolls to the row and focuses it. The reveal
 * owns focus, so the palette leaves it alone as it closes.
 */
export function settingItems(finish: (focus?: PaletteFocus) => void): PaletteItem[] {
  return settingSearchEntries().map((entry) => ({
    id: `setting:${entry.key}`,
    label: entry.label,
    detail: entry.section,
    // The description goes in word by word. A query word then has to match
    // inside one of them, so "open" no longer matches letters spread over
    // the whole sentence.
    keywords: [
      "settings",
      "preferences",
      entry.section,
      ...entry.description.split(/\s+/).filter(Boolean),
      entry.key,
    ],
    icon: <SlidersHorizontal />,
    run: () => {
      runCommand("settings.open");
      revealSetting(entry.key);
      finish("page");
    },
  }));
}
