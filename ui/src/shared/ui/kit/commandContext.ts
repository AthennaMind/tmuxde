import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { CommandStore } from "./commandStore";

export interface CommandContextValue {
  store: CommandStore;
  listId: string;
}

export const CommandContext = createContext<CommandContextValue | null>(null);

export function useCommand(): CommandContextValue {
  const context = useContext(CommandContext);
  if (!context) throw new Error("Command parts must sit inside CommandRoot");
  return context;
}

/**
 * The active row's value, and a setter that moves the highlight and scrolls
 * the row into view. For content that follows the highlight, such as a live
 * preview, or a list that opens on the current choice. Renders only when the
 * active row changes. Use inside CommandRoot.
 */
export function useCommandActive(): readonly [string | null, (value: string | null) => void] {
  const { store } = useCommand();
  const active = useSyncExternalStore(store.subscribe, store.active, () => null);
  const select = useCallback((value: string | null) => store.set(value, true), [store]);
  return [active, select] as const;
}
