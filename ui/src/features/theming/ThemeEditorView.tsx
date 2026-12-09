import { ThemeEditor } from "./ThemeEditor";
import type { ThemeDraft } from "./themeDraft";

export interface ThemeEditorViewProps {
  /**
   * The theme to open. A built in id opens a user copy that extends it. A
   * user id opens that theme. Null opens the active theme of the scheme on
   * screen.
   */
  themeId: string | null;
  /** A new theme to open as an unsaved draft, such as one from imported terminal colors. */
  draft?: ThemeDraft;
  /**
   * False while the page that holds the editor is hidden. Heavy parts
   * unmount then, and the preview stops. Settings mounts the editor only
   * while it shows, so it passes true.
   */
  visible: boolean;
  /** Back to the Theming tab. */
  onClose: () => void;
}

/**
 * The theme editor, as a sub view of the Theming tab. SettingsPanel keys it
 * by `themeId`, so a new target opens a new editor.
 */
export function ThemeEditorView({ themeId, draft, visible, onClose }: ThemeEditorViewProps) {
  return <ThemeEditor themeId={themeId} draft={draft} visible={visible} onClose={onClose} />;
}
