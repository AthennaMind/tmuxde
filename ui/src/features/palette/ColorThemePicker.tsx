import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CommandList, useCommandActive } from "@/shared/ui/kit";
import { isBuiltinThemeId } from "@/features/theming/builtinThemes";
import { compiledTheme, savedThemeLibrary, themesOfScheme } from "@/features/theming/themeChoices";
import {
  setPreviewTheme,
  setThemeSelection,
  useThemingStore,
} from "@/features/theming/themingStore";
import { useThemeMode } from "@/theme/useTheme";
import { matchPalette } from "./paletteMatch";
import { PaletteEmpty, PaletteFooter, PaletteRow, type PaletteItem } from "./PalettePrimitives";
import { usePalette } from "./paletteContext";

const SCHEME_LABELS = { dark: "Dark themes", light: "Light themes" } as const;

/**
 * Color themes of the scheme on screen, as a palette list.
 *
 * It opens on the current theme. Moving the highlight previews the theme
 * under it. Enter or a click keeps it as this device's theme for the scheme.
 * Escape, closing or leaving for a mode restores what showed before,
 * including a draft the theme editor was previewing.
 */
export function ColorThemePicker() {
  const { query, finish } = usePalette();
  const { resolvedTheme: scheme } = useThemeMode();
  const themes = useThemingStore((s) => s.themes);
  const field = scheme === "dark" ? "darkTheme" : "lightTheme";
  const selected = useThemingStore((s) => s.selection[field]);
  const library = savedThemeLibrary(themes);
  const [active, setActive] = useCommandActive();
  // What showed before the picker opened, such as an editor draft, and the
  // theme it opened on.
  const [before] = useState(() => useThemingStore.getState().preview);
  const [initial] = useState(selected);
  // Set once a choice is kept, so closing does not restore over it.
  const kept = useRef(false);

  const items = themesOfScheme(library, scheme).flatMap((theme) => {
    const builtin = isBuiltinThemeId(theme.id);
    const match = matchPalette(query, theme.name, [theme.id, builtin ? "built in" : "yours"]);
    if (!match) return [];
    const hex = compiledTheme(library, theme.id, scheme).hex;
    const item: PaletteItem = {
      id: theme.id,
      label: theme.name,
      detail: builtin ? "Built in" : "Your theme",
      keywords: [theme.id],
      current: theme.id === selected,
      icon: (
        <span
          className="flex size-4 items-end justify-end overflow-hidden rounded-sm border border-line"
          style={{ backgroundColor: hex["surface.base"] }}
        >
          <span className="size-2 rounded-tl-sm" style={{ backgroundColor: hex.brand }} />
        </span>
      ),
      run: () => {
        kept.current = true;
        setThemeSelection(scheme === "dark" ? { darkTheme: theme.id } : { lightTheme: theme.id });
        setPreviewTheme(before);
        finish();
      },
    };
    return [{ item, ranges: match.ranges, score: match.score }];
  });
  if (query.trim()) items.sort((a, b) => b.score - a.score);

  // Open on the current theme. The query box picked the first row already,
  // and runs before this. Later the highlight belongs to the user.
  useLayoutEffect(() => {
    setActive(initial);
  }, [initial, setActive]);

  // Preview the highlighted theme. A theme of the other scheme never shows.
  useEffect(() => {
    if (kept.current) return;
    const entry = active === null ? undefined : library.get(active);
    setPreviewTheme(entry && entry.scheme === scheme ? entry : before);
  }, [active, library, scheme, before]);

  // Closed without a choice: put back what showed before.
  useEffect(
    () => () => {
      if (!kept.current) setPreviewTheme(before);
    },
    [before],
  );

  return (
    <>
      <CommandList aria-label="Color themes">
        {items.length === 0 && (
          <PaletteEmpty>{`No color themes match “${query.trim()}”.`}</PaletteEmpty>
        )}
        {items.map(({ item, ranges }) => (
          <PaletteRow key={item.id} item={item} ranges={ranges} />
        ))}
      </CommandList>
      <PaletteFooter
        left={<span className="truncate">{SCHEME_LABELS[scheme]}</span>}
        right={[
          ["↑↓", "preview"],
          ["↵", "keep"],
          ["esc", "restore"],
        ]}
      />
    </>
  );
}
