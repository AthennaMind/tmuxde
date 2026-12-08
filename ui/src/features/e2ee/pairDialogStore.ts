import { create } from "zustand";

/** The machine the pairing dialog is open for. */
export interface PairTarget {
  machineId: string;
  /** Machine name, as the sidebar shows it. */
  name: string;
  /** Host name where `tmuxde pair` runs. */
  host: string;
  /** The server's own node. */
  local: boolean;
}

interface PairDialogState {
  target: PairTarget | null;
}

/**
 * One pairing dialog for the whole workspace. It lives in the layout, so a
 * success stays on screen while the views that opened it change.
 */
export const usePairDialogStore = create<PairDialogState>(() => ({ target: null }));

export function openPairDialog(target: PairTarget): void {
  usePairDialogStore.setState({ target });
}

export function closePairDialog(): void {
  usePairDialogStore.setState({ target: null });
}
