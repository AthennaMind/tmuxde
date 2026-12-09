import { useEffect, useId, useMemo, useState } from "react";
import { Braces, Copy, Download, Ellipsis, Trash2 } from "lucide-react";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import {
  Badge,
  Button,
  Callout,
  ConfirmDialog,
  IconButton,
  IssueList,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Select,
  TextInput,
  toast,
} from "@/shared/ui/kit";
import { THEME_EDITOR_SECTION } from "@/features/settings/settingsReveal";
import { SettingsRow, SettingsSection } from "@/features/settings/SettingsRows";
import { SettingsSubView } from "@/features/settings/SettingsSubView";
import { dropThemeEditorDraft, openThemeEditor } from "@/features/settings/settingsViewStore";
import {
  flushThemesSave,
  updateThemesDocument,
  useUserDocumentsStore,
  type SaveOutcome,
} from "@/features/settings/userDocumentsStore";
import { copyText } from "@/shared/clipboard";
import { downloadText } from "@/shared/downloadText";
import { useThemeMode } from "@/theme/useTheme";
import { compileScheme, createThemeLibrary } from "./compileTheme";
import { compiledTheme, savedThemeLibrary, updatedLabel } from "./themeChoices";
import {
  changedElsewhere,
  cleanTheme,
  clearStoredDraft,
  draftPreview,
  duplicateTheme,
  followSavedTheme,
  getStoredDraft,
  isDraftDirty,
  isOwnDraft,
  openDraft,
  renameDraft,
  revertDraft,
  sameDraftTarget,
  savedVersion,
  writeStoredDraft,
  type StoredDraft,
  type ThemeDraft,
} from "./themeDraft";
import {
  baseThemeOptions,
  childThemes,
  draftIssues,
  hasErrors,
  issueAt,
  parentThemeId,
  removeTheme,
  selectionAfterDelete,
  themeFileName,
  themeJson,
  themesFailureToast,
  tokenFieldId,
  upsertTheme,
  withExtends,
} from "./themeEditing";
import { ContrastSection, QuickSection, TokensSection } from "./ThemeEditorColors";
import type { EditorSectionProps } from "./ThemeEditorFields";
import { FontsSection, LayoutSection, ShadowsSection } from "./ThemeEditorLayout";
import { JsonSection, MonacoSection } from "./ThemeEditorAdvanced";
import { TerminalSection } from "./ThemeEditorTerminal";
import { ThemePreviewCard } from "./ThemePreviewCard";
import {
  createPreviewOwner,
  setThemeSelection,
  useThemingStore,
  type ThemeSelection,
} from "./themingStore";
import { tokenByKey, type TokenGroupId } from "./tokenRegistry";

export interface ThemeEditorProps {
  /** A theme id, or null for the theme the scheme on screen shows. See `openDraft`. */
  themeId: string | null;
  /**
   * A new theme to open as an unsaved draft instead, such as one from
   * imported terminal colors. A stored draft is offered beside it.
   */
  draft?: ThemeDraft;
  /** False while the page is hidden. The preview stops and the sections unmount. */
  visible: boolean;
  onClose: () => void;
}

/**
 * The draft to open, and a stored draft to offer. A draft this page left
 * for the same theme comes back without asking. Any other stored draft is
 * offered. A draft handed in opens as it is, and any stored draft is
 * offered beside it, so neither is lost.
 */
function startEditor(
  themes: readonly ThemeEntry[],
  themeId: string | null,
  scheme: ThemeScheme,
  selection: ThemeSelection,
  initial: ThemeDraft | undefined,
): { draft: ThemeDraft; offer: StoredDraft | null } {
  if (initial) return { draft: initial, offer: getStoredDraft() };
  const selected = scheme === "dark" ? selection.darkTheme : selection.lightTheme;
  const opened = openDraft(savedThemeLibrary(themes), themes, themeId, scheme, selected);
  const stored = getStoredDraft();
  if (!stored) return { draft: opened, offer: null };
  if (isOwnDraft(stored) && sameDraftTarget(stored.draft, opened)) {
    return { draft: stored.draft, offer: null };
  }
  return { draft: opened, offer: stored };
}

/**
 * Add or replace a theme in `themes.json`. `expected` is the stored version
 * the draft builds on, see `upsertTheme`. `repair` writes a file with parts
 * the hub refuses without them, only after the user confirmed that.
 */
function saveTheme(
  entry: ThemeEntry,
  savedId: string | null,
  { expected, repair }: { expected?: ThemeEntry; repair: boolean },
): Promise<SaveOutcome> {
  const saved = updateThemesDocument(
    (document) => upsertTheme(document, entry, savedId, expected),
    { repair },
  );
  void flushThemesSave();
  return saved;
}

/**
 * Tell why a save did not land. It replaces the toast the sync shows for
 * the same failure, so the user sees one message.
 */
function showFailure(outcome: SaveOutcome): void {
  const { lastError } = useUserDocumentsStore.getState().documents.themes;
  const { title, id } = themesFailureToast(outcome, lastError);
  toast.error(title, { id });
}

function succeeded(outcome: SaveOutcome): boolean {
  return outcome === "saved" || outcome === "unchanged";
}

/** Use a theme for its scheme on this device. */
function selectTheme(entry: ThemeEntry): void {
  setThemeSelection(entry.scheme === "dark" ? { darkTheme: entry.id } : { lightTheme: entry.id });
}

type Busy = "save" | "duplicate" | "delete";
type Confirm = "back" | "discard" | "delete" | "overwrite";
/** A save or duplicate that waits for the user to accept a repair of the file. */
type RepairFor = { action: "save"; overwrite: boolean } | { action: "duplicate" };

/**
 * The theme editor, a sub view of the Theming tab.
 *
 * Every edit shows at once as a preview of the draft. Save writes the theme
 * to `themes.json` and uses it for its scheme on this device. Discard goes
 * back to the saved theme. Back, closing Settings and hiding the page show
 * the saved themes again. The draft waits in localStorage until it is saved
 * or discarded, so a reload can bring it back.
 *
 * A save made elsewhere reaches the open draft. Without changes of its own
 * the draft takes the new version. With changes, a notice says so and Save
 * asks before it replaces that version. A themes file with parts the hub
 * refuses is written without them only after the user saw the list.
 */
export function ThemeEditor({ themeId, draft: initial, visible, onClose }: ThemeEditorProps) {
  const { resolvedTheme } = useThemeMode();
  const themes = useThemingStore((s) => s.themes);
  const selection = useThemingStore((s) => s.selection);
  const documentIssues = useThemingStore((s) => s.documentIssues);
  const [start] = useState(() => startEditor(themes, themeId, resolvedTheme, selection, initial));
  const [draft, setDraft] = useState(start.draft);
  const [offer, setOffer] = useState(start.offer);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [repairFor, setRepairFor] = useState<RepairFor | null>(null);
  // Set while a save ends in closing or reopening the editor: a delete, a
  // new theme, a duplicate. The store changes before the editor does, and
  // the old draft must not be kept for later then.
  const [closing, setClosing] = useState(false);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<TokenGroupId>>(() => new Set());
  // Each editor clears only the preview it set itself.
  const [showPreview] = useState(createPreviewOwner);
  const fieldPrefix = useId();

  // The saved theme changed in another browser or tab, or by a save here.
  // Taken during render, so no effect ever sees the old version as changes.
  const followed = useMemo(() => followSavedTheme(draft, themes), [draft, themes]);
  if (followed !== draft) setDraft(followed);

  const savedLibrary = savedThemeLibrary(themes);
  const shown = useMemo(() => draftPreview(draft.theme), [draft.theme]);
  const library = useMemo(() => createThemeLibrary(themes, shown), [themes, shown]);
  const compiled = useMemo(() => compileScheme(library, shown.id, shown.scheme), [library, shown]);
  const parent = compiledTheme(savedLibrary, parentThemeId(shown), shown.scheme);
  const issues = useMemo(
    () => draftIssues(draft.theme, compiled, { savedId: draft.savedId, themes, library }),
    [draft.theme, draft.savedId, compiled, themes, library],
  );
  const dirty = useMemo(() => isDraftDirty(draft, themes), [draft, themes]);
  const conflicted = useMemo(() => changedElsewhere(draft, themes), [draft, themes]);
  const damaged = documentIssues.length > 0;
  const errors = hasErrors(issues);
  const selectedId = shown.scheme === "dark" ? selection.darkTheme : selection.lightTheme;
  const inUse = draft.savedId !== null && selectedId === draft.savedId;
  // The saved theme in use, unchanged, looks the same without a preview.
  const previewing = inUse && !dirty ? null : shown;
  const canSave = !errors && busy === null && (dirty || !inUse);

  useEffect(() => {
    showPreview(visible ? previewing : null);
  }, [showPreview, visible, previewing]);

  // A draft handed in is taken once the stored draft can hold it. While an
  // older draft is offered, the target keeps it, so the next mount opens it
  // again. The phone mounts the editor only while Settings shows.
  useEffect(() => {
    if (initial && offer === null) dropThemeEditorDraft();
  }, [initial, offer]);
  useEffect(() => () => showPreview(null), [showPreview]);

  // Keep the draft for a reload while it holds changes. An offered draft
  // from earlier stays until the user restores it, drops it or edits this one.
  useEffect(() => {
    if (offer !== null || closing) return;
    if (dirty) writeStoredDraft(draft);
    else clearStoredDraft();
  }, [offer, closing, dirty, draft]);

  const edit = (change: (theme: ThemeEntry) => ThemeEntry) => {
    setDraft((current) => ({ ...current, theme: change(current.theme) }));
    setOffer(null);
  };

  const leave = () => {
    if (offer === null) clearStoredDraft();
    onClose();
  };

  const save = async ({ overwrite = false, repair = false } = {}) => {
    if (!canSave) return;
    if (conflicted && !overwrite) {
      setConfirm("overwrite");
      return;
    }
    if (damaged && !repair) {
      setRepairFor({ action: "save", overwrite });
      return;
    }
    const entry = cleanTheme(draft.theme);
    const fresh = draft.savedId === null;
    // The version the user agreed to replace, else the one the draft opened from.
    const expected = fresh ? undefined : overwrite ? savedVersion(draft, themes) : draft.origin;
    setOffer(null);
    setBusy("save");
    setClosing(fresh);
    const outcome = await saveTheme(entry, draft.savedId, { expected, repair });
    setBusy(null);
    if (!succeeded(outcome)) {
      setClosing(false);
      showFailure(outcome);
      return;
    }
    selectTheme(entry);
    toast.success(`Saved ${entry.name}`);
    if (fresh) {
      // A new theme: the editor opens it by its own id from here, so
      // Settings finds it again after a trip to another view.
      clearStoredDraft();
      openThemeEditor(entry.id);
      return;
    }
    setDraft((current) => ({ ...current, origin: entry }));
  };

  const duplicate = async (repair = false) => {
    if (errors || busy !== null) return;
    if (damaged && !repair) {
      setRepairFor({ action: "duplicate" });
      return;
    }
    const copy = duplicateTheme(draft.theme, savedLibrary, themes, [draft.theme.id]);
    setOffer(null);
    setBusy("duplicate");
    setClosing(true);
    const outcome = await saveTheme(copy, null, { repair });
    setBusy(null);
    if (!succeeded(outcome)) {
      setClosing(false);
      showFailure(outcome);
      return;
    }
    selectTheme(copy);
    toast.success(`Saved ${copy.name}. You are editing the copy now.`);
    clearStoredDraft();
    openThemeEditor(copy.id);
  };

  const remove = async () => {
    const id = draft.savedId;
    if (id === null || busy !== null) return;
    const deleted = themes.find((theme) => theme.id === id) ?? cleanTheme(draft.theme);
    setBusy("delete");
    setClosing(true);
    // The delete dialog lists the parts of a damaged file it drops.
    const pending = updateThemesDocument((document) => removeTheme(document, id), {
      repair: damaged,
    });
    void flushThemesSave();
    const outcome = await pending;
    setBusy(null);
    setConfirm(null);
    if (!succeeded(outcome)) {
      setClosing(false);
      showFailure(outcome);
      return;
    }
    const change = selectionAfterDelete(
      useThemingStore.getState().selection,
      deleted,
      savedThemeLibrary(useThemingStore.getState().themes),
    );
    if (change) setThemeSelection(change);
    toast.success(`Deleted ${deleted.name}`);
    leave();
  };

  const exportTheme = () => {
    const entry = cleanTheme(draft.theme);
    downloadText(themeFileName(entry), themeJson(entry));
  };

  const copyJson = async () => {
    if (await copyText(themeJson(draft.theme))) toast.success("Theme JSON copied");
    else toast.error("Couldn't copy to the clipboard.");
  };

  const jumpToToken = (key: string) => {
    const group = tokenByKey(key)?.group;
    if (!group) return;
    setOpenGroups((current) => (current.has(group) ? current : new Set([...current, group])));
    // Two frames: the group renders its fields, then the page lays out.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const field = document.getElementById(tokenFieldId(fieldPrefix, key));
        if (!field) return;
        field.scrollIntoView({ block: "center" });
        field.focus({ preventScroll: true });
      }),
    );
  };

  const section: EditorSectionProps = {
    theme: draft.theme,
    edit,
    shown,
    compiled,
    parent,
    themes,
    issues,
  };
  const childCount = childThemes(themes, draft.savedId ?? "").length;

  return (
    <SettingsSubView
      title={shown.name}
      description={
        draft.savedId === null
          ? "Not saved yet. Changes show at once. Save adds the theme and uses it on this device."
          : "Changes show at once. Save keeps them and uses the theme on this device."
      }
      backLabel="Theming"
      onBack={() => (dirty ? setConfirm("back") : leave())}
      section={THEME_EDITOR_SECTION}
      actions={
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={!dirty || busy !== null}
            onClick={() => setConfirm("discard")}
          >
            Discard
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSave && busy !== "save"}
            loading={busy === "save"}
            onClick={() => void save()}
          >
            Save
          </Button>
          <Menu>
            <MenuTrigger
              render={<IconButton size="sm" icon={Ellipsis} label="More theme actions" />}
            />
            <MenuContent align="end">
              <MenuItem
                icon={Copy}
                disabled={errors || busy !== null}
                onSelect={() => void duplicate()}
              >
                Duplicate
              </MenuItem>
              <MenuItem icon={Download} onSelect={exportTheme}>
                Export
              </MenuItem>
              <MenuItem icon={Braces} onSelect={() => void copyJson()}>
                Copy JSON
              </MenuItem>
              {draft.savedId !== null && <MenuSeparator />}
              {draft.savedId !== null && (
                <MenuItem
                  icon={Trash2}
                  tone="danger"
                  disabled={busy !== null}
                  onSelect={() => setConfirm("delete")}
                >
                  Delete
                </MenuItem>
              )}
            </MenuContent>
          </Menu>
        </>
      }
    >
      {conflicted && (
        <Callout tone="warning">
          This theme changed in another browser after you opened it. Save asks before it replaces
          that version with yours. Discard shows the new version.
        </Callout>
      )}
      {offer && (
        <DraftOffer
          offer={offer}
          onRestore={() => {
            setDraft(offer.draft);
            setOffer(null);
          }}
          onDrop={() => {
            clearStoredDraft();
            setOffer(null);
          }}
        />
      )}
      {visible && (
        <>
          <IdentitySection
            draft={draft}
            shown={shown}
            themes={themes}
            compiled={compiled}
            issues={issues}
            screen={resolvedTheme}
            onRename={(name) => {
              setDraft((current) => renameDraft(current, name, themes));
              setOffer(null);
            }}
            onBase={(id) => edit((current) => withExtends(current, id))}
          />
          {issues.length > 0 && (
            <SettingsSection
              title="Problems"
              description={
                errors
                  ? "Fix the errors to save. Warnings do not stop Save."
                  : "Warnings do not stop Save."
              }
            >
              <div className="px-4 py-3">
                <IssueList issues={issues} size="md" />
              </div>
            </SettingsSection>
          )}
          <QuickSection {...section} />
          <ContrastSection compiled={compiled} onJump={jumpToToken} />
          <TokensSection
            {...section}
            open={openGroups}
            onOpenChange={(group, open) =>
              setOpenGroups((current) => {
                const next = new Set(current);
                if (open) next.add(group);
                else next.delete(group);
                return next;
              })
            }
            fieldPrefix={fieldPrefix}
          />
          <TerminalSection {...section} />
          <FontsSection {...section} />
          <LayoutSection {...section} />
          <ShadowsSection {...section} />
          <MonacoSection {...section} />
          <JsonSection
            theme={draft.theme}
            themes={themes}
            savedId={draft.savedId}
            onApply={(theme) => edit(() => theme)}
          />
        </>
      )}
      <ConfirmDialog
        open={confirm === "back"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Leave without saving?"
        description={`Your changes to ${shown.name} are dropped.`}
        confirmLabel="Drop changes"
        tone="danger"
        onConfirm={leave}
      />
      <ConfirmDialog
        open={confirm === "discard"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Discard changes?"
        description={
          draft.savedId === null
            ? `${shown.name} goes back to how it opened.`
            : `${shown.name} goes back to how it was saved.`
        }
        confirmLabel="Discard changes"
        tone="danger"
        onConfirm={() => {
          setDraft((current) => revertDraft(current, themes));
          setOffer(null);
        }}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(open) => !open && busy !== "delete" && setConfirm(null)}
        title={`Delete ${shown.name}?`}
        description={
          childCount > 0
            ? `It goes from your themes on every device. ${childCount === 1 ? "One theme extends it and loses" : `${childCount} themes extend it and lose`} what it sets.`
            : "It goes from your themes on every device. Devices that use it switch to another theme."
        }
        confirmLabel={busy === "delete" ? "Deleting…" : "Delete theme"}
        tone="danger"
        busy={busy === "delete"}
        closeOnConfirm={false}
        onConfirm={() => void remove()}
      >
        {damaged && <RepairList issues={documentIssues} action="Deleting" />}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "overwrite"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Replace the newer version?"
        description={`${shown.name} changed in another browser after you opened it. Saving puts your version in its place.`}
        confirmLabel="Save mine"
        tone="danger"
        onConfirm={() => void save({ overwrite: true })}
      />
      <ConfirmDialog
        open={repairFor !== null}
        onOpenChange={(open) => !open && setRepairFor(null)}
        title="Save without the broken parts?"
        confirmLabel="Save without them"
        tone="danger"
        onConfirm={() => {
          const pending = repairFor;
          setRepairFor(null);
          if (pending?.action === "duplicate") void duplicate(true);
          else if (pending) void save({ overwrite: pending.overwrite, repair: true });
        }}
      >
        <RepairList issues={documentIssues} action="Saving" />
      </ConfirmDialog>
    </SettingsSubView>
  );
}

/** Parts of the stored themes file the hub refuses, which a save or delete drops. */
export function RepairList({
  issues,
  action,
}: {
  issues: readonly DocumentIssue[];
  /** What drops them. */
  action: "Saving" | "Deleting";
}) {
  return (
    <div className="space-y-2">
      <p className="text-ui-md leading-5 text-text-muted text-pretty">
        The themes file on the server has parts the hub refuses. They are ignored now. {action}{" "}
        writes the file without them.
      </p>
      <IssueList
        issues={issues}
        aria-label={action === "Deleting" ? "Parts the delete drops" : "Parts the save drops"}
      />
    </div>
  );
}

/** A draft from earlier, offered for restore. */
function DraftOffer({
  offer,
  onRestore,
  onDrop,
}: {
  offer: StoredDraft;
  onRestore: () => void;
  onDrop: () => void;
}) {
  const name = offer.draft.theme.name.trim() || "a theme";
  return (
    <Callout tone="info">
      <div className="space-y-2">
        <p>
          Unsaved changes to {name} are waiting. {updatedLabel(offer.updatedAt)}. Restore them, or
          they are dropped once you change or save this theme.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onRestore}>
            Restore changes
          </Button>
          <Button size="sm" variant="ghost" onClick={onDrop}>
            Drop them
          </Button>
        </div>
      </div>
    </Callout>
  );
}

/** Name, scheme and parent of the theme, over a mock of the IDE in the draft. */
function IdentitySection({
  draft,
  shown,
  themes,
  compiled,
  issues,
  screen,
  onRename,
  onBase,
}: {
  draft: ThemeDraft;
  shown: ThemeEntry;
  themes: readonly ThemeEntry[];
  compiled: EditorSectionProps["compiled"];
  issues: EditorSectionProps["issues"];
  /** The scheme on screen. */
  screen: ThemeScheme;
  onRename: (name: string) => void;
  onBase: (id: string) => void;
}) {
  const [left, setLeft] = useState(false);
  const nameIssue = left ? issueAt(issues, "name") : undefined;
  const errorId = useId();
  const options = baseThemeOptions(savedThemeLibrary(themes), shown);
  const scheme = shown.scheme === "dark" ? "Dark" : "Light";

  return (
    <SettingsSection title="Theme">
      <div className="space-y-3 px-4 py-3">
        <div className="max-w-sm">
          <ThemePreviewCard compiled={compiled} />
        </div>
        {shown.scheme !== screen && (
          <Callout tone="info">
            This is a {shown.scheme} theme. The app shows it while it is {shown.scheme}. Change Mode
            on the Theming tab to see it.
          </Callout>
        )}
      </div>
      <SettingsRow
        label="Name"
        hint={
          draft.savedId === null
            ? `Id ${shown.id}. It follows the name until you save.`
            : `Id ${shown.id}. Devices find the theme by it.`
        }
      >
        {(ids) => (
          <div className="w-64 max-w-full space-y-1">
            <TextInput
              id={ids.controlId}
              aria-describedby={
                [ids.hintId, nameIssue ? errorId : undefined].filter(Boolean).join(" ") || undefined
              }
              aria-invalid={nameIssue ? true : undefined}
              size="sm"
              autoComplete="off"
              maxLength={64}
              value={draft.theme.name}
              onChange={(event) => onRename(event.target.value)}
              onBlur={() => setLeft(true)}
            />
            {nameIssue && (
              <p id={errorId} role="alert" className="text-ui-sm text-signal-failed">
                {nameIssue}
              </p>
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow label="Scheme" hint="Set when the theme was made." textLabel>
        {() => <Badge>{scheme}</Badge>}
      </SettingsRow>
      <SettingsRow
        label="Based on"
        hint="Everything this theme leaves unset comes from it."
        textLabel
      >
        {(ids) => (
          <Select
            id={ids.controlId}
            aria-labelledby={`${ids.labelId} ${ids.controlId}`}
            aria-describedby={ids.hintId}
            size="sm"
            className="w-56 max-w-full"
            value={parentThemeId(shown)}
            onValueChange={onBase}
            options={options}
          />
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
