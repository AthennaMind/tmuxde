import { clearMachineStorage } from "./machineContext";
import { disconnectAll } from "./relayRegistry";
import { useConnectionStore } from "./connectionStore";
import { LAST_SESSION_KEY, TOKEN_KEY, clearStored } from "./storageKeys";
import { useCommandStore } from "@/features/terminal/commandStore";
import { useFileStore } from "@/features/files/fileStore";
import { TERMINAL_TAB, useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { useSessionStore } from "@/features/session/sessionStore";

/**
 * Disconnect this browser from the server.
 *
 * Drops the socket, empties the stores and removes the token from
 * localStorage. Nothing on the machine changes. The tmux sessions keep
 * running, hence the button says Disconnect, not Log out. The device key
 * and node pins in IndexedDB stay too. They are this device's identity on
 * its paired machines, not part of the session.
 */
export function disconnectDevice(): void {
  // Drop the socket first. An open connection must not outlive the token
  // that opened it.
  try {
    disconnectAll();
  } catch {
    // Already gone.
  }

  useSessionStore.getState().setSessions([]);
  useSessionStore.getState().setActiveSession(null);
  useConnectionStore.getState().setStatus("disconnected");
  useConnectionStore.getState().resetReconnect();
  useCommandStore.getState().clearHistory();
  useFileStore.getState().setEntries([]);
  useFileStore.getState().setSelectedFile(null);
  useFileStore.getState().setFileContent(null);
  useMainTabsStore.setState({ tabs: [], active: TERMINAL_TAB, order: [] });

  clearStored(TOKEN_KEY);
  clearStored(LAST_SESSION_KEY);
  clearMachineStorage();

  // A full navigation, not a router push. Several stores are module state
  // with no reset, such as the relay client singleton. A reload leaves
  // nothing behind, and the user is on the way to the login page anyway.
  if (typeof window !== "undefined") window.location.assign("/login");
}
