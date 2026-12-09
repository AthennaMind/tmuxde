import { Spinner, TabList, TabPanel, Tabs, cx, type TabItem } from "@/shared/ui/kit";
import { lazyComponent } from "@/shared/lazyComponent";
import { useUiStore } from "@/features/workspace/uiStore";
import { settingsHint } from "./SettingsRows";
import {
  closeThemeBuilderView,
  openThemeEditor,
  showSettingsTab,
  useSettingsViewStore,
  type SettingsTabId,
} from "./settingsViewStore";

const SETTINGS_TAB_ITEMS: readonly TabItem<SettingsTabId>[] = [
  { value: "general", label: "General" },
  { value: "theming", label: "Theming" },
];

/** Shown while a tab's code loads, the first time it opens. */
const loading = (
  <div className="flex justify-center py-10 text-text-muted">
    <Spinner size="md" label="Loading settings" />
  </div>
);

// Each tab loads its code the first time it shows. The theme engine that
// paints the app stays in the first load. The gallery, the builder and
// the General sections do not.
const GeneralSettings = lazyComponent(
  () => import("./GeneralSettings").then((m) => m.GeneralSettings),
  loading,
);
const ThemingSection = lazyComponent(
  () => import("@/features/theming/ThemingSection").then((m) => m.ThemingSection),
  loading,
);
const ThemeBuilder = lazyComponent(
  () => import("@/features/themeBuilder/ThemeBuilder").then((m) => m.ThemeBuilder),
  loading,
);

/**
 * Every setting, in two tabs: General and Theming.
 *
 * Desktop shows it as a main-area tab, the phone as its Settings tab. Touch
 * means the phone layout, see `GeneralSettings.tsx` for what it changes.
 *
 * The open tab is kept on this device, see `settingsViewStore.ts`. Only the
 * open tab is mounted, and each loads its code the first time it shows.
 * The theme builder is a main tab on desktop. The phone shows it here, in
 * place of the page at full height, and mounts it only while this page
 * shows. Its drafts live in the builder store, so they wait while the
 * phone shows another view.
 *
 * Most settings sync through the server. App and terminal themes, UI
 * scale, density, font size, file text size and GPU rendering stay on the
 * device, and their rows say so.
 *
 * Sections read their stores field by field. The phone keeps this page
 * mounted while hidden, and a pinch writes `fontSize` many times a second.
 * Only the section showing font size should render for it. Theme cards
 * unmount while the page is hidden.
 */
export function SettingsPanel({
  touch = true,
  className,
}: {
  touch?: boolean;
  className?: string;
}) {
  const tab = useSettingsViewStore((s) => s.tab);
  const builder = useSettingsViewStore((s) => touch && s.builder);
  // The phone hides this page behind its other views and keeps it mounted.
  const visible = useUiStore((s) => !touch || s.mobileTab === "settings");

  if (builder) {
    // Mounted only while the page shows, so its preview ends with the page.
    // The drafts wait in the builder store.
    return (
      <div className={cx("flex flex-col bg-surface-base", className)}>
        {visible && (
          <ThemeBuilder
            layout="phone"
            onBack={closeThemeBuilderView}
            onClose={closeThemeBuilderView}
            className="min-h-0 flex-1"
          />
        )}
      </div>
    );
  }

  return (
    <div className={cx("@container overflow-y-auto overscroll-contain bg-surface-base", className)}>
      <div className="mx-auto w-full max-w-2xl space-y-8 px-4 pt-6 pb-16 @lg:px-8 @lg:pt-8">
        <header className="space-y-1">
          <h1 className="text-ui-xl text-balance">Settings</h1>
          <p className={settingsHint}>
            Settings sync through the server to every browser you sign in from. App and terminal
            themes, UI scale, density, terminal font size, file and diff text size and GPU rendering
            stay on this device.
          </p>
        </header>
        <Tabs value={tab} onValueChange={showSettingsTab} className="space-y-8">
          <TabList items={SETTINGS_TAB_ITEMS} aria-label="Settings" className="max-w-sm" />
          <TabPanel value="general" className="space-y-8">
            <GeneralSettings touch={touch} />
          </TabPanel>
          <TabPanel value="theming">
            <ThemingSection touch={touch} visible={visible} onEditTheme={openThemeEditor} />
          </TabPanel>
        </Tabs>
      </div>
    </div>
  );
}
