import { useSyncExternalStore } from "react";
import { getThemeSettingSources, subscribeThemeSettingSources } from "./settingsBridge";

/** Where each theme key comes from now. Renders only when one changes. */
export function useThemeSettingSources() {
  return useSyncExternalStore(
    subscribeThemeSettingSources,
    getThemeSettingSources,
    getThemeSettingSources,
  );
}
