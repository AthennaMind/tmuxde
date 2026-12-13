import { create } from "zustand";
import { onDisconnectAll } from "@/features/connection/relayRegistry";
import type { PaletteMode } from "./paletteKey";

export type { PaletteMode };

/** A second step that reuses the palette input, such as a new window name. */
export interface PalettePrompt {
  label: string;
  placeholder: string;
  hint: string;
  initial?: string;
  submit: (value: string) => void;
}

/** A destructive step confirmed after the palette closes. */
export interface PaletteConfirm {
  title: string;
  description: string;
  label: string;
  run: () => void;
}

/**
 * A list that takes the palette's place until it closes, such as the color
 * theme picker. It has no mode chip and no binding of its own. Commands open
 * it.
 */
export type PalettePicker = "colorTheme";

interface PaletteState {
  open: boolean;
  mode: PaletteMode;
  prompt: PalettePrompt | null;
  confirm: PaletteConfirm | null;
  picker: PalettePicker | null;
}

export const usePaletteStore = create<PaletteState>(() => ({
  open: false,
  mode: "commands",
  prompt: null,
  confirm: null,
  picker: null,
}));

export function openPalette(mode: PaletteMode = "commands"): void {
  usePaletteStore.setState({ open: true, mode, prompt: null, picker: null });
}

/** A shortcut press opens its mode, switches to it, or closes it again. */
export function togglePalette(mode: PaletteMode): void {
  const state = usePaletteStore.getState();
  if (state.open && state.mode === mode && !state.prompt && !state.picker) closePalette();
  else openPalette(mode);
}

/** Open a picker, or close it when it shows already. */
export function togglePalettePicker(picker: PalettePicker): void {
  const state = usePaletteStore.getState();
  if (state.open && state.picker === picker) closePalette();
  else usePaletteStore.setState({ open: true, prompt: null, picker });
}

export function closePalette(): void {
  usePaletteStore.setState({ open: false, prompt: null, picker: null });
}

export function promptInPalette(prompt: PalettePrompt): void {
  usePaletteStore.setState({ prompt });
}

export function confirmAfterPalette(confirm: PaletteConfirm): void {
  usePaletteStore.setState({ open: false, prompt: null, picker: null, confirm });
}

// Sign out closes every palette step, including pending confirmations.
onDisconnectAll(() =>
  usePaletteStore.setState({ open: false, prompt: null, picker: null, confirm: null }),
);
