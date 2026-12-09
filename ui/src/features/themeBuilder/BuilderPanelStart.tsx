import { useId, useRef, useState } from "react";
import { FileUp, ImageUp, Sparkles, SwatchBook } from "lucide-react";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import { parseColor, toHex, type Oklch } from "@/shared/color";
import { DEFAULT_THEME_IDS } from "@/features/theming/builtinThemes";
import { TerminalImportDialog } from "@/features/theming/TerminalImportDialog";
import { terminalImportDraft } from "@/features/theming/terminalImport";
import { compiledTheme, savedThemeLibrary } from "@/features/theming/themeChoices";
import { ThemePreviewCard } from "@/features/theming/ThemePreviewCard";
import { Button, SegmentedControl, Select, Switch, toast } from "@/shared/ui/kit";
import { Swatch } from "@/shared/ui/kit/Swatch";
import { ColorText, panelHint, type PanelProps } from "./BuilderPanelFields";
import { readImagePixels } from "./imagePixels";
import { blankStart, copyStart, imageStart } from "./startPoints";
import { useThemeBuilderStore, type MakePairResult } from "./themeBuilderStore";

type Seeds = Record<"background" | "foreground" | "accent", string>;

const SEED_FIELDS = [
  { key: "background", label: "Background" },
  { key: "foreground", label: "Text" },
  { key: "accent", label: "Accent" },
] as const;

const SCHEME_NAMES: Record<ThemeScheme, string> = { dark: "dark", light: "light" };

/** The tmuxde seeds of each scheme, as a blank theme's first values. */
function defaultSeeds(themes: readonly ThemeEntry[]): Record<ThemeScheme, Seeds> {
  const library = savedThemeLibrary(themes);
  const seeds = (scheme: ThemeScheme): Seeds => {
    const compiled = compiledTheme(library, DEFAULT_THEME_IDS[scheme], scheme);
    return {
      background: compiled.hex["surface.base"] ?? "#000000",
      foreground: compiled.hex.text ?? "#ffffff",
      accent: compiled.hex["brand.fill"] ?? "#3a7bd5",
    };
  };
  return { dark: seeds("dark"), light: seeds("light") };
}

/** Tell how a start went, and what a twin still fails. */
function announce(name: string, made: MakePairResult | null, twin: boolean): void {
  if (!twin || !made) {
    toast.success(`Started ${name}. Undo goes back.`);
    if (twin) toast.warning("Couldn't make the twin. Make pair in the header tries again.");
    return;
  }
  const twinName =
    useThemeBuilderStore.getState().drafts[made.scheme]?.theme.name ?? `the ${made.scheme} twin`;
  if (made.unresolved > 0) {
    toast.warning(
      `Started ${name} and ${twinName}. ${made.unresolved === 1 ? "One contrast pair still fails" : `${made.unresolved} contrast pairs still fail`} in the twin.`,
    );
  } else {
    toast.success(`Started ${name} and ${twinName}.`);
  }
}

/**
 * Start points: a blank theme from three seeds, any built in or saved
 * theme, terminal colors from a file, or an image. Each one replaces the
 * open draft with a new theme, as one undo step, and can make the twin
 * for the other scheme at once. Images are read in this browser and never
 * stored or sent.
 */
export function BuilderPanelStart({ scheme, themes }: PanelProps) {
  const [startScheme, setStartScheme] = useState<ThemeScheme>(scheme);
  const [twin, setTwin] = useState(false);
  const [seeds, setSeeds] = useState(() => defaultSeeds(themes));
  const library = savedThemeLibrary(themes);
  const [sourceId, setSourceId] = useState(DEFAULT_THEME_IDS[scheme]);
  const source = library.get(sourceId) ?? library.themes[0]!;
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [imageColors, setImageColors] = useState<Oklch[]>([]);
  const twinId = useId();
  const schemeId = useId();
  const store = useThemeBuilderStore.getState;
  const current = seeds[startScheme];
  const parsed = {
    background: parseColor(current.background),
    foreground: parseColor(current.foreground),
    accent: parseColor(current.accent),
  };
  const seedsOk = !!(parsed.background && parsed.foreground && parsed.accent);

  const begin = (theme: ThemeEntry) => {
    const made = store().start(theme, { twin });
    announce(theme.name, made, twin);
  };

  const startBlank = () => {
    if (!parsed.background || !parsed.foreground || !parsed.accent) return;
    begin(
      blankStart(
        { background: parsed.background, foreground: parsed.foreground, accent: parsed.accent },
        startScheme,
      ),
    );
  };

  const readImage = async (file: File) => {
    setReading(true);
    const image = await readImagePixels(file);
    setReading(false);
    const result = image && imageStart(image.pixels, image.width, image.height, startScheme);
    if (!result) {
      toast.error("Couldn't read colors from that image. Try a PNG, JPEG or WebP file.");
      return;
    }
    setImageColors(result.colors);
    begin(result.theme);
  };

  return (
    <div className="space-y-5">
      <p className={panelHint}>
        Each start replaces the open draft with a new theme. Undo brings the draft back.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor={twinId} className="font-chrome text-ui-md text-text">
          Also make the light or dark twin
        </label>
        <Switch id={twinId} checked={twin} onCheckedChange={setTwin} />
      </div>

      <section aria-labelledby={`${schemeId}-blank`} className="space-y-3">
        <h4 id={`${schemeId}-blank`} className="font-chrome text-ui-md font-medium text-text">
          Blank, from three colors
        </h4>
        <SegmentedControl
          aria-label="Scheme of the new theme"
          value={startScheme}
          onChange={setStartScheme}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
          ]}
        />
        <div className="grid gap-2">
          {SEED_FIELDS.map((field) => (
            <ColorText
              key={`${startScheme}:${field.key}`}
              label={field.label}
              value={current[field.key]}
              pickerLabel={`${field.label} picker`}
              onChange={(text) => {
                // Only colors go into a seed here. A reference needs a palette first.
                const color = parseColor(text);
                if (!color && text !== "") return;
                setSeeds((all) => ({
                  ...all,
                  [startScheme]: {
                    ...all[startScheme],
                    [field.key]: color ? toHex(color) : "",
                  },
                }));
              }}
            />
          ))}
        </div>
        <p className={panelHint}>
          Makes a palette of surfaces, text, accent and eight hues, then points every token at it.
          Every contrast pair passes.
        </p>
        <Button
          size="sm"
          variant="primary"
          icon={Sparkles}
          disabled={!seedsOk}
          onClick={startBlank}
        >
          Start {SCHEME_NAMES[startScheme]} theme
        </Button>
      </section>

      <section aria-labelledby={`${schemeId}-theme`} className="space-y-3">
        <h4 id={`${schemeId}-theme`} className="font-chrome text-ui-md font-medium text-text">
          From a theme
        </h4>
        <Select
          aria-labelledby={`${schemeId}-theme`}
          size="sm"
          className="w-64 max-w-full"
          value={source.id}
          onValueChange={setSourceId}
          options={library.themes.map((entry) => ({
            value: entry.id,
            label: `${entry.name}, ${entry.scheme}`,
          }))}
        />
        <div className="max-w-60">
          <ThemePreviewCard compiled={compiledTheme(library, source.id, source.scheme)} />
        </div>
        <Button
          size="sm"
          icon={SwatchBook}
          onClick={() => begin({ ...copyStart(source), name: `${source.name} custom` })}
        >
          Start from {source.name}
        </Button>
      </section>

      <section aria-labelledby={`${schemeId}-terminal`} className="space-y-2">
        <h4 id={`${schemeId}-terminal`} className="font-chrome text-ui-md font-medium text-text">
          From terminal colors
        </h4>
        <p className={panelHint}>
          A Windows Terminal scheme or settings file, an iTerm2 .itermcolors file or a base16 YAML
          file.
        </p>
        <Button ref={importRef} size="sm" icon={FileUp} onClick={() => setImporting(true)}>
          Import terminal colors
        </Button>
      </section>

      <section aria-labelledby={`${schemeId}-image`} className="space-y-2">
        <h4 id={`${schemeId}-image`} className="font-chrome text-ui-md font-medium text-text">
          From an image
        </h4>
        <p className={panelHint}>
          Reads the main colors of a picture in this browser. The image is not kept or sent
          anywhere. Uses the scheme chosen above.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cleared, so the same file can be picked again.
            event.target.value = "";
            if (file) void readImage(file);
          }}
        />
        <Button size="sm" icon={ImageUp} loading={reading} onClick={() => fileRef.current?.click()}>
          Pick an image
        </Button>
        {imageColors.length > 0 && (
          <div aria-label="Colors found in the image" role="group" className="flex flex-wrap gap-1">
            {imageColors.map((color, index) => (
              <Swatch key={index} size="sm" color={toHex(color)} label={toHex(color)} />
            ))}
          </div>
        )}
      </section>

      <TerminalImportDialog
        open={importing}
        onOpenChange={setImporting}
        finalFocus={importRef}
        title="Start from terminal colors"
        description="A new theme takes the terminal colors from the file."
        confirmLabel="Start theme"
        offerTint
        onImport={(palette, options) => {
          const draft = terminalImportDraft(palette, { tint: options.tint, themes, library });
          setImporting(false);
          begin(draft.theme);
        }}
      />
    </div>
  );
}
