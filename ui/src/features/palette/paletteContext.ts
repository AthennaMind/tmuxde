import { createContext, useContext } from "react";
import type { PaletteMode } from "./paletteKey";

/**
 * Where focus goes as the palette closes. `terminal` focuses the terminal.
 * `editor` and `page` leave focus to the action: editor navigation, or a
 * reveal on a page such as Settings. Unset returns focus to the opener.
 */
export type PaletteFocus = "terminal" | "editor" | "page";

export interface PaletteContextValue {
  query: string;
  /** Close and choose focus destination. */
  finish: (focus?: PaletteFocus) => void;
  setMode: (mode: PaletteMode) => void;
  /** Show a spinner in the input while a mode waits on the network. */
  setBusy: (busy: boolean) => void;
}

export const PaletteContext = createContext<PaletteContextValue | null>(null);

export function usePalette(): PaletteContextValue {
  const value = useContext(PaletteContext);
  if (!value) throw new Error("usePalette outside Palette");
  return value;
}
