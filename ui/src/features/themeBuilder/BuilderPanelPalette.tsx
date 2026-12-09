import { useMemo, useState } from "react";
import { Blend, Plus, SwatchBook, Trash2 } from "lucide-react";
import { THEME_PALETTE_MAX } from "@/protocol";
import {
  OKLCH_RANGES,
  channelStops,
  formatChannel,
  formatOklch,
  parseColor,
  toHex,
  type Oklch,
  type OklchChannel,
} from "@/shared/color";
import {
  HARMONY_KINDS,
  harmonies,
  neutralRamp,
  type HarmonyKind,
} from "@/features/theming/paletteTools";
import { NEUTRAL_KEYS } from "@/features/theming/roleMap";
import { issueAt, withColor } from "@/features/theming/themeEditing";
import { Button, Select, TextInput } from "@/shared/ui/kit";
import { Slider } from "@/shared/ui/kit/Slider";
import { Swatch } from "@/shared/ui/kit/Swatch";
import { PanelHeading, PanelIssues, panelHint, type PanelProps } from "./BuilderPanelFields";
import {
  childPaletteUses,
  colorTextLike,
  harmonySlots,
  inkOn,
  moveChannel,
  newPaletteKey,
  orderedPaletteKeys,
  paletteKeyProblem,
  paletteUses,
  removePaletteKey,
  renamePaletteKey,
  type ChildPaletteUse,
  type PaletteRemoval,
} from "./paletteEditing";
import { otherScheme } from "./builderSession";
import { panelIssues } from "./panelModel";
import { paletteFromColors } from "./startPoints";
import { useThemeBuilderStore } from "./themeBuilderStore";

const CHANNELS: readonly { channel: OklchChannel; label: string }[] = [
  { channel: "l", label: "Lightness" },
  { channel: "c", label: "Chroma" },
  { channel: "h", label: "Hue" },
  { channel: "alpha", label: "Alpha" },
];

const HARMONY_NAMES: Readonly<Record<HarmonyKind, string>> = {
  complementary: "Complementary",
  analogous: "Analogous",
  triadic: "Triadic",
  splitComplementary: "Split complementary",
  tetradic: "Tetradic",
  monochrome: "Monochrome",
};

function hexOf(color: Oklch): string {
  return toHex(color, color.alpha < 1);
}

/**
 * The palette: named colors every role can point at. Tiles show every
 * key, the theme's own and those it inherits. A tile opens an editor with
 * OKLCH sliders, hex and oklch text, rename and delete. Harmonies and the
 * neutral ramp rebuild many keys at once.
 */
export function BuilderPanelPalette(props: PanelProps) {
  const { theme, compiled, scheme, edit, draft, themes } = props;
  const linked = useThemeBuilderStore((s) => s.linked);
  const otherSaved = useThemeBuilderStore((s) => s.drafts[otherScheme(scheme)]?.savedId ?? null);
  const palette = compiled.palette;
  const own = theme.palette ?? {};
  const keys = orderedPaletteKeys(palette);
  const [selected, setSelected] = useState<string | null>(null);
  const current = selected !== null && Object.hasOwn(palette, selected) ? selected : null;
  const full = Object.keys(own).length >= THEME_PALETTE_MAX;

  const addColor = () => {
    const key = newPaletteKey(palette);
    const base = (current && palette[current]) || palette.accent || parseColor("#808080")!;
    edit((next) => withColor(next, "palette", key, hexOf(base)));
    setSelected(key);
  };

  return (
    <div className="space-y-4">
      <PanelIssues issues={panelIssues(props.issues, "palette")} />
      {keys.length === 0 ? (
        <div className="space-y-2">
          <p className={panelHint}>
            This theme has no palette yet. Take one from its colors, then Auto map in Roles points
            every token at it.
          </p>
          <Button
            size="sm"
            icon={SwatchBook}
            onClick={() =>
              edit((next) => ({
                ...next,
                palette: { ...paletteFromColors(compiled), ...next.palette },
              }))
            }
          >
            Take palette from colors
          </Button>
        </div>
      ) : (
        <div
          role="group"
          aria-label="Palette colors"
          className="grid grid-cols-3 gap-1.5 sm:grid-cols-4"
        >
          {keys.map((key) => {
            const color = palette[key]!;
            return (
              <div key={key} data-builder-token={key} className="min-w-0">
                <Swatch
                  size="tile"
                  color={hexOf(color)}
                  textColor={inkOn(color)}
                  inherited={!Object.hasOwn(own, key)}
                  label={`$${key}${Object.hasOwn(own, key) ? "" : ", inherited"}`}
                  selected={current === key}
                  onClick={() => setSelected(current === key ? null : key)}
                  className="w-full"
                >
                  {key}
                </Swatch>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={Plus} disabled={full} onClick={addColor}>
          Add color
        </Button>
      </div>
      {current && (
        <PaletteColorEditor
          key={`${scheme}:${current}`}
          name={current}
          text={own[current] ?? ""}
          color={palette[current]!}
          owned={Object.hasOwn(own, current)}
          uses={paletteUses(theme, current).length}
          childUses={childUsesOf(
            // A rename of a linked pair renames the key on both sides.
            linked ? [draft.savedId, otherSaved] : [draft.savedId],
            themes,
            current,
          )}
          palette={palette}
          issue={issueAt(props.issues, `palette.${current}`)}
          onColor={(text, key) => edit((next) => withColor(next, "palette", current, text), key)}
          onRename={(to) => {
            const change = (next: typeof theme) => renamePaletteKey(next, current, to);
            // A pair keeps its keys in step. Renaming skips a theme without the key.
            if (linked) useThemeBuilderStore.getState().edit("both", change);
            else edit(change);
            setSelected(to);
          }}
          onRemove={(removal) => {
            edit((next) => removePaletteKey(next, current, removal));
            setSelected(null);
          }}
        />
      )}
      {keys.length > 0 && <HarmonyTool palette={palette} edit={edit} />}
      {keys.length > 0 && <NeutralTool palette={palette} scheme={scheme} edit={edit} />}
    </div>
  );
}

/** Saved themes based on any of `ids` that use the palette key, each once. */
function childUsesOf(
  ids: readonly (string | null)[],
  themes: PanelProps["themes"],
  key: string,
): ChildPaletteUse[] {
  const found = new Map<string, ChildPaletteUse>();
  for (const id of ids) {
    if (id === null) continue;
    for (const use of childPaletteUses(themes, id, key)) found.set(use.id, use);
  }
  return [...found.values()];
}

/** "Kid", "Kid and Teen", or "Kid, Teen and 2 more". */
function childNames(children: readonly ChildPaletteUse[]): string {
  const names = children.map((child) => child.name);
  if (names.length <= 2) return names.join(" and ");
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** The editor of one palette color. Keyed by key and scheme, so its sliders start fresh. */
function PaletteColorEditor({
  name,
  text,
  color,
  owned,
  uses,
  childUses,
  palette,
  issue,
  onColor,
  onRename,
  onRemove,
}: {
  name: string;
  /** The theme's own text for the key, empty when inherited. */
  text: string;
  /** The color the key resolves to. */
  color: Oklch;
  owned: boolean;
  /** Values of the theme that refer to the key. */
  uses: number;
  /** Saved themes based on this one that refer to the key. Rename and Delete stay off then. */
  childUses: readonly ChildPaletteUse[];
  palette: Readonly<Record<string, Oklch>>;
  issue: string | undefined;
  onColor: (text: string, coalesceKey?: string) => void;
  onRename: (to: string) => void;
  onRemove: (removal: PaletteRemoval) => void;
}) {
  // What the sliders asked for. Held while the stored text is what they wrote.
  const [held, setHeld] = useState<{ emitted: string; intent: Oklch } | null>(null);
  const intent = held && held.emitted === text ? held.intent : color;
  const [hexText, setHexText] = useState<string | null>(null);
  const [oklchText, setOklchText] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removal, setRemoval] = useState("inline");
  const renameProblem = newName === null ? null : paletteKeyProblem(newName.trim(), palette, name);
  const blocked = childUses.length > 0;
  const others = orderedPaletteKeys(palette).filter((key) => key !== name);

  const move = (channel: OklchChannel, value: number) => {
    const next = moveChannel(intent, channel, value);
    const written = colorTextLike(next.color, text);
    setHeld({ emitted: written, intent: next.intent });
    onColor(written, `palette:${name}:${channel}`);
  };

  const typedColor = (typed: string, form: "hex" | "oklch") => {
    const parsed = parseColor(typed);
    if (!parsed) return;
    onColor(form === "hex" ? hexOf(parsed) : formatOklch(parsed), `palette:${name}:${form}`);
  };

  const rename = () => {
    const to = newName?.trim() ?? "";
    if (blocked || to === name || paletteKeyProblem(to, palette, name)) return;
    onRename(to);
    setNewName(null);
  };

  const removalChoice = (): PaletteRemoval =>
    removal === "inline"
      ? { kind: "inline", color }
      : removal === "keep"
        ? { kind: "keep" }
        : { kind: "remap", key: removal.slice("key:".length) };

  return (
    <section
      aria-label={`Palette color ${name}`}
      className="space-y-3 rounded-panel border border-line p-3"
    >
      <div className="flex items-center gap-3">
        <Swatch
          size="tile"
          color={hexOf(color)}
          textColor={inkOn(color)}
          label={`$${name}`}
          inherited={!owned}
          className="w-24"
        >
          Aa
        </Swatch>
        <div className="min-w-0 flex-1">
          <PanelHeading>
            <span className="font-mono">${name}</span>
          </PanelHeading>
          <p className={panelHint}>
            {owned ? "" : "Inherited. A change sets it in this theme. "}
            {uses === 0
              ? "Nothing in this theme uses it yet."
              : uses === 1
                ? "One value of this theme uses it."
                : `${uses} values of this theme use it.`}
          </p>
          {blocked && (
            <p className={panelHint}>
              {childNames(childUses)} {childUses.length === 1 ? "is" : "are"} based on this theme
              and {childUses.length === 1 ? "uses" : "use"} it too. Rename and Delete stay off,
              since they would break {childUses.length === 1 ? "that theme" : "those themes"}.
            </p>
          )}
        </div>
      </div>
      {issue && (
        <p role="alert" className="text-ui-sm text-signal-failed">
          {issue}
        </p>
      )}
      {CHANNELS.map(({ channel, label }) => (
        <Slider
          key={channel}
          label={label}
          value={intent[channel]}
          min={OKLCH_RANGES[channel].min}
          max={OKLCH_RANGES[channel].max}
          step={OKLCH_RANGES[channel].step}
          format={(value) => formatChannel(channel, value)}
          track={channelStops(intent, channel, 12)}
          onValueChange={(value) => move(channel, value)}
        />
      ))}
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          label="Hex"
          size="sm"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={hexText ?? hexOf(color)}
          error={hexText !== null && !parseColor(hexText) ? "Not a color." : undefined}
          onChange={(event) => {
            setHexText(event.target.value);
            typedColor(event.target.value, "hex");
          }}
          onBlur={() => setHexText(null)}
        />
        <TextInput
          label="OKLCH"
          size="sm"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={oklchText ?? formatOklch(color)}
          error={oklchText !== null && !parseColor(oklchText) ? "Not a color." : undefined}
          onChange={(event) => {
            setOklchText(event.target.value);
            typedColor(event.target.value, "oklch");
          }}
          onBlur={() => setOklchText(null)}
        />
      </div>
      {owned && (
        <div className="flex flex-wrap items-end gap-2">
          <TextInput
            label="Name"
            size="sm"
            className="min-w-0 flex-1"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            value={newName ?? name}
            hint="Values that use it follow the new name."
            error={renameProblem ?? undefined}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") rename();
              if (event.key === "Escape") setNewName(null);
            }}
          />
          <Button
            size="sm"
            disabled={
              blocked || newName === null || newName.trim() === name || renameProblem !== null
            }
            onClick={rename}
          >
            Rename
          </Button>
        </div>
      )}
      {owned && !removing && (
        <Button
          size="sm"
          variant="ghost"
          icon={Trash2}
          disabled={blocked}
          onClick={() => (uses === 0 ? onRemove({ kind: "keep" }) : setRemoving(true))}
        >
          Delete ${name}
        </Button>
      )}
      {owned && removing && (
        <div className="space-y-2">
          <p className={panelHint}>
            {uses === 1 ? "One value uses" : `${uses} values use`} ${name}. Choose what they show
            after the delete.
          </p>
          <Select
            aria-label={`After deleting $${name}`}
            size="sm"
            value={removal}
            onValueChange={setRemoval}
            options={[
              { value: "inline", label: "Keep the color they show now" },
              ...others.map((key) => ({ value: `key:${key}`, label: `Use $${key}` })),
              { value: "keep", label: "Leave the references, inherit" },
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              icon={Trash2}
              onClick={() => onRemove(removalChoice())}
            >
              Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Accent and hue slots from one hue, by a color harmony. */
function HarmonyTool({
  palette,
  edit,
}: {
  palette: Readonly<Record<string, Oklch>>;
  edit: PanelProps["edit"];
}) {
  const [kind, setKind] = useState<HarmonyKind>("analogous");
  const accent = palette.accent;
  const background = palette.bg;
  const colors = useMemo(
    () =>
      accent && background
        ? harmonies(accent.h, kind, background, { chroma: Math.max(0.06, accent.c) })
        : [],
    [accent, background, kind],
  );
  // Shades of one hue would turn distinct signals into one hue. Monochrome sets the accent only.
  const slots = harmonySlots(palette, kind === "monochrome" ? colors.slice(0, 1) : colors);
  const apply = () =>
    edit((theme) => {
      let next = theme;
      for (const [key, color] of Object.entries(slots)) {
        next = withColor(next, "palette", key, colorTextLike(color, theme.palette?.[key]));
      }
      return next;
    });

  return (
    <div className="space-y-2 border-t border-line-subtle pt-3">
      <PanelHeading>Harmony</PanelHeading>
      <p className={panelHint}>
        Colors from the accent&apos;s hue. The first becomes the accent, the rest take the nearest
        hue slots within 35 degrees. Each one reads on the background. Monochrome sets the accent
        only.
      </p>
      {colors.length === 0 ? (
        <p className={panelHint}>Needs bg and accent in the palette.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Harmony kind"
            size="sm"
            className="w-48 max-w-full"
            value={kind}
            onValueChange={setKind}
            options={HARMONY_KINDS.map((value) => ({ value, label: HARMONY_NAMES[value] }))}
          />
          <div className="flex gap-1">
            {Object.entries(slots).map(([key, color]) => (
              <Swatch key={key} size="sm" color={hexOf(color)} label={`$${key}`} />
            ))}
          </div>
          <Button size="sm" icon={Blend} onClick={apply}>
            Apply to{" "}
            {Object.keys(slots).length === 1 ? "accent" : `${Object.keys(slots).length} colors`}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Surfaces, lines and secondary text rebuilt from bg and text with tmuxde's spacing. */
function NeutralTool({
  palette,
  scheme,
  edit,
}: {
  palette: Readonly<Record<string, Oklch>>;
  scheme: PanelProps["scheme"];
  edit: PanelProps["edit"];
}) {
  const background = palette.bg;
  const text = palette.text;
  const apply = () => {
    if (!background || !text) return;
    const ramp = neutralRamp(background, text, scheme);
    edit((theme) => {
      let next = theme;
      for (const key of NEUTRAL_KEYS) {
        next = withColor(next, "palette", key, colorTextLike(ramp[key], theme.palette?.[key]));
      }
      return next;
    });
  };
  return (
    <div className="space-y-2 border-t border-line-subtle pt-3">
      <PanelHeading>Neutral ramp</PanelHeading>
      <p className={panelHint}>
        Rebuilds surfaces, lines and muted text from bg and text. Muted and faint text move until
        they read on every surface.
      </p>
      <Button size="sm" disabled={!background || !text} onClick={apply}>
        Rebuild neutrals
      </Button>
    </div>
  );
}
