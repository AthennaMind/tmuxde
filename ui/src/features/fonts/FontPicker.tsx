import { useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { fontByFamily, fontStack, type FontSurface } from "@/shared/fontCatalog";
import { fontListReport, isFontAvailable } from "@/features/theming/fontAvailability";
import { parseFontFamily } from "@/features/theming/fontFamily";
import {
  Badge,
  Button,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
  Popover,
  PopoverContent,
  TextInput,
  cx,
} from "@/shared/ui/kit";
import {
  DEVICE_GROUP_LABEL,
  choiceKey,
  fontGroups,
  fontListStatus,
  isUploadIn,
  leadFamily,
  type FontChoice,
} from "./fontChoices";
import { useFontSamples, type FontSamples } from "./useFontSamples";
import { uploadedFamilies, useUploadedFontsStore } from "./uploadedFonts";

/** Text every row draws in its own face: letters, look alikes and ligature pairs. */
const SAMPLE = "Aa Gg 0O 1lI {} => != ->";

const HINT = "text-ui-sm leading-5 text-text-muted text-pretty";

export interface FontPickerProps {
  /** Visible name, such as Code font. Also names the list of fonts. */
  label: string;
  /**
   * Id of an element that names the picker already, such as a settings row
   * label. The picker then draws no name of its own.
   */
  labelledBy?: string;
  /** Id of a hint for the font button. */
  describedBy?: string;
  /** The font list set here, in any case. Empty when unset. */
  value: string;
  /** The font list in effect now, such as the theme's. Shown while `value` is empty. */
  shown?: string;
  /** Where the font is used. It orders the groups and makes the list a pick writes. Code by default. */
  surface?: FontSurface;
  /**
   * A new font list in our quoted form, or empty to unset. `picked` is the
   * family chosen from the list, null when the list was typed.
   */
  onChange: (list: string, picked: string | null) => void;
  /** When a typed list applies: on each change, or on blur and Enter. Change by default. */
  commit?: "change" | "blur";
  /** Word beside the button while `value` is empty. Inherited by default. */
  unsetLabel?: string;
  /** An error from the caller, such as a compile issue. */
  issue?: string;
  /** Layout only: width or placement. */
  className?: string;
}

/** Heading of the typed name's row when listed fonts match too. */
const TYPED_GROUP_LABEL = "By name";

/** Typed text as our font list: empty, the quoted list, or null when it does not read. */
function normalizedList(text: string): string | null {
  if (text.trim() === "") return "";
  const parsed = parseFontFamily(text);
  return parsed.ok ? parsed.value.css : null;
}

/**
 * A font for one surface or setting. The button opens a searchable list of
 * fonts uploaded on this device, then the bundled families, grouped mono
 * and sans. A name that is not listed can be used when this device has it.
 * Under the button, the whole font list can be typed, with the names this
 * device lacks listed.
 *
 * A row draws in its own face only once it has been in view, so opening
 * the list loads a screen of faces, not every bundled file. Nothing loads
 * from the network but our own files and the uploads in this browser.
 */
export function FontPicker({
  label,
  labelledBy,
  describedBy,
  value,
  shown,
  surface = "code",
  onChange,
  commit = "change",
  unsetLabel = "Inherited",
  issue,
  className,
}: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const labelId = labelledBy ?? `${baseId}-label`;
  const valueId = `${baseId}-value`;
  const uploadedFonts = useUploadedFontsStore((s) => s.fonts);
  const uploads = uploadedFamilies(uploadedFonts);

  const lead = leadFamily(value) ?? leadFamily(shown);
  const leadStack = lead ? fontStack(lead, surface) : null;
  const groups = open ? fontGroups(surface, query, uploads) : [];
  const device = groups.find((group) => group.kind === "device");
  const bundled = groups.filter((group) => group.kind !== "device");
  const samples = useFontSamples(
    groups.flatMap((group) => group.fonts.map((font) => font.key)),
    lead ? choiceKey(lead, uploads) : null,
  );
  const name = query.trim();
  const byName =
    name !== "" &&
    !fontByFamily(name) &&
    !isUploadIn(name, uploads) &&
    fontStack(name, surface) !== null;

  const text = typed ?? value;
  const report = fontListReport(text, isFontAvailable);
  const error = typed !== null ? (report.error ?? undefined) : issue;
  const status = report.error ? null : fontListStatus(report.missing, lead, uploads);

  const pick = (family: string) => {
    const list = fontStack(family, surface);
    if (list) onChange(list, family);
    setOpen(false);
    setQuery("");
  };

  // A name the list does not hold, for a font installed on this device. It
  // comes first only when nothing listed matches.
  const typedRow = byName ? (
    <CommandItem value={`name:${name}`} layout="block" onSelect={() => pick(name)}>
      <span className="block truncate" style={{ fontFamily: fontStack(name, surface)! }}>
        Use {name}
      </span>
      <span className="block text-ui-sm text-text-muted">
        {isFontAvailable(name)
          ? "Installed here. Other devices need it too."
          : "Not found on this device. The next font in the list shows."}
      </span>
    </CommandItem>
  ) : null;

  const commitTyped = () => {
    if (typed === null) return;
    const next = normalizedList(typed);
    // Text that does not read stays, with its error.
    if (next === null) return;
    if (next !== value) onChange(next, null);
    setTyped(null);
  };

  return (
    <div className={cx("space-y-2", className)}>
      <div className="flex min-w-0 flex-col gap-1.5">
        {!labelledBy && (
          <span id={labelId} className="font-chrome text-ui-md font-medium text-text">
            {label}
          </span>
        )}
        <Button
          ref={setAnchor}
          size="sm"
          justify="start"
          fullWidth
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-labelledby={`${labelId} ${valueId}`}
          aria-describedby={describedBy}
          onClick={() => setOpen(!open)}
        >
          <span
            id={valueId}
            className="min-w-0 flex-1 truncate text-start"
            // Our own font list from the catalog rule, never typed text.
            style={leadStack ? { fontFamily: leadStack } : undefined}
          >
            {lead ?? "Default"}
          </span>
          {value === "" && (
            <span className="shrink-0 text-ui-sm text-text-muted">{unsetLabel}</span>
          )}
          <ChevronDown aria-hidden className="size-4 shrink-0 text-text-muted" />
        </Button>
      </div>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverContent
          anchor={anchor}
          align="start"
          aria-label={`${label}, fonts`}
          initialFocus={inputRef}
          className="flex max-h-[min(28rem,var(--available-height))] w-[min(22rem,var(--available-width))] flex-col"
        >
          <CommandRoot loop className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-bar shrink-0 items-center border-b border-line px-3">
              <CommandInput
                ref={inputRef}
                aria-label="Search fonts, or type an installed font"
                placeholder="Search, or type an installed font"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={query}
                onValueChange={setQuery}
              />
            </div>
            <CommandList aria-label="Fonts">
              {byName && groups.length === 0 && (
                <CommandGroup heading={DEVICE_GROUP_LABEL}>{typedRow}</CommandGroup>
              )}
              {device && (
                <CommandGroup heading={DEVICE_GROUP_LABEL}>
                  {device.fonts.map((choice) => (
                    <FontRow
                      key={choice.key}
                      choice={choice}
                      surface={surface}
                      lead={lead}
                      sampled={samples.sampled(choice.key)}
                      watch={samples.watch}
                      onPick={pick}
                    />
                  ))}
                </CommandGroup>
              )}
              {bundled.map((group) => (
                <CommandGroup key={group.kind} heading={group.label}>
                  {group.fonts.map((choice) => (
                    <FontRow
                      key={choice.key}
                      choice={choice}
                      surface={surface}
                      lead={lead}
                      sampled={samples.sampled(choice.key)}
                      watch={samples.watch}
                      onPick={pick}
                    />
                  ))}
                </CommandGroup>
              ))}
              {/* After the matches, so Enter picks the first listed font, not the typed text. */}
              {byName && groups.length > 0 && (
                <CommandGroup heading={TYPED_GROUP_LABEL}>{typedRow}</CommandGroup>
              )}
              {!byName && groups.length === 0 && (
                <p className={`${HINT} px-2 py-3`}>
                  No font matches. Type a plain name to use an installed font.
                </p>
              )}
            </CommandList>
          </CommandRoot>
        </PopoverContent>
      </Popover>
      <TextInput
        label="Font list"
        size="sm"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={256}
        placeholder={shown}
        hint={status ?? "Names in order, separated by commas. The first one this device has shows."}
        error={error}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setTyped(next);
          if (commit === "change") {
            const list = normalizedList(next);
            if (list !== null) onChange(list, null);
          }
        }}
        onBlur={() => {
          if (commit === "blur") commitTyped();
          else setTyped(null);
        }}
        onKeyDown={(event) => {
          if (commit !== "blur") return;
          if (event.key === "Enter") commitTyped();
          if (event.key === "Escape" && typed !== null) {
            event.preventDefault();
            setTyped(null);
          }
        }}
      />
    </div>
  );
}

/**
 * One family. Its name and sample draw in its own face once the row has
 * been in view. Until then they draw in the interface face, and no file
 * loads.
 */
function FontRow({
  choice,
  surface,
  lead,
  sampled,
  watch,
  onPick,
}: {
  choice: FontChoice;
  surface: FontSurface;
  lead: string | null;
  sampled: boolean;
  watch: FontSamples["watch"];
  onPick: (family: string) => void;
}) {
  const stack = fontStack(choice.family, surface);
  // Our own font list from the catalog rule or a checked upload name, never typed text.
  const face = stack && sampled ? { fontFamily: stack } : undefined;
  return (
    <CommandItem
      value={choice.key}
      layout="block"
      aria-label={choice.family}
      onSelect={() => onPick(choice.family)}
    >
      <span ref={watch} data-sample-key={choice.key} className="block">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate" style={face}>
            {choice.family}
          </span>
          {choice.ligatures && <Badge size="sm">Ligatures</Badge>}
          {choice.family.toLowerCase() === lead?.toLowerCase() && <Badge size="sm">Chosen</Badge>}
        </span>
        <span aria-hidden className="block truncate text-ui-sm text-text-muted" style={face}>
          {SAMPLE}
        </span>
      </span>
    </CommandItem>
  );
}
