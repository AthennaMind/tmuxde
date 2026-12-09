import { useMemo, useRef, useState, type CSSProperties } from "react";
import { FileUp } from "lucide-react";
import type { ThemeTerminalKey } from "@/protocol";
import { Button, Callout, toast } from "@/shared/ui/kit";
import { SettingsSection } from "@/features/settings/SettingsRows";
import { DEFAULT_TERMINAL_THEME, type TerminalTheme } from "@/features/terminal/terminalThemes";
import { TerminalImportDialog } from "./TerminalImportDialog";
import { DraftColorField, EditorDisclosure, type EditorSectionProps } from "./ThemeEditorFields";
import { terminalPaletteName, savedThemeLibrary } from "./themeChoices";
import { compileWithout, issueAt, withColor } from "./themeEditing";
import { useThemingStore } from "./themingStore";

type GroupId = "text" | "normal" | "bright";

const GROUPS: readonly { id: GroupId; label: string; keys: readonly ThemeTerminalKey[] }[] = [
  {
    id: "text",
    label: "Text, cursor and selection",
    keys: [
      "foreground",
      "background",
      "cursor",
      "cursorAccent",
      "selectionBackground",
      "selectionForeground",
    ],
  },
  {
    id: "normal",
    label: "Normal colors",
    keys: ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"],
  },
  {
    id: "bright",
    label: "Bright colors",
    keys: [
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ],
  },
];

const LABELS: Record<ThemeTerminalKey, string> = {
  foreground: "Foreground",
  background: "Background",
  cursor: "Cursor",
  cursorAccent: "Cursor text",
  selectionBackground: "Selection",
  selectionForeground: "Selection text",
  black: "Black",
  red: "Red",
  green: "Green",
  yellow: "Yellow",
  blue: "Blue",
  magenta: "Magenta",
  cyan: "Cyan",
  white: "White",
  brightBlack: "Bright black",
  brightRed: "Bright red",
  brightGreen: "Bright green",
  brightYellow: "Bright yellow",
  brightBlue: "Bright blue",
  brightMagenta: "Bright magenta",
  brightCyan: "Bright cyan",
  brightWhite: "Bright white",
};

const ANSI: readonly ThemeTerminalKey[] = [...GROUPS[1]!.keys, ...GROUPS[2]!.keys];

/**
 * The terminal palette: 16 ANSI colors plus text, cursor and selection,
 * over a live shell prompt. Unset colors come from the theme it extends,
 * or are made from the theme's own colors.
 */
export function TerminalSection({
  theme,
  edit,
  shown,
  compiled,
  themes,
  issues,
}: EditorSectionProps) {
  const [open, setOpen] = useState<ReadonlySet<GroupId>>(() => new Set());
  const anyOpen = open.size > 0;
  const inherited = useMemo(
    () => (anyOpen ? compileWithout(themes, shown, ["terminal"]).terminal : null),
    [anyOpen, themes, shown],
  );
  const terminalTheme = useThemingStore((s) => s.selection.terminalTheme);
  const followsApp = terminalTheme === DEFAULT_TERMINAL_THEME || terminalTheme === shown.id;
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLButtonElement>(null);
  const setCount = Object.values(theme.terminal ?? {}).filter((value) => value?.trim()).length;

  return (
    <>
      <SettingsSection
        title="Terminal"
        description="Colors of the terminal. Unset colors come from the theme it extends, or from this theme's colors."
        action={
          <Button ref={importRef} size="sm" icon={FileUp} onClick={() => setImporting(true)}>
            Import colors
          </Button>
        }
      >
        <div className="space-y-3 px-4 py-3">
          <TerminalPreview palette={compiled.terminal} font={compiled.fonts.terminal.family} />
          {!followsApp && (
            <Callout tone="info">
              Your terminal uses the {terminalPaletteName(terminalTheme, savedThemeLibrary(themes))}{" "}
              colors. Pick Match app under Terminal theme to see these.
            </Callout>
          )}
        </div>
        {GROUPS.map((group) => {
          const count = group.keys.filter((key) => theme.terminal?.[key]?.trim()).length;
          return (
            <EditorDisclosure
              key={group.id}
              label={group.label}
              badge={count > 0 ? `${count} set` : undefined}
              open={open.has(group.id)}
              onOpenChange={(next) =>
                setOpen((current) => {
                  const updated = new Set(current);
                  if (next) updated.add(group.id);
                  else updated.delete(group.id);
                  return updated;
                })
              }
            >
              <div className="grid gap-x-4 gap-y-3 @lg:grid-cols-2">
                {group.keys.map((key) => (
                  <DraftColorField
                    key={key}
                    label={LABELS[key]}
                    pickerLabel={`${LABELS[key]} picker`}
                    value={theme.terminal?.[key] ?? ""}
                    inherited={inherited?.[key]}
                    onChange={(value) =>
                      edit((current) => withColor(current, "terminal", key, value))
                    }
                    onReset={() => edit((current) => withColor(current, "terminal", key, ""))}
                    resetLabel={`Reset ${LABELS[key]}`}
                    issue={issueAt(issues, `terminal.${key}`)}
                  />
                ))}
              </div>
            </EditorDisclosure>
          );
        })}
      </SettingsSection>
      <TerminalImportDialog
        open={importing}
        onOpenChange={setImporting}
        finalFocus={importRef}
        title="Import terminal colors"
        description="This theme's terminal colors come from the file. Save keeps them."
        confirmLabel="Use these colors"
        targetScheme={shown.scheme}
        notice={
          setCount > 0 ? (
            <Callout tone="info">
              {setCount === 1
                ? "Replaces the one terminal color this theme sets."
                : `Replaces the ${setCount} terminal colors this theme sets.`}
            </Callout>
          ) : undefined
        }
        onImport={(palette) => {
          // The palette is our own hex, so the whole block takes it as is.
          edit((current) => ({ ...current, terminal: { ...palette.terminal } }));
          setImporting(false);
          toast.success(`Terminal colors from ${palette.name}. Save to keep them.`);
        }}
      />
    </>
  );
}

/**
 * A shell prompt and a few lines of output in the palette, then its 16
 * colors. Every color is the compile's own hex. Decorative.
 */
function TerminalPreview({ palette, font }: { palette: TerminalTheme; font?: string }) {
  const color = (key: ThemeTerminalKey): CSSProperties => ({ color: palette[key] });
  return (
    <div
      aria-hidden
      className="overflow-hidden rounded-control border border-line p-3 font-mono text-ui-sm leading-5"
      style={{
        backgroundColor: palette.background,
        color: palette.foreground,
        // Our own quoted font list from the compile.
        ...(font ? { fontFamily: font } : {}),
      }}
    >
      <p className="truncate">
        <span style={color("green")}>dev@tmuxde</span> <span style={color("blue")}>~/src/app</span>{" "}
        <span style={color("magenta")}>(main)</span> <span style={color("brightBlack")}>$</span> git
        status
      </p>
      <p className="truncate">
        On branch <span style={color("cyan")}>main</span>
      </p>
      <p className="truncate">
        <span style={color("green")}>A </span> src/theme.ts
      </p>
      <p className="truncate">
        <span style={color("red")}> M</span> src/app.ts
      </p>
      <p className="truncate">
        <span style={color("yellow")}>??</span> notes.md
      </p>
      <p className="truncate">
        <span style={color("brightBlack")}>$</span>{" "}
        <span
          style={{
            backgroundColor: palette.selectionBackground,
            color: palette.selectionForeground ?? palette.foreground,
          }}
        >
          selected text
        </span>{" "}
        <span style={{ backgroundColor: palette.cursor, color: palette.cursorAccent }}>_</span>
      </p>
      <div className="grid grid-cols-8 gap-1 pt-2">
        {ANSI.map((key) => (
          <span key={key} className="h-3 rounded-sm" style={{ backgroundColor: palette[key] }} />
        ))}
      </div>
    </div>
  );
}
