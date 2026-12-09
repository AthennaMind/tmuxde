import { Badge, CardRadioGroup, type CardRadioOption } from "@/shared/ui/kit";
import type { TerminalTheme } from "@/features/terminal/terminalThemes";
import type { ThemeLibrary } from "./compileTheme";
import { terminalPaletteOptions } from "./themeChoices";

export interface TerminalPaletteGridProps {
  library: ThemeLibrary;
  /** `terminal.theme`: `tmuxde`, a named palette or a theme id. */
  value: string;
  onChange: (key: string) => void;
  /** The palette of the app theme showing now, for Match app. */
  appPalette: TerminalTheme;
  name: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

/**
 * Terminal palettes as radio cards, each a prompt and six color dots.
 * Match app follows the app theme, the way System follows the device.
 * Themes with a terminal block of their own join the named palettes.
 */
export function TerminalPaletteGrid({
  library,
  value,
  onChange,
  appPalette,
  name,
  ...aria
}: TerminalPaletteGridProps) {
  const options: CardRadioOption<string>[] = terminalPaletteOptions(library, appPalette).map(
    ({ key, name: label, palette, user }) => ({
      value: key,
      label,
      badges: user ? <Badge size="sm">Yours</Badge> : undefined,
      preview: <PalettePreview palette={palette} />,
    }),
  );
  return (
    <CardRadioGroup {...aria} name={name} value={value} onChange={onChange} options={options} />
  );
}

/** 4px inside an 8px card, so the preview takes 4px. */
function PalettePreview({ palette }: { palette: TerminalTheme }) {
  const dots = [
    palette.red,
    palette.yellow,
    palette.green,
    palette.cyan,
    palette.blue,
    palette.magenta,
  ];
  return (
    <div
      className="space-y-1.5 rounded px-2.5 py-2 font-mono text-ui-sm"
      style={{ backgroundColor: palette.background, color: palette.foreground }}
    >
      <div className="truncate">
        <span style={{ color: palette.green }}>~</span>{" "}
        <span style={{ color: palette.blue }}>git</span> status
      </div>
      <div className="flex gap-1">
        {dots.map((color, index) => (
          <span key={index} className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
        ))}
      </div>
    </div>
  );
}
