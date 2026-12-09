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
} from "@/shared/ui/kit";
import { panelHint } from "./BuilderPanelFields";
import { fontGroups, leadFamily } from "./fontPicking";

/** Text every row draws in its own face: letters, look alikes and ligature pairs. */
const SAMPLE = "Aa Gg 0O 1lI {} => != ->";

export interface FontPickerProps {
  surface: FontSurface;
  /** Visible name, such as Code font. */
  label: string;
  /** The theme's own font list, empty when unset. */
  value: string;
  /** The font list in effect now, from the compile. */
  shown: string | undefined;
  /** One family picked from the list or by name. */
  onPick: (family: string) => void;
  /** A whole font list typed, normalized. Empty unsets. */
  onText: (text: string) => void;
  issue?: string;
}

/**
 * A font for one surface. The button opens a searchable list of the
 * bundled families, grouped mono and sans, each drawn in its own face. A
 * name that is not bundled can be used when this device has it. Under the
 * button, the whole font list can be typed, with the names this device
 * lacks listed.
 *
 * Faces load only when drawn, so opening the list loads the bundled faces
 * of this surface's kinds. Nothing loads from the network but our own files.
 */
export function FontPicker({
  surface,
  label,
  value,
  shown,
  onPick,
  onText,
  issue,
}: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const lead = leadFamily(value) ?? leadFamily(shown);
  const leadStack = lead ? fontStack(lead, surface) : null;
  const groups = open ? fontGroups(surface, query) : [];
  const name = query.trim();
  const byName = name !== "" && !fontByFamily(name) && fontStack(name, surface) !== null;

  const text = typed ?? value;
  const report = fontListReport(text, isFontAvailable);
  const error = typed !== null ? (report.error ?? undefined) : issue;
  const status = report.error
    ? null
    : report.missing.length > 0
      ? `Not on this device: ${report.missing.join(", ")}. The next font in the list shows.`
      : null;

  const pick = (family: string) => {
    onPick(family);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="space-y-2">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span id={`${listId}-label`} className="font-chrome text-ui-md font-medium text-text">
          {label}
        </span>
        <Button
          ref={setAnchor}
          size="sm"
          justify="start"
          fullWidth
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-labelledby={`${listId}-label ${listId}-value`}
          onClick={() => setOpen(!open)}
        >
          <span
            id={`${listId}-value`}
            className="min-w-0 flex-1 truncate text-start"
            // Our own font list from the catalog rule, never typed text.
            style={leadStack ? { fontFamily: leadStack } : undefined}
          >
            {lead ?? "Default"}
          </span>
          {value === "" && <span className="shrink-0 text-ui-sm text-text-muted">Inherited</span>}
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
              {byName && (
                <CommandGroup heading="On this device">
                  <CommandItem value={`name:${name}`} layout="block" onSelect={() => pick(name)}>
                    <span
                      className="block truncate"
                      style={{ fontFamily: fontStack(name, surface)! }}
                    >
                      Use {name}
                    </span>
                    <span className="block text-ui-sm text-text-muted">
                      {isFontAvailable(name)
                        ? "Installed here. Other devices need it too."
                        : "Not found on this device. The next font in the list shows."}
                    </span>
                  </CommandItem>
                </CommandGroup>
              )}
              {groups.map((group) => (
                <CommandGroup key={group.kind} heading={group.label}>
                  {group.fonts.map((font) => {
                    const stack = fontStack(font.family, surface)!;
                    return (
                      <CommandItem
                        key={font.id}
                        value={font.id}
                        layout="block"
                        aria-label={font.family}
                        onSelect={() => pick(font.family)}
                      >
                        <span className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate" style={{ fontFamily: stack }}>
                            {font.family}
                          </span>
                          {font.ligatures && <Badge size="sm">Ligatures</Badge>}
                          {font.family === lead && <Badge size="sm">Chosen</Badge>}
                        </span>
                        <span
                          aria-hidden
                          className="block truncate text-ui-sm text-text-muted"
                          style={{ fontFamily: stack }}
                        >
                          {SAMPLE}
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ))}
              {!byName && groups.length === 0 && (
                <p className={`${panelHint} px-2 py-3`}>
                  No bundled font matches. Type a plain name to use an installed font.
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
          if (next.trim() === "") onText("");
          else {
            const parsed = parseFontFamily(next);
            if (parsed.ok) onText(parsed.value.css);
          }
        }}
        onBlur={() => setTyped(null)}
      />
    </div>
  );
}
