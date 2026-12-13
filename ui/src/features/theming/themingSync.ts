import { registerThemesSink } from "@/features/settings/userDocumentsStore";
import { startDesktopAppearance } from "./desktopAppearance";
import { applyThemesDocument, startTheming, stopTheming } from "./themingStore";

/**
 * Link the `themes` user document to the theming store.
 *
 * `features/settings/settingsSync.ts` starts it at module init, after the
 * cached documents hydrate and the settings bridge applied this device's
 * values. Registering the sink delivers the cached `themes.json` at once,
 * so the first compile runs with every input, before the first render.
 * Every later load or save of the document recompiles. The link lives as
 * long as the page. In the desktop app it also reports each applied theme
 * to the window, see `desktopAppearance.ts`.
 */

let stop: (() => void) | null = null;

/** Start the link and apply the compiled theme. Idempotent. Returns the stop function. */
export function startThemingSync(): () => void {
  if (stop) return stop;
  const unregister = registerThemesSink((document, issues) => {
    applyThemesDocument(document, issues);
  });
  startTheming();
  const stopDesktop = startDesktopAppearance();
  const done = () => {
    unregister();
    stopTheming();
    stopDesktop();
    if (stop === done) stop = null;
  };
  stop = done;
  return done;
}
