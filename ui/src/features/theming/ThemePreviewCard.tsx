import type { CSSProperties } from "react";
import type { CompiledScheme } from "./compileTheme";

/**
 * A small mock of the IDE in one theme: a sidebar row, a tab strip, two
 * diff lines, a terminal prompt and a primary button.
 *
 * Drawn with the app's own utilities under the theme's variables, set as
 * inline style on a scoped container, so it uses the theme's colors, fonts,
 * corners and type scale. Every value there is the compile's own output,
 * never text from a theme file. Decorative: the card's name labels it.
 */
export function ThemePreviewCard({ compiled }: { compiled: CompiledScheme }) {
  const terminal = compiled.terminal;
  return (
    <div
      aria-hidden
      style={compiled.vars as CSSProperties}
      className="flex h-24 overflow-hidden rounded bg-surface-base font-chrome text-ui-2xs text-text"
    >
      <div className="flex w-[34%] shrink-0 flex-col gap-0.5 border-e border-line bg-surface-panel p-1">
        <span className="truncate rounded-control bg-surface-hover px-1 text-text-strong">src</span>
        <span className="truncate px-1 text-text-muted">docs</span>
        <span className="truncate px-1 text-text-subtle">tests</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 border-b border-line bg-surface-panel">
          <span className="truncate border-e border-line bg-surface-base px-1.5 text-text-strong">
            app.ts
          </span>
          <span className="truncate px-1.5 text-text-muted">diff</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 p-1 font-mono">
          <span className="truncate rounded-control bg-diff-added-line px-1 text-term-added">
            + theme()
          </span>
          <span className="truncate rounded-control bg-diff-removed-line px-1 text-term-removed">
            - old()
          </span>
          <span
            className="truncate rounded-control px-1"
            style={{ backgroundColor: terminal.background, color: terminal.foreground }}
          >
            <span style={{ color: terminal.green }}>~</span>{" "}
            <span style={{ color: terminal.blue }}>git</span> status
          </span>
        </div>
        <div className="flex shrink-0 justify-end px-1 pb-1">
          <span className="rounded-control bg-brand px-1.5 font-medium text-brand-contrast">
            Save
          </span>
        </div>
      </div>
    </div>
  );
}
