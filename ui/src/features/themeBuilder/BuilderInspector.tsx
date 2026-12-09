import { useId, useMemo, useState, type ReactNode } from "react";
import { Crosshair, RotateCcw, X } from "lucide-react";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { compileWithout, issueAt } from "@/features/theming/themeEditing";
import { useThemingStore } from "@/features/theming/themingStore";
import { tokenByKey } from "@/features/theming/tokenRegistry";
import { toHex } from "@/shared/color";
import {
  Button,
  ColorField,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  IconButton,
  SegmentedControl,
  Select,
  Sheet,
  Stepper,
  cx,
} from "@/shared/ui/kit";
import { Swatch } from "@/shared/ui/kit/Swatch";
import type { BuilderTheme } from "./builderTheme";
import type { BuilderLayout, BuilderPanelId, InspectedElement } from "./builderTypes";
import {
  colorInput,
  colorSource,
  ownColorText,
  paletteKeys,
  paletteReference,
  partByLabel,
  partsUsing,
  remapToken,
  tokenLabel,
  tokenTarget,
  type ColorSource,
  type TokenTarget,
} from "./sceneTokens";
import { leaveInspect } from "./inspectFocus";
import { useThemeBuilderStore } from "./themeBuilderStore";
import { useBuilderTheme } from "./useBuilderTheme";

export interface BuilderInspectorProps {
  layout: BuilderLayout;
  /** The picked part. Desktop shows a hint without one. A phone shows the sheet only with one. */
  inspected: InspectedElement | null;
  /** The token the inspector is on. Other parts it paints get an outline in the scene. */
  activeToken: string | null;
  onActiveToken: (token: string) => void;
  /** Layout only. */
  className?: string;
}

const PANEL_NAMES: Partial<Record<BuilderPanelId, string>> = {
  palette: "Palette",
  roles: "Roles",
  terminal: "Terminal",
  shadows: "Shadows",
};

type SourceMode = "palette" | "color";

const SOURCE_OPTIONS: { value: SourceMode; label: string }[] = [
  { value: "palette", label: "Palette" },
  { value: "color", label: "Color" },
];

function store() {
  return useThemeBuilderStore.getState();
}

/** Set one token of the active draft. Edits of one token within a moment undo as one step. */
function writeToken(scheme: ThemeScheme, key: string, value: string): void {
  store().edit(scheme, (theme) => remapToken(theme, key, value), `inspect:${key}`);
}

/** Open the panel that edits a token. A phone leaves inspect mode, so the panel shows. */
function goTo(layout: BuilderLayout, panel: BuilderPanelId, token?: string): void {
  // Shadow rows are keyed by layer, so the Shadows panel scrolls to itself.
  store().revealPanel(panel, panel === "shadows" ? undefined : token);
  if (layout === "phone") store().setInspect(false);
}

function usesText(others: number): string {
  if (others === 0) return "Only this part uses it.";
  if (others === 1) return "One other part uses it. It has an outline.";
  return `${String(others)} other parts use it. They have an outline.`;
}

/** A compile of the draft without one block, as JSON so an edit elsewhere keeps it. */
function useCompiledWithout(
  shown: ThemeEntry | null,
  block: "colors" | "terminal",
): CompiledScheme | null {
  const themes = useThemingStore((s) => s.themes);
  let key: string | null = null;
  if (shown) {
    const entry: ThemeEntry = { ...shown };
    delete entry[block];
    key = JSON.stringify(entry);
  }
  return useMemo(
    () => (key === null ? null : compileWithout(themes, JSON.parse(key) as ThemeEntry, [])),
    [key, themes],
  );
}

/**
 * What a part's tokens inherit while the draft leaves them unset: the
 * draft compiled without its colors, or without its terminal block. Each
 * compiles only while a token of its kind is on show.
 */
function useInherited(view: BuilderTheme, tokens: readonly string[]) {
  const kinds = new Set(tokens.map((key) => tokenTarget(key)?.kind));
  const colors = useCompiledWithout(kinds.has("color") ? view.shown : null, "colors");
  const terminal = useCompiledWithout(kinds.has("terminal") ? view.shown : null, "terminal");
  return (target: TokenTarget): string | undefined => {
    if (target.kind === "color") return colors?.hex[target.key];
    if (target.kind === "terminal") return terminal?.terminal[target.key];
    return undefined;
  };
}

/** Hex of a palette entry, from the compile's parsed color. */
function paletteHex(compiled: CompiledScheme, key: string): string | null {
  const color = compiled.palette[key];
  return color ? toHex(color, color.alpha < 1) : null;
}

/** The token's own value: a palette chip, a raw color or the word Inherited. */
function ValueChip({
  source,
  compiled,
  shown,
}: {
  source: ColorSource;
  compiled: CompiledScheme;
  shown: string | null;
}) {
  if (source.kind === "unset") return <span className="text-text-muted">Inherited</span>;
  if (source.kind === "reference") {
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-control border border-line bg-surface-sunken py-0.5 ps-1 pe-2">
        <Swatch
          size="sm"
          color={paletteHex(compiled, source.reference.key)}
          label={source.reference.key}
        />
        <code className="truncate font-mono text-text">{source.text}</code>
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
      <Swatch size="sm" color={source.kind === "raw" ? shown : null} label={source.text} />
      <code className="truncate font-mono text-text">{source.text}</code>
    </span>
  );
}

interface RowProps {
  tokenKey: string;
  view: BuilderTheme;
  layout: BuilderLayout;
  /** Other parts of the scene this token paints. */
  others: number;
  active: boolean;
  onActive: (token: string) => void;
}

/** Name, key and the jump to the token's panel, the head of every row. */
function RowHead({
  tokenKey,
  label,
  panel,
  layout,
  swatch,
}: {
  tokenKey: string;
  label: string;
  panel: BuilderPanelId;
  layout: BuilderLayout;
  swatch: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5">
      {swatch}
      <div className="min-w-0 flex-1">
        <p className="font-chrome text-ui-md font-medium text-text">{label}</p>
        <p className="truncate font-mono text-ui-sm text-text-muted">{tokenKey}</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Go to ${label} in ${PANEL_NAMES[panel] ?? panel}`}
        onClick={() => goTo(layout, panel, tokenKey)}
      >
        Go to
      </Button>
    </div>
  );
}

function rowFrame(active: boolean): string {
  return cx(
    "space-y-2.5 rounded-control border p-2.5",
    active ? "border-line-strong bg-surface-raised" : "border-line",
  );
}

/** A color token or a terminal color: its value, what it inherits, and a remap. */
function ColorRow({
  tokenKey,
  target,
  view,
  layout,
  inherited,
  others,
  active,
  onActive,
}: RowProps & { target: TokenTarget; inherited: string | undefined }) {
  const [mode, setMode] = useState<SourceMode | null>(null);
  const [text, setText] = useState<string | null>(null);
  const alphaId = useId();
  const label = tokenLabel(tokenKey);
  const source = colorSource(ownColorText(view.draft.theme, target));
  const keys = paletteKeys(view.compiled.palette);
  const shown =
    (target.kind === "terminal"
      ? view.compiled.terminal[target.key]
      : view.compiled.hex[target.key]) ?? null;
  const issue = issueAt(
    view.issues,
    `${target.kind === "terminal" ? "terminal" : "colors"}.${target.key}`,
  );
  const current: SourceMode =
    mode ??
    (source.kind === "raw" || source.kind === "invalid" || keys.length === 0 ? "color" : "palette");
  const reference = source.kind === "reference" ? source.reference : null;
  const alpha = reference?.alpha ?? 100;
  const write = (value: string) => writeToken(view.scheme, tokenKey, value);
  const typed = text !== null ? colorInput(text) : "";

  return (
    <li
      className={rowFrame(active)}
      onPointerEnter={() => onActive(tokenKey)}
      onFocusCapture={() => onActive(tokenKey)}
    >
      <RowHead
        tokenKey={tokenKey}
        label={label}
        panel={target.panel}
        layout={layout}
        swatch={<Swatch size="md" color={shown} label={label} />}
      />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-ui-sm">
        <dt className="text-text-muted">Value</dt>
        <dd className="min-w-0">
          <ValueChip source={source} compiled={view.compiled} shown={shown} />
        </dd>
        <dt className="text-text-muted">Inherits</dt>
        <dd className="flex min-w-0 items-center gap-1.5">
          <Swatch size="sm" color={inherited ?? null} label="Inherited" inherited />
          <code className="truncate font-mono text-text">{inherited ?? "Nothing"}</code>
        </dd>
      </dl>
      <p className="text-ui-sm text-text-muted">{usesText(others)}</p>
      {issue && <p className="text-ui-sm text-signal-failed">{issue}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          aria-label={`Source of ${label}`}
          value={current}
          options={SOURCE_OPTIONS}
          onChange={setMode}
        />
        {source.kind !== "unset" && (
          <Button
            size="sm"
            variant="ghost"
            icon={RotateCcw}
            aria-label={`Inherit ${label}`}
            onClick={() => {
              setText(null);
              write("");
            }}
          >
            Inherit
          </Button>
        )}
      </div>
      {current === "palette" ? (
        keys.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 basis-40 text-ui-sm text-text-muted">
              This theme has no palette yet. Add colors in the Palette panel, or pick a color.
            </p>
            <Button size="sm" onClick={() => goTo(layout, "palette")}>
              Open Palette
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              size="sm"
              aria-label={`Palette color of ${label}`}
              value={reference && keys.includes(reference.key) ? reference.key : ""}
              options={[
                { value: "", label: "Choose a color" },
                ...keys.map((key) => ({
                  value: key,
                  label: (
                    <span className="flex min-w-0 items-center gap-2">
                      <Swatch size="sm" color={paletteHex(view.compiled, key)} label={key} />
                      <span className="truncate font-mono">{key}</span>
                    </span>
                  ),
                })),
              ]}
              onValueChange={(key) => {
                if (key) write(paletteReference(key, alpha));
              }}
              className="min-w-0 flex-1 basis-36"
            />
            {reference && (
              <>
                <span id={alphaId} className="sr-only">
                  Alpha of {label}
                </span>
                <Stepper
                  aria-labelledby={alphaId}
                  value={alpha}
                  display={`${String(alpha)}%`}
                  min={0}
                  max={100}
                  step={5}
                  noun={`alpha of ${label}`}
                  onChange={(next) =>
                    write(paletteReference(reference.key, Math.min(100, Math.max(0, next))))
                  }
                />
              </>
            )}
          </div>
        )
      ) : (
        <ColorField
          label={`Color of ${label}`}
          hideLabel
          size="sm"
          value={text ?? (source.kind === "raw" || source.kind === "invalid" ? source.text : "")}
          inherited={(source.kind === "reference" ? shown : inherited) ?? undefined}
          pickerLabel="picker"
          error={typed === null ? "Not a color yet. Try #rrggbb or oklch(0.7 0.1 140)." : undefined}
          onChange={(next) => {
            setText(next);
            const value = colorInput(next);
            if (value !== null) write(value);
          }}
          onBlur={() => setText(null)}
        />
      )}
    </li>
  );
}

/** A shadow token. Shadows have layers, so the Shadows panel edits them. */
function ShadowRow({ tokenKey, view, layout, others, active, onActive }: RowProps) {
  const label = tokenLabel(tokenKey);
  const cssVar = tokenByKey(tokenKey)?.cssVar;
  return (
    <li
      className={rowFrame(active)}
      onPointerEnter={() => onActive(tokenKey)}
      onFocusCapture={() => onActive(tokenKey)}
    >
      <RowHead
        tokenKey={tokenKey}
        label={label}
        panel="shadows"
        layout={layout}
        swatch={
          <span
            aria-hidden
            className="mt-1 size-6 shrink-0 rounded-control border border-line bg-surface-raised"
            // The compile's own shadow text, never text from a theme file.
            style={cssVar ? { boxShadow: view.compiled.vars[cssVar] } : undefined}
          />
        }
      />
      <p className="text-ui-sm text-text-muted">
        A shadow has layers of its own. The Shadows panel edits them.
      </p>
      <p className="text-ui-sm text-text-muted">{usesText(others)}</p>
    </li>
  );
}

/** Every token of the picked part, each with its value and a remap. */
function InspectorTokens({
  view,
  inspected,
  layout,
  activeToken,
  onActiveToken,
}: {
  view: BuilderTheme;
  inspected: InspectedElement;
  layout: BuilderLayout;
  activeToken: string | null;
  onActiveToken: (token: string) => void;
}) {
  const inheritedOf = useInherited(view, inspected.tokens);
  const picked = partByLabel(inspected.label);
  return (
    <ul aria-label={`Colors of ${inspected.label}`} className="space-y-2">
      {inspected.tokens.map((key) => {
        const target = tokenTarget(key);
        if (!target) return null;
        const row: RowProps = {
          tokenKey: key,
          view,
          layout,
          others: partsUsing(key).filter((part) => part !== picked).length,
          active: key === activeToken,
          onActive: onActiveToken,
        };
        // Keyed by part too, so a new pick starts each row afresh.
        const id = `${inspected.label}:${key}`;
        return target.kind === "shadow" ? (
          <ShadowRow key={id} {...row} />
        ) : (
          <ColorRow key={id} {...row} target={target} inherited={inheritedOf(target)} />
        );
      })}
    </ul>
  );
}

/**
 * The inspector: the tokens that paint the picked part of the preview.
 * Each shows its color, its palette chip or raw value, what it inherits,
 * and how many other parts it paints. Palette and Color remap it, through
 * the builder store, as one undo step per token and moment.
 *
 * Desktop draws it as a column beside the scene while inspect mode is on.
 * A phone opens it as a sheet once a part is tapped.
 */
export function BuilderInspector({
  layout,
  inspected,
  activeToken,
  onActiveToken,
  className,
}: BuilderInspectorProps) {
  const view = useBuilderTheme();
  const body =
    view && inspected ? (
      <InspectorTokens
        view={view}
        inspected={inspected}
        layout={layout}
        activeToken={activeToken}
        onActiveToken={onActiveToken}
      />
    ) : null;

  if (layout === "phone") {
    return (
      <Sheet
        open={body !== null}
        onOpenChange={(open) => {
          if (!open) store().inspect(null);
        }}
        className="h-[75dvh]"
      >
        <DialogHeader>
          <DialogTitle>{inspected?.label ?? "Inspect"}</DialogTitle>
          <DialogDescription>
            The colors that paint this part. Remap one here, or go to its panel.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">{body}</div>
      </Sheet>
    );
  }

  return (
    <section
      aria-label="Inspector"
      data-builder-inspector=""
      className={cx("flex min-h-0 flex-col", className)}
    >
      <div className="flex min-h-bar shrink-0 items-center gap-2 border-b border-line ps-3 pe-1.5">
        <Crosshair aria-hidden className="size-4 shrink-0 text-text-muted" />
        <h2 className="min-w-0 flex-1 truncate text-ui-md">{inspected?.label ?? "Inspect"}</h2>
        <IconButton
          size="sm"
          icon={X}
          label="Leave inspect mode"
          title="Leave inspect mode (Escape)"
          onClick={(event) => leaveInspect(event.currentTarget)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {body ?? (
          <p className="text-ui-sm leading-5 text-pretty text-text-muted">
            Click a part of the preview to see the colors that paint it. Arrow keys move between
            parts, Enter picks one and Tab comes here. Escape leaves inspect mode.
          </p>
        )}
      </div>
    </section>
  );
}
