import type { ThemeEntry, ThemeScheme } from "@/protocol";
import { isDraftDirty } from "@/features/theming/themeDraft";
import { createPreviewOwner } from "@/features/theming/themingStore";
import type { BuilderSession } from "./builderSession";
import { previewOf } from "./builderTheme";

/**
 * The builder's preview on the whole app. Only the draft of the scheme on
 * screen can show there, since the app shows one theme per scheme.
 */

export interface AppPreviewInput {
  session: BuilderSession;
  /** The header toggle "Preview on app". */
  previewOnApp: boolean;
  /** The scheme on screen. */
  screen: ThemeScheme;
  /** Saved user themes. */
  themes: readonly ThemeEntry[];
  /** This device's theme per scheme. */
  selection: { darkTheme: string; lightTheme: string };
}

/**
 * The entry to show on the app, or null for the saved themes. The active
 * draft shows while its scheme is on screen. A saved theme in use without
 * changes needs no preview, since it already shows.
 */
export function appPreview(input: AppPreviewInput): ThemeEntry | null {
  const { session, screen } = input;
  if (!input.previewOnApp || session.active !== screen) return null;
  const draft = session.drafts[screen];
  if (!draft) return null;
  const selected = screen === "dark" ? input.selection.darkTheme : input.selection.lightTheme;
  const inUse = draft.savedId !== null && selected === draft.savedId;
  if (inUse && !isDraftDirty(draft, input.themes)) return null;
  return previewOf(draft.theme);
}

type Schedule = (run: () => void) => () => void;

function nextFrame(run: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}

/**
 * A preview owner for one mounted builder. An entry applies on the next
 * frame, so a slider drag sets the app theme at most once a frame. Null
 * restores at once, and only clears the preview this owner set, so the
 * palette picker or another builder keeps its own.
 */
export function createBuilderPreview(
  schedule: Schedule = nextFrame,
): (entry: ThemeEntry | null) => void {
  const owner = createPreviewOwner();
  let pending: ThemeEntry | null = null;
  let cancel: (() => void) | null = null;
  return (entry) => {
    if (entry === null) {
      cancel?.();
      cancel = null;
      pending = null;
      owner(null);
      return;
    }
    pending = entry;
    if (cancel) return;
    cancel = schedule(() => {
      cancel = null;
      const next = pending;
      pending = null;
      if (next) owner(next);
    });
  };
}
