import { useState } from "react";
import { Crosshair, Wrench } from "lucide-react";
import {
  formatRatio,
  type ContrastReport,
  type ContrastRow,
} from "@/features/theming/contrastReport";
import { Badge, Button, toast } from "@/shared/ui/kit";
import { panelHint, type PanelProps } from "./BuilderPanelFields";
import { fixThemeContrast } from "./contrastFixing";
import { useThemeBuilderStore } from "./themeBuilderStore";

/** How a fix went, as a toast. */
function reportFix(moved: number, unresolved: number): void {
  if (moved === 0) {
    toast.warning(
      unresolved > 0
        ? "Nothing could move far enough. Both colors may be surfaces, or translucent."
        : "Nothing to fix.",
    );
    return;
  }
  const what = moved === 1 ? "One color moved" : `${moved} colors moved`;
  if (unresolved > 0) {
    toast.warning(
      `${what}. ${unresolved === 1 ? "One pair still fails" : `${unresolved} pairs still fail`}.`,
    );
  } else {
    toast.success(`${what}. Undo takes it back.`);
  }
}

/**
 * Every pair of the contrast list, failing pairs first, measured as they
 * show over the page. Fix moves lightness only: a palette color when the
 * token points at one, else the token's own color. Go to opens the token
 * in Roles.
 */
export function BuilderPanelContrast({
  theme,
  compiled,
  edit,
  report,
}: PanelProps & { report: ContrastReport }) {
  const [all, setAll] = useState(false);
  const rows = all ? report.rows : report.rows.filter((row) => !row.pass);
  const total = report.rows.length;
  const passing = report.rows.filter((row) => row.pass);

  const fix = (failing: readonly ContrastRow[]) => {
    const result = fixThemeContrast(theme, compiled, [...failing, ...passing]);
    if (result.theme !== theme) edit(() => result.theme);
    const left = result.unresolved.filter((pair) =>
      failing.some(
        (row) => row.foreground === pair.foreground && row.background === pair.background,
      ),
    ).length;
    reportFix(result.moved.length, left);
  };

  return (
    <div className="space-y-3">
      <p className={panelHint}>
        {report.failing === 0
          ? `All ${total} pairs reach their floor. Text needs 4.5:1. Hints, rings and lanes need 3:1.`
          : `${report.failing} of ${total} pairs are under their floor. You can still save. Text needs 4.5:1. Hints, rings and lanes need 3:1.`}
      </p>
      <div className="flex flex-wrap gap-2">
        {report.failing > 0 && (
          <Button
            size="sm"
            variant="primary"
            icon={Wrench}
            onClick={() => fix(report.rows.filter((row) => !row.pass))}
          >
            Fix all
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-pressed={all} onClick={() => setAll(!all)}>
          Show passing pairs
        </Button>
      </div>
      {rows.length > 0 && (
        <ul className="divide-y divide-line-subtle">
          {rows.map((row) => (
            <ContrastLine
              key={`${row.foreground}:${row.background}`}
              row={row}
              hex={compiled.hex}
              onFix={() => fix([row])}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ContrastLine({
  row,
  hex,
  onFix,
}: {
  row: ContrastRow;
  hex: Readonly<Record<string, string>>;
  onFix: () => void;
}) {
  const name = `${row.foregroundLabel} on ${row.backgroundLabel}`;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
      <span
        aria-hidden
        className="flex h-row w-10 shrink-0 items-center justify-center rounded-control border border-line font-chrome text-ui-md font-medium"
        // The compile's own hex, never text from a theme file.
        style={{ color: hex[row.foreground], backgroundColor: hex[row.background] }}
      >
        Aa
      </span>
      <div className="min-w-0 flex-1 basis-36">
        <p className="truncate font-chrome text-ui-md text-text">{name}</p>
        <p className={panelHint}>
          {formatRatio(row.ratio)}, needs {row.minimum}:1
        </p>
      </div>
      <Badge size="sm" tone={row.pass ? "neutral" : "warning"}>
        {row.pass ? "Pass" : "Low"}
      </Badge>
      <div className="flex gap-1">
        {!row.pass && (
          <Button size="sm" variant="ghost" aria-label={`Fix ${name}`} onClick={onFix}>
            Fix
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={Crosshair}
          aria-label={`Go to ${row.foregroundLabel}`}
          onClick={() => useThemeBuilderStore.getState().revealPanel("roles", row.foreground)}
        >
          Go to
        </Button>
      </div>
    </li>
  );
}
