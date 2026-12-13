import { useComments } from "./commentStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useAlertStore } from "@/shared/alertStore";
import type { FileTab } from "@/features/workspace/mainTabsStore";
import { useFileDrafts } from "./fileDrafts";
import Editor, { loader } from "@monaco-editor/react";
import type { OnMount, OnChange } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { watchFontFaces } from "@/features/terminal/terminalFont";
import {
  applyMonacoTheme,
  monacoEditorOptions,
  monacoFontOptions,
  monacoModelOptions,
  useCodeFont,
  useCodeTypography,
  useMonacoTheme,
} from "./monacoTheme";
import { EditorGitChanges } from "./editorGitChanges";
import { AgentComments } from "./AgentComments";
import { FileLoading } from "./FileLoading";
// Before loader.config, so Monaco finds the bundled workers.
import "./monacoWorkers";
import "./monacoLanguages";

// Configure @monaco-editor/react to use the locally installed monaco-editor
// instead of fetching from CDN
loader.config({ monaco });

type CodeEditor = Parameters<OnMount>[0];

interface MonacoEditorProps {
  file?: { path: string; machine: string; truncated?: boolean };
  /**
   * The text to show. Monaco takes it at mount, and again whenever
   * `revision` changes. Edits in the editor do not come back through it.
   */
  content: string;
  /** Retain model and view state while a file tab is inactive. */
  modelPath?: string;
  /**
   * Changes when `content` is replaced from outside, as by a load. Typing
   * leaves it alone. Defaults to `content`, so every new text counts.
   */
  revision?: unknown;
  language: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
  wordWrap?: "on" | "off";
  fontSize?: number;
  position?: FileTab["position"];
  onNavigate?: () => void;
}

export function MonacoEditor({
  content,
  modelPath,
  file,
  revision = content,
  language,
  readOnly = false,
  onChange,
  onSave,
  wordWrap = "on",
  fontSize: fixedFontSize,
  position,
  onNavigate,
}: MonacoEditorProps) {
  const theme = useMonacoTheme();
  // Set once Monaco has mounted. The effects below reach it through this.
  const [editor, setEditor] = useState<CodeEditor | null>(null);
  // Weight in effect: the user's setting, else the theme's, else the default.
  const codeWeight = useTerminalStore((s) => s.codeWeight);
  const codeFont = useCodeFont();
  // Size, leading, spacing and ligatures of the theme's code font. The size
  // follows the code zoom unless the caller fixes it.
  const codeTypography = useCodeTypography();
  const codeZoom = useTerminalStore((s) => s.codeZoom);
  const fontOptions = monacoFontOptions(codeTypography, codeZoom, { fixedSize: fixedFontSize });
  // Minimap, line numbers, whitespace, cursor, scrolling, guides and tab size.
  const editorSettings = useSettingsStore((s) => s.editor);
  const editorOptions = monacoEditorOptions(editorSettings);

  // The package calls the `onMount` of its first render, once. It only
  // hands the editor over. Everything that reads props runs in effects.
  const handleMount: OnMount = useCallback((mounted) => {
    setEditor(mounted);
  }, []);

  // Monaco measures glyphs once. If the web font lands after mount, or a
  // theme picks another face, those widths are stale and the cursor drifts
  // off the text.
  useEffect(() => {
    if (!editor) return;
    // Only the first face, so the fallbacks in the list do not download.
    // Static faces have a file per weight, so ask for the weight in use.
    const face = codeFont.split(",")[0]!.trim();
    void document.fonts
      .load(`${codeWeight} 16px ${face}`, "W")
      .then(() => monaco.editor.remeasureFonts())
      .catch(() => {});
  }, [editor, codeFont, codeWeight]);

  // A face of the list that loads later, such as a bold or fallback face, or
  // a font uploaded on this device that registers, changes glyph widths too.
  useEffect(() => {
    if (!editor) return;
    return watchFontFaces(codeFont, () => monaco.editor.remeasureFonts());
  }, [editor, codeFont]);

  // Bracket colors are a model option. Retained models switch under the
  // editor, so each model the editor shows gets it.
  const bracketPairColors = editorSettings.bracketPairColors;
  useEffect(() => {
    if (!editor) return;
    const options = monacoModelOptions({ bracketPairColors });
    const apply = () => editor.getModel()?.updateOptions(options);
    apply();
    const listener = editor.onDidChangeModel(apply);
    return () => listener.dispose();
  }, [editor, bracketPairColors]);

  useLayoutEffect(() => {
    if (!editor) return;
    // The package creates Monaco in a display:none container. Size and paint
    // it before revealing it instead of waiting for automaticLayout's observer.
    editor.layout();
    editor.render(true);
    // A slow editor mount must not interrupt naming another file in the tree.
    if (!document.querySelector("[data-file-name-input]")) editor.focus();
  }, [editor]);

  /*
   * Monaco owns the text while someone types. A controlled `value` raced
   * the keyboard: the package's update effect could still hold the text of
   * the render before the last key and write it back over that key. The
   * text goes in at mount through `defaultValue`, and again for each new
   * revision. An edit keeps the undo history. A read-only editor refuses
   * edits, so it gets the text set.
   */
  const showContent = useEffectEvent((target: CodeEditor) => {
    if (target.getValue() === content) return;
    if (readOnly) {
      target.setValue(content);
      return;
    }
    const model = target.getModel();
    if (!model) return;
    target.executeEdits("", [
      { range: model.getFullModelRange(), text: content, forceMoveMarkers: true },
    ]);
    target.pushUndoStop();
  });
  useEffect(() => {
    if (editor) showContent(editor);
  }, [editor, revision]);

  const navigated = useEffectEvent(() => onNavigate?.());
  useEffect(() => {
    if (!editor || !position) return;
    const range = {
      startLineNumber: position.line,
      endLineNumber: position.endLine ?? position.line,
      startColumn: position.column,
      endColumn: position.endColumn,
    };
    if (position.commentId && file) {
      const key = JSON.stringify([file.machine, useSessionStore.getState().activeSessionId]);
      const c = useComments.getState().batches[key]?.find((item) => item.id === position.commentId);
      if (c && editor.getModel()?.getValueInRange(range).replaceAll("\r\n", "\n") !== c.snippet) {
        useAlertStore
          .getState()
          .push("info", "File changed. Review the original selection in the batch.");
        navigated();
        return;
      }
    }
    editor.setSelection(range);
    editor.revealRangeInCenter(range);
    editor.focus();
    navigated();
  }, [editor, position, file]);

  // Ctrl+S / Cmd+S runs the `onSave` of the latest render.
  const save = useEffectEvent(() => onSave?.());
  const canSave = !!onSave;
  useEffect(() => {
    if (!editor || !canSave) return;
    const action = editor.addAction({
      id: "tmuxde.save",
      label: "Save",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => save(),
    });
    return () => action.dispose();
  }, [editor, canSave]);

  const handleChange: OnChange = useCallback(
    (value) => {
      onChange?.(value ?? "");
    },
    [onChange],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
        {file && editor && <AgentComments {...file} editor={editor} />}
        {file && !file.truncated && editor && (
          <EditorGitChanges
            key={JSON.stringify([file.machine, file.path])}
            {...file}
            content={content}
            editor={editor}
          />
        )}
        {!editor && <FileLoading />}
        <div className="absolute inset-0" style={{ visibility: editor ? "visible" : "hidden" }}>
          {/* Monaco caches line widths at creation. Keep its mount measurable
              while the wrapper hides it during loading. */}
          <Editor
            className="absolute inset-0 block!"
            height="100%"
            path={modelPath}
            keepCurrentModel={!!modelPath}
            saveViewState
            language={language}
            defaultValue={content}
            theme={theme}
            beforeMount={() => applyMonacoTheme()}
            loading={null}
            onChange={handleChange}
            onMount={handleMount}
            options={{
              // Retained models must not restore pending occurrence requests.
              occurrencesHighlight: modelPath ? "off" : "singleFile",
              readOnly,
              ...editorOptions,
              ...(file && { glyphMargin: true }),
              wordWrap,
              ...fontOptions,
              fontFamily: codeFont,
              fontWeight: String(codeWeight),
              scrollBeyondLastLine: false,
              automaticLayout: true,
              padding: { top: 8 },
            }}
          />
        </div>
      </div>
    </div>
  );
}

useFileDrafts.subscribe((state, previous) => {
  const retained = new Set(Object.values(state.drafts).map((draft) => draft.modelKey));
  for (const draft of Object.values(previous.drafts)) {
    if (!retained.has(draft.modelKey))
      monaco.editor
        .getModel(monaco.Uri.parse(`tmuxde-file://draft/${encodeURIComponent(draft.modelKey)}`))
        ?.dispose();
  }
});
