import { create } from "zustand";

interface InviteDialogState {
  open: boolean;
}

/**
 * The dialog that adds this browser to every machine with an invite code.
 * It lives beside the pairing dialog in the layout.
 */
export const useInviteDialogStore = create<InviteDialogState>(() => ({ open: false }));

export function openInviteDialog(): void {
  useInviteDialogStore.setState({ open: true });
}

export function closeInviteDialog(): void {
  useInviteDialogStore.setState({ open: false });
}
