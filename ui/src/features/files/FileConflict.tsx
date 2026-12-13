import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { watchFontFaces } from "@/features/terminal/terminalFont";
import { getMonacoLanguage } from "./fileUtils";
import {
  applyMonacoTheme,
  monacoDiffOptions,
  monacoFontOptions,
  monacoModelOptions,
  useCodeFont,
  useCodeTypography,
  useMonacoTheme,
} from "./monacoTheme";
import "./monacoWorkers";
import "./monacoLanguages";

export function FileConflict({ path, disk, draft }: { path: string; disk: string; draft: string }) {
  useMonacoTheme();
  const container = useRef<HTMLDivElement>(null);
  const zoom = useTerminalStore((state) => state.codeZoom);
  const weight = useTerminalStore((state) => state.codeWeight);
  // The theme's code face and metrics, like the editor beside it.
  const codeFont = useCodeFont();
  const typography = useCodeTypography();
  // The editor settings that fit a read only diff, and the tab size.
  const editorSettings = useSettingsStore((state) => state.editor);

  useEffect(() => {
    if (!container.current) return;
    const language = getMonacoLanguage(path);
    const original = monaco.editor.createModel(disk, language);
    const modified = monaco.editor.createModel(draft, language);
    // Tab characters take the Tab size setting on both sides. Bracket colors
    // are a model option too.
    const modelOptions = { tabSize: editorSettings.tabSize, ...monacoModelOptions(editorSettings) };
    original.updateOptions(modelOptions);
    modified.updateOptions(modelOptions);
    const editor = monaco.editor.createDiffEditor(container.current, {
      theme: applyMonacoTheme(),
      ...monacoDiffOptions(editorSettings),
      readOnly: true,
      occurrencesHighlight: "off",
      automaticLayout: true,
      renderSideBySide: true,
      scrollBeyondLastLine: false,
      // Monaco's own default here is no ligatures. A theme can turn them on.
      ...monacoFontOptions(typography, zoom, { ligatures: false }),
      fontFamily: codeFont,
      fontWeight: String(weight),
    });
    const viewModel = editor.createViewModel({ original, modified });
    editor.setModel(viewModel);
    // Monaco measures glyphs once. A face that lands after mount leaves the
    // cursor off the text until it measures again. Only the first face, so
    // the fallbacks in the list do not download.
    let disposed = false;
    const face = codeFont.split(",")[0]!.trim();
    void document.fonts
      .load(`${weight} 16px ${face}`, "W")
      .then(() => {
        if (!disposed) monaco.editor.remeasureFonts();
      })
      .catch(() => {});
    // Faces of the list that load later, or uploads that register, too.
    const stopWatching = watchFontFaces(codeFont, () => monaco.editor.remeasureFonts());
    return () => {
      disposed = true;
      stopWatching();
      // Detach now, then release models after the worker finishes reading them.
      editor.setModel(null);
      editor.dispose();
      void viewModel.waitForDiff().finally(() => {
        viewModel.dispose();
        original.dispose();
        modified.dispose();
      });
    };
  }, [path, disk, draft, zoom, weight, codeFont, typography, editorSettings]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex justify-between border-b px-3 py-2 text-xs text-text-muted">
        <span>Current disk version</span>
        <span>Your edits</span>
      </div>
      <div ref={container} className="min-h-0 flex-1" />
    </div>
  );
}
