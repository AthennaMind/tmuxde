import { LayoutGrid, Search } from "lucide-react";
import { useMachineStore } from "@/features/connection/machineStore";
import { openWorkspace } from "./workspaceTarget";
import { OVERVIEW_TAB, TERMINAL_TAB, useMainTabsStore } from "./mainTabsStore";
import { SessionTree } from "./SessionTree";
import { PanelHeader, PanelIconButton } from "./PanelHeader";
import { openPalette } from "@/features/palette/paletteStore";
import { useShortcutTitle } from "@/features/keybindings/shortcutLabel";
import { ServerPairNotice } from "@/features/e2ee/ServerPairNotice";

/**
 * Every machine's session tree. `visible` is false while the trees stay
 * mounted under another view, which pauses their clocks and requests.
 * `sidebarToggle` is false where the list stands without the sidebar, as
 * beside a trust screen.
 */
export function MachinesTree({
  onCreateSession,
  visible = true,
  sidebarToggle = true,
}: {
  onCreateSession: () => void;
  visible?: boolean;
  sidebarToggle?: boolean;
}) {
  const machines = useMachineStore((s) => s.machines);
  const loaded = useMachineStore((s) => s.loaded);
  const error = useMachineStore((s) => s.error);
  const overviewActive = useMainTabsStore((s) => s.active === OVERVIEW_TAB);
  const overviewLabel = useShortcutTitle("Overview", "overview.toggle");

  return (
    <div className="flex min-h-0 flex-1 flex-col font-chrome">
      <PanelHeader title="Sessions" showSidebarToggle={sidebarToggle}>
        <PanelIconButton
          label="Search terminals"
          icon={Search}
          onClick={() => openPalette("terminals")}
        />
        <PanelIconButton
          label={overviewLabel}
          icon={LayoutGrid}
          pressed={overviewActive}
          onClick={() => {
            const tabs = useMainTabsStore.getState();
            if (overviewActive) tabs.showTerminal();
            else tabs.openOverview();
          }}
        />
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <p role="status" className="px-3 py-2 text-ui-md text-text-muted">
            Server unavailable
          </p>
        )}
        {!loaded && !error && (
          <p role="status" className="px-3 py-2 text-ui-md text-text-muted">
            Loading machines
          </p>
        )}
        {loaded && !machines.length && (
          <p className="px-3 py-2 text-ui-md text-text-muted">No machines registered</p>
        )}
        <ServerPairNotice />
        {machines.map((machine) => (
          <SessionTree
            key={machine.id}
            machine={machine}
            visible={visible}
            onCreateSession={() => {
              if (machine.id === useMachineStore.getState().activeMachine) {
                onCreateSession();
              } else if (
                openWorkspace({
                  machineId: machine.id,
                  sessionName: "",
                  tabId: TERMINAL_TAB,
                  messages: [],
                })
              ) {
                useMachineStore.setState({ createSession: true });
              }
            }}
          />
        ))}
      </div>
    </div>
  );
}
