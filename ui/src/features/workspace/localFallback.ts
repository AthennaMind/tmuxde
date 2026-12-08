import { useEffect } from "react";
import type { MachineInfo } from "@/protocol/machines";
import { useMachineStore } from "@/features/connection/machineStore";
import { type MainTab, TERMINAL_TAB, isMachineTab, useMainTabsStore } from "./mainTabsStore";
import { openWorkspace } from "./workspaceTarget";

// With TMUXDE_LOCAL_NODE=false the server runs no machine of its own. Its
// sealed endpoint, machine ID local, still answers for trust: pairing,
// devices and agent keys. Every session, file and repository request there
// fails, and the machine list hides it. Routes without a machine still mean
// local, so the workspace moves to the first online machine instead. While
// none is online, no workspace socket opens and the layout says so.

/** The machine list loaded and does not list the server's own machine. */
export function localHidden(machines: readonly MachineInfo[], loaded: boolean): boolean {
  return loaded && !machines.some((machine) => machine.id === "local");
}

/** The machine to open in place of a hidden local one. Null while none is online. */
export function fallbackMachine(machines: readonly MachineInfo[]): string | null {
  return machines.find((machine) => machine.online && machine.id !== "local")?.id ?? null;
}

/**
 * The tab to show after the move. Settings and the overview belong to no
 * machine and stay. A tab of the hidden machine gives way to the terminal.
 */
export function fallbackTab(tabs: readonly MainTab[], active: string): string {
  const tab = tabs.find((item) => item.id === active);
  return tab && !isMachineTab(tab) ? tab.id : TERMINAL_TAB;
}

export interface LocalFallback {
  /** The active machine is local and the list hides it. Open no socket to it. */
  hidden: boolean;
  /** Hidden, and no other machine is online to move to. */
  stranded: boolean;
}

/**
 * Moves the workspace off a hidden local machine to the first online one.
 * Call it after useActiveTabMachine, so a switch that hook asked for wins.
 */
export function useLocalFallback(): LocalFallback {
  const hidden = useMachineStore(
    (s) => s.activeMachine === "local" && localHidden(s.machines, s.loaded),
  );
  const target = useMachineStore((s) => fallbackMachine(s.machines));
  useEffect(() => {
    if (!hidden || !target || useMachineStore.getState().requested) return;
    const { tabs, active } = useMainTabsStore.getState();
    openWorkspace({
      machineId: target,
      sessionName: "",
      tabId: fallbackTab(tabs, active),
      messages: [],
    });
  }, [hidden, target]);
  return { hidden, stranded: hidden && target === null };
}
