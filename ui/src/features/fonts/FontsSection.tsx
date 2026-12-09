import { useEffect, useRef, useState, type DragEvent } from "react";
import { Pencil, Trash2, Upload } from "lucide-react";
import { fontStack } from "@/shared/fontCatalog";
import { formatFileSize } from "@/features/files/fileUtils";
import { SettingsSection, settingsHint } from "@/features/settings/SettingsRows";
import {
  Button,
  Callout,
  ConfirmDialog,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
  TextInput,
  cx,
} from "@/shared/ui/kit";
import {
  FONT_FORMAT_LABELS,
  UPLOADED_FONTS_MAX,
  UPLOADED_FONT_ACCEPT,
  checkUploadName,
  faceLabel,
  type UploadedFont,
} from "./fontFiles";
import { useFontSamples } from "./useFontSamples";
import {
  addUploadedFonts,
  currentOutcomes,
  removeUploadedFont,
  renameUploadedFont,
  startUploadedFonts,
  useUploadedFontsStore,
  type AddOutcome,
  type UploadedFontsStatus,
} from "./uploadedFonts";

/** Text each font draws in its own face. */
const SAMPLE = "The quick brown fox 0O 1lI {} => !=";

const LIMITS =
  "WOFF2, TTF or OTF files, up to 10 MB each. This device keeps up to " +
  `${UPLOADED_FONTS_MAX} fonts.`;

const UNAVAILABLE = "This browser does not let TmuxDE keep fonts. Private windows often block it.";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * Fonts uploaded on this device: add by picking or dropping files, see
 * each with a sample, rename and remove. The files stay in this browser.
 * Every font picker lists them under On this device.
 */
export function FontsSection() {
  const fonts = useUploadedFontsStore((s) => s.fonts);
  const failed = useUploadedFontsStore((s) => s.failed);
  const status = useUploadedFontsStore((s) => s.status);
  // The app starts fonts after first paint. This covers a section shown first.
  useEffect(() => {
    void startUploadedFonts();
  }, []);
  return <FontsList fonts={fonts} failed={failed} status={status} />;
}

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes("Files");
}

/**
 * The section for a given list. Split out so tests render it with fixed
 * values: a server render reads only initial store state.
 */
export function FontsList({
  fonts,
  failed,
  status,
}: {
  fonts: readonly UploadedFont[];
  failed: readonly string[];
  status: UploadedFontsStatus;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const removedRef = useRef(false);
  const [adding, setAdding] = useState(false);
  const [outcomes, setOutcomes] = useState<AddOutcome[]>([]);
  const [dragging, setDragging] = useState(false);
  const [renaming, setRenaming] = useState<UploadedFont | null>(null);
  // The target outlives the open state, so the closing dialog keeps its text.
  const [target, setTarget] = useState<UploadedFont | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const samples = useFontSamples(
    fonts.map((font) => font.id),
    null,
  );
  const unavailable = status === "unavailable";
  const full = fonts.length >= UPLOADED_FONTS_MAX;

  const add = async (files: File[]) => {
    if (files.length === 0 || adding) return;
    setAdding(true);
    setOutcomes([]);
    const results = await addUploadedFonts(files);
    setOutcomes(results);
    setAdding(false);
  };

  const remove = async () => {
    if (!target) return;
    setRemoving(true);
    setRemoveError(null);
    const removed = await removeUploadedFont(target.id);
    setRemoving(false);
    if (!removed) {
      setRemoveError("Unable to remove the font. Try again.");
      return;
    }
    removedRef.current = true;
    setConfirming(false);
  };

  const used = `${fonts.length} of ${UPLOADED_FONTS_MAX} used.`;

  return (
    <div
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        void add(Array.from(event.dataTransfer.files));
      }}
    >
      <SettingsSection
        title="Fonts on this device"
        description="Add font files to use them in themes and Text settings here. They stay in this browser and are not synced or sent to the server. Other devices show the next font in the list."
        action={
          <Button
            ref={addRef}
            size="sm"
            icon={Upload}
            loading={adding}
            disabled={unavailable || full}
            onClick={() => inputRef.current?.click()}
          >
            Add fonts
          </Button>
        }
      >
        <div className="space-y-2 px-4 py-3">
          <div
            className={cx(
              "rounded-control border border-dashed px-4 py-3",
              dragging ? "border-brand bg-brand-subtle" : "border-line-strong",
            )}
          >
            <p className={settingsHint}>
              {LIMITS} {used}
            </p>
            <p className={cx(settingsHint, "pointer-coarse:hidden")}>
              {full ? "Remove a font to add another." : "Drop font files here, or use Add fonts."}
            </p>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={UPLOADED_FONT_ACCEPT}
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              // Cleared, so the same file can be picked again.
              event.target.value = "";
              void add(files);
            }}
          />
          <AddResults outcomes={currentOutcomes(outcomes, fonts)} />
          {unavailable && <Callout tone="warning">{UNAVAILABLE}</Callout>}
        </div>
        {status === "loading" && (
          <div className="px-4 py-3">
            <Spinner label="Reading fonts on this device" />
          </div>
        )}
        {status !== "loading" && !unavailable && fonts.length === 0 && (
          <p className={cx(settingsHint, "px-4 py-3")}>
            No fonts yet. Fonts you add show here and in every font picker on this device.
          </p>
        )}
        {fonts.map((font) => (
          <FontRow
            key={font.id}
            font={font}
            broken={failed.includes(font.id)}
            sampled={samples.sampled(font.id)}
            watch={samples.watch}
            onRename={() => setRenaming(font)}
            onRemove={() => {
              setTarget(font);
              setRemoveError(null);
              removedRef.current = false;
              setConfirming(true);
            }}
          />
        ))}
      </SettingsSection>

      {renaming && <RenameDialog font={renaming} fonts={fonts} onClose={() => setRenaming(null)} />}

      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !removing) setConfirming(false);
        }}
        title={`Remove ${target?.family ?? "this font"}?`}
        description="The file is deleted from this browser. Themes and settings that name this font show the next font in their list."
        confirmLabel={removing ? "Removing…" : "Remove font"}
        tone="danger"
        busy={removing}
        closeOnConfirm={false}
        onConfirm={() => void remove()}
        // The row is gone after a removal, so focus goes to Add fonts.
        finalFocus={() => (removedRef.current ? addRef.current : true)}
      >
        {removeError && (
          <p role="alert" className="text-ui-sm text-signal-failed">
            {removeError}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** What the last add did, one line per file. Read out when it changes. */
function AddResults({ outcomes }: { outcomes: readonly AddOutcome[] }) {
  return (
    <ul role="status" className="space-y-1 empty:hidden">
      {outcomes.map((outcome, index) => (
        <li
          key={index}
          className={cx(
            "text-ui-sm leading-5 text-pretty break-words",
            outcome.ok ? "text-text-muted" : "text-signal-failed",
          )}
        >
          {outcome.ok
            ? `Added ${outcome.font.family} from ${outcome.fileName}.`
            : `${outcome.fileName}: ${outcome.reason}`}
        </li>
      ))}
    </ul>
  );
}

/** The weight a sample draws this face at: its own, or Regular inside a range. */
function sampleWeight(font: UploadedFont): number {
  const { min, max } = font.weight;
  return min <= 400 && 400 <= max ? 400 : min;
}

function FontRow({
  font,
  broken,
  sampled,
  watch,
  onRename,
  onRemove,
}: {
  font: UploadedFont;
  broken: boolean;
  sampled: boolean;
  watch: (element: HTMLElement | null) => (() => void) | undefined;
  onRename: () => void;
  onRemove: () => void;
}) {
  const stack = fontStack(font.family, "code");
  // A checked name in our quoted list, and this file's own weight and style.
  const face =
    sampled && stack
      ? { fontFamily: stack, fontWeight: sampleWeight(font), fontStyle: font.style }
      : undefined;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <p className="truncate font-chrome text-ui-md font-medium text-text">{font.family}</p>
        <p
          ref={watch}
          data-sample-key={font.id}
          aria-hidden
          className="truncate text-ui-lg text-text"
          style={face}
        >
          {SAMPLE}
        </p>
        <p className={settingsHint}>
          {faceLabel(font)}. {FONT_FORMAT_LABELS[font.format]}, {formatFileSize(font.size)}. Added{" "}
          {dateFormat.format(font.addedAt)}.
        </p>
        {broken && (
          <p className="text-ui-sm leading-5 text-signal-failed">
            This browser could not read the file. Remove it, then add it again.
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          icon={Pencil}
          aria-label={`Rename ${font.family}`}
          onClick={onRename}
        >
          Rename
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={Trash2}
          aria-label={`Remove ${font.family}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}

/** A new family name for one font, checked as it is typed. */
function RenameDialog({
  font,
  fonts,
  onClose,
}: {
  font: UploadedFont;
  fonts: readonly UploadedFont[];
  onClose: () => void;
}) {
  const [name, setName] = useState(font.family);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const check = checkUploadName(name, font, fonts);
  const error = saveError ?? (check.ok ? null : check.reason);

  const save = async () => {
    if (!check.ok || saving) return;
    if (check.value === font.family) {
      onClose();
      return;
    }
    setSaving(true);
    const result = await renameUploadedFont(font.id, name);
    setSaving(false);
    if (result.ok) onClose();
    else setSaveError(result.reason);
  };

  return (
    <Dialog open size="sm" busy={saving} onOpenChange={(open) => !open && !saving && onClose()}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogHeader>
          <DialogTitle>Rename font</DialogTitle>
          <DialogDescription>
            <span className="break-all">{font.fileName}</span>
          </DialogDescription>
        </DialogHeader>
        <TextInput
          label="Family name"
          hint="Themes and settings name the font by it. Letters, digits, spaces and . _ + & -."
          value={name}
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          error={error ?? undefined}
          onChange={(event) => {
            setName(event.target.value);
            setSaveError(null);
          }}
        />
        <DialogFooter>
          <Button type="button" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={saving} disabled={!check.ok}>
            Rename
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
