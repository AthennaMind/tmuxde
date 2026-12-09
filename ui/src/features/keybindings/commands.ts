import { filesDisabled, useConnectionStore } from "@/features/connection/connectionStore";
import { useMachineStore } from "@/features/connection/machineStore";
import { toggleDictation } from "@/features/dictation/dictation";
import { disconnectDevice } from "@/features/connection/signOut";
import type { PaletteMode } from "@/features/palette/paletteKey";
import {
  confirmAfterPalette,
  togglePalette,
  togglePalettePicker,
  usePaletteStore,
} from "@/features/palette/paletteStore";
import { THEMING_SECTION, revealSettingsSection } from "@/features/settings/settingsReveal";
import { openThemeBuilder } from "@/features/settings/settingsViewStore";
import { useShortcutsDialog } from "@/features/palette/shortcutsDialogStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { applyFontZoom, fontZoomSurface } from "@/features/terminal/fontZoom";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { OVERVIEW_TAB, TERMINAL_TAB, useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { canStepView, stepView } from "@/features/workspace/viewStep";
import { activateView } from "@/features/workspace/workspaceTarget";
import { isMobileViewport } from "@/shared/mobileQuery";
import { setThemeFromCommand } from "@/theme/themeContext";
import { COMMAND_IDS, COMMAND_INFO, type CommandId, type CommandInfo } from "./commandIds";

/**
 * What every command id does, wired to the actions the palette and the old
 * key handlers used.
 */

export interface CommandContext {
  /** `args` of the binding entry. Any JSON, so a command checks its shape. */
  args?: unknown;
  /** The key press that ran the command. Absent when the palette runs it. */
  event?: KeyboardEvent;
}

export interface Command extends CommandInfo {
  id: CommandId;
  /** Returns false when it did not handle the key, so the browser keeps it. */
  run: (ctx: CommandContext) => boolean | void;
  /** False skips the command and lets the key through. */
  enabled?: () => boolean;
}

type Behaviour = Pick<Command, "run" | "enabled">;

const PALETTE_MODES: readonly PaletteMode[] = ["commands", "files", "code", "terminals"];

/** The key landed in a dialog other than the palette. */
function inOtherDialog(event: KeyboardEvent | undefined): boolean {
  const target = event?.target as Element | null | undefined;
  return (
    typeof target?.closest === "function" && !!target.closest('[role="dialog"]:not([data-palette])')
  );
}

function palette(mode: PaletteMode): Behaviour {
  return {
    run: ({ event }) => {
      // Another dialog owns the keyboard. The palette itself switches modes.
      if (inOtherDialog(event)) return;
      togglePalette(mode);
    },
  };
}

/** Ctrl with -, = or 0 sizes the focused terminal or code view. */
function zoom(step: -1 | 0 | 1): Behaviour {
  return {
    run: ({ event }) => {
      // Run from the palette there is no key target. The terminal is meant.
      const surface = event ? fontZoomSurface(event.target) : "terminal";
      // Nothing to size. The browser keeps the key for page zoom.
      if (!surface) return false;
      applyFontZoom(surface, step);
    },
  };
}

/** The settings page: a main tab on desktop, the Settings view on a phone. */
function openSettings(): void {
  if (isMobileViewport()) useUiStore.getState().setMobileTab("settings");
  else useMainTabsStore.getState().openSettings();
}

function closeViews(close: () => void): void {
  close();
  activateView(useMainTabsStore.getState().active);
}

const BEHAVIOUR: Record<CommandId, Behaviour> = {
  "palette.commands": palette("commands"),
  "palette.code": palette("code"),
  "palette.files": palette("files"),
  "palette.terminals": palette("terminals"),
  // `args.mode` picks the mode. Toggles like the commands above, so a second
  // press closes the palette again.
  "palette.open": {
    run: ({ args, event }) => {
      if (inOtherDialog(event)) return;
      const wanted = typeof args === "object" && args !== null && "mode" in args ? args.mode : null;
      const mode = PALETTE_MODES.find((entry) => entry === wanted) ?? "commands";
      togglePalette(mode);
    },
  },

  "sidebar.toggle": { run: () => useUiStore.getState().toggleSidebar() },
  "sidebar.files": {
    enabled: () => !filesDisabled(useConnectionStore.getState().capabilities),
    run: () => {
      // Desktop has no Files tab. It has a sidebar view.
      if (isMobileViewport()) useUiStore.getState().setMobileTab("files");
      else useUiStore.getState().toggleSidebarView("files");
    },
  },
  "zen.toggle": {
    run: () => {
      const zenMode = !useUiStore.getState().zenMode;
      usePaletteStore.setState({ open: false, prompt: null, confirm: null });
      useShortcutsDialog.setState({ open: false });
      if (zenMode) {
        useMachineStore.setState({ createSession: false });
        useMainTabsStore.getState().showTerminal();
        useUiStore.setState({ zenMode, mobileTab: "terminal", terminalSearchOpen: false });
      } else {
        useUiStore.setState({ zenMode });
      }
    },
  },
  "overview.toggle": {
    run: () => {
      // The overview tab, and back to the terminal on a second press.
      const tabs = useMainTabsStore.getState();
      const mobile = isMobileViewport();
      if (tabs.active !== OVERVIEW_TAB) tabs.openOverview();
      else {
        tabs.showTerminal();
        // Focus was in the page that just went away.
        if (!mobile) requestAnimationFrame(() => getTerminalHandle()?.focus());
      }
      if (mobile) useUiStore.getState().setMobileTab("terminal");
    },
  },
  "settings.open": { run: openSettings },
  // The reveal switches to the tab, then scrolls to it once it renders.
  "settings.openTheming": {
    run: () => {
      openSettings();
      revealSettingsSection(THEMING_SECTION);
    },
  },
  "shortcuts.open": { run: () => useShortcutsDialog.setState({ open: true }) },
  // Terminal sessions and tabs, in strip order.
  "views.previous": { enabled: canStepView, run: () => stepView(-1) },
  "views.next": { enabled: canStepView, run: () => stepView(1) },
  "views.close": {
    enabled: () => {
      const { active, tabs } = useMainTabsStore.getState();
      return active !== TERMINAL_TAB && tabs.some((tab) => tab.id === active);
    },
    run: () => {
      const tabs = useMainTabsStore.getState();
      closeViews(() => tabs.closeTab(tabs.active));
    },
  },
  "views.closeAll": {
    enabled: () => useMainTabsStore.getState().tabs.length > 0,
    run: () => closeViews(() => useMainTabsStore.getState().closeTabs("all")),
  },

  "terminal.zoomIn": zoom(1),
  "terminal.zoomOut": zoom(-1),
  "terminal.zoomReset": zoom(0),
  "terminal.search": {
    enabled: () => !!useSessionStore.getState().activeSessionId,
    run: () => useUiStore.getState().setTerminalSearchOpen(true),
  },

  "dictation.toggle": {
    enabled: () => useConnectionStore.getState().features.has("dictation"),
    run: () => toggleDictation(),
  },

  "session.disconnect": {
    run: () =>
      confirmAfterPalette({
        title: "Disconnect this browser?",
        description:
          "The relay token is removed from this browser. You need it to sign in again. Your tmux sessions keep running.",
        label: "Disconnect",
        run: disconnectDevice,
      }),
  },

  "theme.light": { run: () => setThemeFromCommand("light") },
  "theme.dark": { run: () => setThemeFromCommand("dark") },
  "theme.system": { run: () => setThemeFromCommand("system") },
  // Themes of the scheme on screen, previewed as the highlight moves.
  "theme.selectColorTheme": {
    run: ({ event }) => {
      if (inOtherDialog(event)) return;
      togglePalettePicker("colorTheme");
    },
  },
  // The builder on the active theme. A built in theme opens as a user copy.
  "theme.customize": { run: () => openThemeBuilder({ kind: "theme", themeId: null }) },
  // A blank theme. Scheme and start point are picked in the builder.
  "theme.new": { run: () => openThemeBuilder({ kind: "new" }) },
  // The builder as it was left, or the active theme when nothing is open.
  "theme.openBuilder": { run: () => openThemeBuilder() },
};

const COMMANDS = new Map<string, Command>(
  COMMAND_IDS.map((id) => [id, { id, ...COMMAND_INFO[id], ...BEHAVIOUR[id] }]),
);

export function getCommand(id: string): Command | undefined {
  return COMMANDS.get(id);
}

/**
 * Run a command by id, as the palette does. True when it ran and handled
 * the action. A disabled command does nothing and returns false.
 */
export function runCommand(id: CommandId, ctx: CommandContext = {}): boolean {
  const command = COMMANDS.get(id);
  if (!command || (command.enabled && !command.enabled())) return false;
  return command.run(ctx) !== false;
}
