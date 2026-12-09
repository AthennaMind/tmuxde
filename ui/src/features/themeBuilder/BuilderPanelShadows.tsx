import type { CSSProperties } from "react";
import { Plus, Trash2 } from "lucide-react";
import { THEME_SHADOW_LAYERS_MAX, type ThemeShadowLayer } from "@/protocol";
import { issueAt, withShadow, type ShadowName } from "@/features/theming/themeEditing";
import { Button } from "@/shared/ui/kit";
import { Slider } from "@/shared/ui/kit/Slider";
import {
  ColorRoleRow,
  PanelHeading,
  PanelIssues,
  ResetValue,
  panelHint,
  type PanelProps,
} from "./BuilderPanelFields";
import { shownColor } from "./paletteEditing";
import { panelIssues } from "./panelModel";

const SHADOWS: readonly { name: ShadowName; label: string; hint: string; cssVar: string }[] = [
  {
    name: "ambient",
    label: "Ambient shadow",
    hint: "Soft shadow under cards.",
    cssVar: "--shadow-ambient",
  },
  {
    name: "float",
    label: "Float shadow",
    hint: "Deep shadow under menus and dialogs.",
    cssVar: "--shadow-float",
  },
];

const NEW_LAYER: ThemeShadowLayer = { x: 0, y: 8, blur: 24, spread: -8, color: "#00000066" };

const OFFSETS: readonly {
  field: "x" | "y" | "blur" | "spread";
  label: string;
  min: number;
  max: number;
}[] = [
  { field: "x", label: "X offset", min: -64, max: 64 },
  { field: "y", label: "Y offset", min: -64, max: 64 },
  { field: "blur", label: "Blur", min: 0, max: 128 },
  { field: "spread", label: "Spread", min: -64, max: 64 },
];

/**
 * Ambient and float shadows, each up to four layers of offsets, blur,
 * spread and a color. A color can point at the palette. An empty list
 * draws no shadow. Unset shadows come from the parent.
 */
export function BuilderPanelShadows({ theme, compiled, parent, issues, edit }: PanelProps) {
  return (
    <div className="space-y-5">
      <PanelIssues issues={panelIssues(issues, "shadows")} />
      {SHADOWS.map((shadow) => {
        const layers = theme.shadows?.[shadow.name];
        const list = layers ?? [];
        const set = (next: ThemeShadowLayer[] | undefined, key?: string) =>
          edit((current) => withShadow(current, shadow.name, next), key);
        return (
          <section key={shadow.name} aria-label={shadow.label} className="space-y-3">
            <PanelHeading>{shadow.label}</PanelHeading>
            <p className={panelHint}>
              {shadow.hint}{" "}
              {layers === undefined
                ? `From ${parent.name}.`
                : layers.length === 0
                  ? "This theme draws none."
                  : ""}
            </p>
            <div
              aria-hidden
              className="h-10 w-28 rounded-panel border border-line bg-surface-raised"
              // The compile's own shadow text, never text from a theme file.
              style={{ boxShadow: compiled.vars[shadow.cssVar] } as CSSProperties}
            />
            {list.map((layer, index) => {
              const name = `${shadow.label}, layer ${index + 1}`;
              const change = (next: ThemeShadowLayer, key?: string) =>
                set(
                  list.map((other, at) => (at === index ? next : other)),
                  key,
                );
              return (
                <fieldset key={index} className="space-y-2 rounded-panel border border-line p-3">
                  <legend className="px-1 font-chrome text-ui-md font-medium text-text">
                    Layer {index + 1}
                  </legend>
                  <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2">
                    {OFFSETS.map((offset) => (
                      <Slider
                        key={offset.field}
                        label={offset.label}
                        value={layer[offset.field]}
                        min={offset.min}
                        max={offset.max}
                        step={1}
                        format={(value) => `${value}px`}
                        onValueChange={(value) =>
                          change(
                            { ...layer, [offset.field]: Math.round(value) },
                            `shadow:${shadow.name}:${index}:${offset.field}`,
                          )
                        }
                      />
                    ))}
                  </div>
                  <ColorRoleRow
                    label="Color"
                    token={`shadows.${shadow.name}[${index}].color`}
                    value={layer.color}
                    shown={shownColor(layer.color, compiled.palette)}
                    palette={compiled.palette}
                    required
                    issue={issueAt(issues, `shadows.${shadow.name}[${index}].color`)}
                    onChange={(color, key) => {
                      if (color) change({ ...layer, color }, key);
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    aria-label={`Remove ${name}`}
                    onClick={() => set(list.filter((_, at) => at !== index))}
                  >
                    Remove layer
                  </Button>
                </fieldset>
              );
            })}
            <div className="flex flex-wrap gap-2">
              {list.length < THEME_SHADOW_LAYERS_MAX && (
                <Button
                  size="sm"
                  icon={Plus}
                  aria-label={`Add a layer to ${shadow.label}`}
                  onClick={() => set([...list, { ...NEW_LAYER }])}
                >
                  Add layer
                </Button>
              )}
              {layers === undefined && (
                <Button size="sm" variant="ghost" onClick={() => set([])}>
                  No shadow
                </Button>
              )}
              {layers !== undefined && (
                <ResetValue label={`Reset ${shadow.label}`} onClick={() => set(undefined)} />
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
