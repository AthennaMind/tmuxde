import { create } from "zustand";

interface PairDialogState {
  open: boolean;
}

/**
 * One pairing dialog for the whole workspace. It always pairs this browser
 * with the server. It lives in the layout, so a success stays on screen
 * while the views that opened it change.
 */
export const usePairDialogStore = create<PairDialogState>(() => ({ open: false }));

export function openPairDialog(): void {
  usePairDialogStore.setState({ open: true });
}

export function closePairDialog(): void {
  usePairDialogStore.setState({ open: false });
}
