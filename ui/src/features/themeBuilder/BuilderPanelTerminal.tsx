import { useRef, useState, type CSSProperties } from "react";
import { FileUp, Wand2 } from "lucide-react";
import type { ThemeTerminalKey } from "@/protocol";
import { DEFAULT_TERMINAL_THEME, type TerminalTheme } from "@/features/terminal/terminalThemes";
import { TerminalImportDialog } from "@/features/theming/TerminalImportDialog";
import { autoMap } from "@/features/theming/roleMap";
import { savedThemeLibrary, terminalPaletteName } from "@/features/theming/themeChoices";
import { issueAt, withColor } from "@/features/theming/themeEditing";
import { useThemingStore } from "@/features/theming/themingStore";
import { Badge, Button, Callout, toast } from "@/shared/ui/kit";
import { Disclosure } from "@/shared/ui/kit/Disclosure";
import { ColorRoleRow, PanelIssues, panelHint, type PanelProps } from "./BuilderPanelFields";
import { TERMINAL_GROUPS, TERMINAL_LABELS, panelIssues } from "./panelModel";
import { useThemeBuilderStore } from "./themeBuilderStore";

const ANSI: readonly ThemeTerminalKey[] = [
  ...TERMINAL_GROUPS[1]!.keys,
  ...TERMINAL_GROUPS[2]!.keys,
];

/**
 * The terminal palette: 16 ANSI colors plus text, cursor and selection,
 * each a palette color or a custom one, over a live shell prompt. Unset
 * colors come from the parent, or are made from the theme's tokens.
 */
export function BuilderPanelTerminal({ theme, shown, compiled, themes, issues, edit }: PanelProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["normal"]));
  const reveal = useThemeBuilderStore((s) => s.reveal);
  // A reveal opens the group of its color until the user closes it.
  const [dismissed, setDismissed] = useState(0);
  const revealKey =
    reveal?.panel === "terminal" &&
    reveal.token?.startsWith("terminal.") &&
    reveal.seq !== dismissed
      ? reveal.token.slice("terminal.".length)
      : null;
  const revealed = TERMINAL_GROUPS.find((group) => group.keys.some((key) => key === revealKey))?.id;
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLButtonElement>(null);
  const terminalTheme = useThemingStore((s) => s.selection.terminalTheme);
  const followsApp = terminalTheme === DEFAULT_TERMINAL_THEME || terminalTheme === shown.id;
  const setCount = Object.values(theme.terminal ?? {}).filter((value) => value?.trim()).length;
  const hasPalette = Object.keys(compiled.palette).length > 0;

  return (
    <div className="space-y-3">
      <PanelIssues issues={panelIssues(issues, "terminal")} />
      <TerminalStrip palette={compiled.terminal} font={compiled.fonts.terminal.family} />
      {!followsApp && (
        <Callout tone="info">
          Your terminal uses the {terminalPaletteName(terminalTheme, savedThemeLibrary(themes))}{" "}
          colors. Pick Match app under Terminal theme to see these there.
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button ref={importRef} size="sm" icon={FileUp} onClick={() => setImporting(true)}>
          Import colors
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={Wand2}
          disabled={!hasPalette}
          onClick={() =>
            edit((current) => ({
              ...current,
              terminal: autoMap(compiled.palette, compiled.scheme).terminal,
            }))
          }
        >
          Map to palette
        </Button>
      </div>
      <div className="-mx-2">
        {TERMINAL_GROUPS.map((group) => {
          const count = group.keys.filter((key) => theme.terminal?.[key]?.trim()).length;
          return (
            <Disclosure
              key={group.id}
              variant="group"
              level={4}
              title={group.label}
              open={open.has(group.id) || group.id === revealed}
              onOpenChange={(next) => {
                if (!next && group.id === revealed && reveal) setDismissed(reveal.seq);
                setOpen((current) => {
                  const updated = new Set(current);
                  if (next) updated.add(group.id);
                  else updated.delete(group.id);
                  return updated;
                });
              }}
              badge={count > 0 ? <Badge size="sm">{count} set</Badge> : undefined}
            >
              <div className="space-y-1">
                {group.keys.map((key) => (
                  <ColorRoleRow
                    key={key}
                    token={`terminal.${key}`}
                    label={TERMINAL_LABELS[key]}
                    value={theme.terminal?.[key]}
                    shown={compiled.terminal[key]}
                    palette={compiled.palette}
                    issue={issueAt(issues, `terminal.${key}`)}
                    onChange={(text, coalesceKey) =>
                      edit((current) => withColor(current, "terminal", key, text), coalesceKey)
                    }
                  />
                ))}
              </div>
            </Disclosure>
          );
        })}
      </div>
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
          // The importer writes our own hex, so the block takes it as is.
          edit((current) => ({ ...current, terminal: { ...palette.terminal } }));
          setImporting(false);
          toast.success(`Terminal colors from ${palette.name}. Save to keep them.`);
        }}
      />
      <p className={panelHint}>
        Unset colors come from the parent, or from this theme&apos;s tokens.
      </p>
    </div>
  );
}

/**
 * A shell prompt and a few lines of output in the palette, then its 16
 * colors. Every color is the compile's own hex. Decorative.
 */
function TerminalStrip({ palette, font }: { palette: TerminalTheme; font?: string }) {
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
        <span style={color("green")}>A </span> src/theme.ts <span style={color("red")}> M</span>{" "}
        src/app.ts <span style={color("yellow")}>??</span> notes.md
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
