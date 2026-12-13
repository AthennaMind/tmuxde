import type { CSSProperties, ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Files,
  Folder,
  GitBranch,
  Search,
  Settings,
  SquareTerminal,
  X,
} from "lucide-react";
import type { TerminalTheme } from "@/features/terminal/terminalThemes";
import { cx } from "@/shared/ui/kit";
import { Part } from "./BuilderScenePart";
import { ANSI_KEYS, ansiPart, type ScenePartId } from "./sceneTokens";
import { unsetFont } from "./typographyDefaults";

/*
 * The IDE half of the preview scene: rail, sidebar, tab strip, editor,
 * terminal, command line, diff and graph. Plain elements in the app's own
 * utilities, so they read the draft's variables on the scene root. The
 * looks follow the real views, see `MainTabs.tsx`, `TreeRow.tsx`,
 * `DiffRows.tsx` and `monacoTheme.ts`. Decorative text only.
 */

/** Rail of view buttons at the left edge of the desktop sidebar. */
export function SceneRail({ className }: { className?: string }) {
  return (
    <Part
      part="rail"
      as="div"
      className={cx(
        "w-11 shrink-0 flex-col items-center gap-1 border-e bg-surface-sunken py-1.5 text-text-muted",
        className,
      )}
    >
      <Part
        part="railActive"
        className="relative flex size-8 items-center justify-center rounded-md bg-surface-hover text-text-strong"
      >
        <span
          aria-hidden
          className="absolute -start-1.5 top-1.5 bottom-1.5 w-0.5 rounded-full bg-brand"
        />
        <Files aria-hidden className="size-4" />
      </Part>
      <span className="relative flex size-8 items-center justify-center">
        <GitBranch aria-hidden className="size-4" />
        <Part
          part="railCount"
          className="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-ui-2xs font-medium tabular-nums text-brand-contrast"
        >
          3
        </Part>
      </span>
      <span className="flex size-8 items-center justify-center">
        <Search aria-hidden className="size-4" />
      </span>
      <span className="mt-auto flex size-8 items-center justify-center">
        <Settings aria-hidden className="size-4" />
      </span>
    </Part>
  );
}

function TreeRowMock({
  part,
  depth,
  open,
  folder,
  detail,
  repeat,
  className,
  children,
}: {
  part: ScenePartId;
  depth: number;
  open?: boolean;
  folder?: boolean;
  detail?: ReactNode;
  repeat?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Part
      part={part}
      as="div"
      repeat={repeat}
      className={cx("flex h-row items-center gap-1.5 rounded-control pe-2 text-ui-md", className)}
      style={{ paddingInlineStart: `${String(0.25 + depth * 0.75)}rem` }}
    >
      <span className="flex w-4 shrink-0 justify-center text-text-muted">
        {folder && <Chevron aria-hidden className="size-3.5" />}
      </span>
      {folder ? (
        <Part part="folderIcon" repeat={depth > 0} className="flex shrink-0">
          <Folder aria-hidden className="size-3.5 text-term-path" />
        </Part>
      ) : (
        <FileCode2 aria-hidden className="size-3.5 shrink-0 text-text-muted" />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {detail}
    </Part>
  );
}

/** The explorer: a header and a tree with a selected and a hovered row. */
export function SceneSidebar({ className }: { className?: string }) {
  return (
    <Part part="sidebar" as="div" className={cx("flex-col bg-surface-base font-chrome", className)}>
      <Part
        part="sidebarHeader"
        as="div"
        className="flex h-9 shrink-0 items-center border-b border-line-subtle px-3 text-ui-sm font-medium text-text-muted"
      >
        Files
      </Part>
      <div className="flex flex-col gap-px p-1.5">
        <TreeRowMock
          part="rowSelected"
          depth={0}
          folder
          open
          className="bg-surface-hover text-text-strong"
          detail={
            <Part part="rowDetail" className="shrink-0 text-ui-xs text-text-subtle">
              main
            </Part>
          }
        >
          tmuxde
        </TreeRowMock>
        <TreeRowMock
          part="rowHovered"
          depth={1}
          folder
          open
          className="bg-surface-hover/50 text-text"
        >
          src
        </TreeRowMock>
        <TreeRowMock part="row" depth={2} className="text-text">
          app.ts
        </TreeRowMock>
        <TreeRowMock
          part="row"
          depth={2}
          repeat
          className="text-text"
          detail={
            <Part part="rowDetail" repeat className="shrink-0 text-ui-xs text-text-subtle">
              2m
            </Part>
          }
        >
          theme.css
        </TreeRowMock>
        <TreeRowMock part="rowMuted" depth={1} folder className="text-text-muted">
          dist
        </TreeRowMock>
        <TreeRowMock part="row" depth={1} repeat className="text-text">
          README.md
        </TreeRowMock>
      </div>
    </Part>
  );
}

/** The main tab strip with an active tab. */
export function SceneTabs() {
  return (
    <Part
      part="tabStrip"
      as="div"
      className="flex h-11 shrink-0 items-end gap-0.5 overflow-hidden border-b px-1.5 font-chrome"
    >
      <Part
        part="tabActive"
        as="div"
        className="relative -mb-px flex h-9 shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 border-line bg-surface-base ps-3 pe-1 text-ui-md text-text"
      >
        <FileCode2 aria-hidden className="size-3.5 shrink-0" />
        app.ts
        <span className="flex size-6 items-center justify-center rounded text-text-muted">
          <X aria-hidden className="size-3.5" />
        </span>
      </Part>
      <Part
        part="tab"
        as="div"
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 border-transparent px-3 text-ui-md text-text-muted"
      >
        <SquareTerminal aria-hidden className="size-3.5 shrink-0" />
        build
      </Part>
      <Part
        part="tab"
        as="div"
        repeat
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 border-transparent px-3 text-ui-md text-text-muted"
      >
        <GitBranch aria-hidden className="size-3.5 shrink-0" />
        Changes
      </Part>
    </Part>
  );
}

/** Text color of each syntax role. */
const SYNTAX_COLOR: Partial<Record<ScenePartId, string>> = {
  keyword: "text-term-keyword",
  function: "text-term-function",
  type: "text-term-type",
  string: "text-term-value",
  number: "text-term-number",
  constant: "text-term-constant",
  tag: "text-term-tag",
  attribute: "text-term-attribute",
  operator: "text-term-operator",
  punctuation: "text-term-punctuation",
  comment: "text-term-comment",
};

/** One run of code in one syntax role. Repeats take no focus, the first of each does. */
function Code({
  part,
  repeat = true,
  children,
}: {
  part: ScenePartId;
  repeat?: boolean;
  children: ReactNode;
}) {
  return (
    <Part part={part} repeat={repeat} className={SYNTAX_COLOR[part]}>
      {children}
    </Part>
  );
}

/** An indent with its guide, as the editor draws it. */
function Indent({ first = false }: { first?: boolean }) {
  return (
    <Part
      part="indentGuide"
      repeat={!first}
      className="inline-block border-s border-line ps-[2ch]"
    />
  );
}

function LineNumber({ n, current = false }: { n: number; current?: boolean }) {
  return current ? (
    <Part
      part="lineNumberCurrent"
      className="w-[4ch] shrink-0 pe-[1.5ch] text-end text-text select-none"
    >
      {n}
    </Part>
  ) : (
    <Part
      part="lineNumbers"
      repeat={n !== 1}
      className="w-[4ch] shrink-0 pe-[1.5ch] text-end text-text-muted select-none"
    >
      {n}
    </Part>
  );
}

function Line({ n, children }: { n: number; children?: ReactNode }) {
  return (
    <div className="flex">
      <LineNumber n={n} />
      <span className="min-w-0 whitespace-pre">{children}</span>
    </div>
  );
}

/**
 * The code editor, drawn like Monaco under the draft: line numbers, a
 * current line with the cursor, a selection, indent guides and every
 * syntax role.
 */
export function SceneEditor({ className }: { className?: string }) {
  return (
    <Part
      part="editor"
      as="div"
      className={cx(
        "overflow-hidden bg-surface-base py-2 font-mono text-code text-text",
        className,
      )}
    >
      <Line n={1}>
        <Code part="comment" repeat={false}>
          {"// Paint a swatch from the draft."}
        </Code>
      </Line>
      <Line n={2}>
        <Code part="keyword" repeat={false}>
          import
        </Code>{" "}
        <Code part="punctuation" repeat={false}>
          {"{"}
        </Code>{" "}
        useMemo <Code part="punctuation">{"}"}</Code> <Code part="keyword">from</Code>{" "}
        <Code part="string" repeat={false}>
          {'"react"'}
        </Code>
        <Code part="punctuation">;</Code>
      </Line>
      <Line n={3} />
      <Line n={4}>
        <Code part="keyword">export</Code> <Code part="keyword">function</Code>{" "}
        <Code part="function" repeat={false}>
          Swatch
        </Code>
        <Code part="punctuation">{"({"}</Code> size{" "}
        <Code part="operator" repeat={false}>
          =
        </Code>{" "}
        <Code part="number" repeat={false}>
          12
        </Code>{" "}
        <Code part="punctuation">{"}:"}</Code>{" "}
        <Code part="type" repeat={false}>
          Props
        </Code>
        <Code part="punctuation">{") {"}</Code>
      </Line>
      <Part part="currentLine" as="div" className="flex bg-surface-raised">
        <LineNumber n={5} current />
        <span className="min-w-0 whitespace-pre">
          <Indent first />
          <Code part="keyword">const</Code> ready <Code part="operator">=</Code>{" "}
          <Part part="editorSelection" className="bg-surface-hover">
            size
          </Part>
          <Part
            part="cursor"
            // A wider box than the bar, so a finger can pick it.
            className="relative -me-0.5 inline-block h-[1.2em] w-0.5 translate-y-[0.2em] bg-brand before:absolute before:inset-y-0 before:-inset-x-1.5 before:content-['']"
          />{" "}
          <Code part="operator">{">"}</Code> <Code part="number">0</Code>{" "}
          <Code part="operator">{"&&"}</Code>{" "}
          <Code part="constant" repeat={false}>
            true
          </Code>
          <Code part="punctuation">;</Code>
        </span>
      </Part>
      <Line n={6}>
        <Indent />
        <Code part="keyword">return</Code> <Code part="punctuation">{"<"}</Code>
        <Code part="tag" repeat={false}>
          span
        </Code>{" "}
        <Code part="attribute" repeat={false}>
          className
        </Code>
        <Code part="operator">=</Code>
        <Code part="string">{'"swatch"'}</Code> <Code part="punctuation">{"/>;"}</Code>
      </Line>
      <Line n={7}>
        <Code part="punctuation">{"}"}</Code>
      </Line>
    </Part>
  );
}

/** `var(name, fallback)`, or the variable alone without a fallback. */
function cssVar(name: string, fallback: string | null): string {
  return fallback === null ? `var(${name})` : `var(${name}, ${fallback})`;
}

function withUnit(value: number | null, unit: string): string | null {
  return value === null ? null : `${String(value)}${unit}`;
}

/**
 * Terminal text in the draft's terminal face. Each value reads a compiled
 * variable. The fallback is what the terminal on this device draws while
 * nothing sets the value, see `unsetFont`, so the size follows the
 * window's width as the terminal's does.
 */
function terminalText(): { text: CSSProperties; bold: CSSProperties } {
  const unset = unsetFont("terminal");
  return {
    text: {
      fontFamily: "var(--ui-font-terminal)",
      fontSize: cssVar("--ui-font-terminal-size", withUnit(unset.size, "px")),
      fontWeight: cssVar("--ui-font-terminal-weight", withUnit(unset.weight, "")),
      lineHeight: cssVar("--ui-font-terminal-leading", withUnit(unset.lineHeight, "")),
      letterSpacing: cssVar("--ui-font-terminal-tracking", withUnit(unset.letterSpacing, "em")),
    },
    bold: {
      fontWeight: cssVar("--ui-font-terminal-bold-weight", withUnit(unset.boldWeight, "")),
    },
  };
}

/** `ls -l` output: mode, size, name, and the color the name takes. */
const LISTING: { mode: string; size: string; name: string; color: AnsiColor; bold?: boolean }[] = [
  { mode: "drwxr-xr-x", size: "4096", name: "docs/", color: "blue", bold: true },
  { mode: "-rwxr-xr-x", size: "1203", name: "build.sh", color: "green", bold: true },
  { mode: "lrwxrwxrwx", size: "12", name: "latest -> v2", color: "cyan", bold: true },
  { mode: "prw-r--r--", size: "0", name: "events|", color: "yellow" },
  { mode: "srwxr-xr-x", size: "0", name: "tmux.sock", color: "magenta", bold: true },
  { mode: "-rw-r--r--", size: "880", name: "core.dump", color: "red" },
  { mode: "-rw-r--r--", size: "516", name: "notes.md", color: "white" },
];

type AnsiColor = (typeof ANSI_KEYS)[number];

/** Text in one ANSI color. Only the compile's own hex reaches the style. */
function Ansi({
  terminal,
  color,
  bold,
  children,
}: {
  terminal: TerminalTheme;
  color: AnsiColor;
  bold?: boolean;
  children: ReactNode;
}) {
  return (
    <Part
      part={ansiPart(color)}
      repeat
      style={{ color: terminal[color], ...(bold ? terminalText().bold : {}) }}
    >
      {children}
    </Part>
  );
}

/**
 * The terminal, drawn from the compiled terminal palette: a prompt, `ls`
 * output, all 16 ANSI colors, a selection and the cursor.
 */
export function SceneTerminal({
  terminal,
  rows = "full",
  className,
}: {
  terminal: TerminalTheme;
  /** `short` lists fewer files, for the phone. */
  rows?: "full" | "short";
  className?: string;
}) {
  const listing = rows === "short" ? LISTING.slice(0, 4) : LISTING;
  return (
    <Part
      part="terminal"
      as="div"
      className={cx("overflow-hidden px-3 py-2 whitespace-pre", className)}
      style={{
        backgroundColor: terminal.background,
        color: terminal.foreground,
        ...terminalText().text,
      }}
    >
      <div>
        <Ansi terminal={terminal} color="blue" bold>
          ~/src/tmuxde
        </Ansi>{" "}
        <Ansi terminal={terminal} color="magenta">
          main
        </Ansi>{" "}
        <Ansi terminal={terminal} color="green" bold>
          ❯
        </Ansi>{" "}
        ls -l
      </div>
      {listing.map((entry) => (
        <div key={entry.name}>
          <Ansi terminal={terminal} color="brightBlack">
            {entry.mode}
          </Ansi>{" "}
          <Ansi terminal={terminal} color="yellow">
            tmux
          </Ansi>{" "}
          {entry.size.padStart(5)}{" "}
          <Ansi terminal={terminal} color={entry.color} bold={entry.bold}>
            {entry.name}
          </Ansi>
        </div>
      ))}
      <div className="my-1 flex flex-col gap-1">
        {[ANSI_KEYS.slice(0, 8), ANSI_KEYS.slice(8)].map((row) => (
          <div key={row[0]} className="flex gap-1">
            {row.map((key) => (
              <Part
                key={key}
                part={ansiPart(key)}
                className="block h-3.5 w-6 rounded-sm"
                style={{ backgroundColor: terminal[key] }}
              />
            ))}
          </div>
        ))}
      </div>
      <div>
        <Ansi terminal={terminal} color="green" bold>
          ❯
        </Ansi>{" "}
        git status{" "}
        <Part
          part="terminalSelection"
          style={{
            backgroundColor: terminal.selectionBackground,
            color: terminal.selectionForeground ?? terminal.foreground,
          }}
        >
          --short
        </Part>
        <Ansi terminal={terminal} color="brightRed">
          {" "}
          M
        </Ansi>
        <Ansi terminal={terminal} color="brightGreen">
          {" "}
          A
        </Ansi>
        <Ansi terminal={terminal} color="brightYellow">
          {" "}
          ?
        </Ansi>
        <Ansi terminal={terminal} color="brightBlue">
          {" "}
          R
        </Ansi>
        <Ansi terminal={terminal} color="brightMagenta">
          {" "}
          U
        </Ansi>
        <Ansi terminal={terminal} color="brightCyan">
          {" "}
          C
        </Ansi>
        <Ansi terminal={terminal} color="brightWhite">
          {" "}
          D
        </Ansi>
        <Ansi terminal={terminal} color="black">
          {" "}
          !
        </Ansi>{" "}
        <Part
          part="terminalCursor"
          style={{ backgroundColor: terminal.cursor, color: terminal.cursorAccent }}
        >
          _
        </Part>
      </div>
    </Part>
  );
}

/** The command line under a terminal: prompt, a flag and a path. */
export function SceneCommandLine() {
  return (
    <Part
      part="commandLine"
      as="div"
      className="flex h-control min-w-0 items-center gap-2 overflow-hidden rounded-control border border-line-control bg-surface-sunken px-2.5 font-mono text-code whitespace-pre text-text"
    >
      <Part part="prompt" className="text-term-prompt">
        ❯
      </Part>
      <span>
        git log{" "}
        <Part part="flag" className="text-term-flag">
          --oneline
        </Part>{" "}
        <Part part="path" className="text-term-path">
          src/theme
        </Part>
      </span>
    </Part>
  );
}

function DiffGutter({ old, now, first = false }: { old?: number; now?: number; first?: boolean }) {
  return (
    <Part
      part="diffGutter"
      repeat={!first}
      className="flex shrink-0 border-e bg-surface-sunken text-text-muted tabular-nums select-none"
    >
      <span className="w-[4ch] pe-2 text-end">{old ?? ""}</span>
      <span className="w-[4ch] pe-2 text-end">{now ?? ""}</span>
    </Part>
  );
}

/** A diff list: hunk header, context, removed and added lines with highlights. */
export function SceneDiff({ className }: { className?: string }) {
  return (
    <Part
      part="diff"
      as="div"
      className={cx(
        "overflow-hidden rounded-panel border bg-surface-base font-mono text-code whitespace-pre text-text",
        className,
      )}
    >
      <Part part="hunk" as="div" className="flex bg-surface-panel text-term-path">
        <DiffGutter first />
        <span className="min-w-0 ps-2">@@ -12,4 +12,5 @@ paint</span>
      </Part>
      <div className="flex">
        <DiffGutter old={12} now={12} />
        <span className="min-w-0 ps-2">{"  const theme = draft();"}</span>
      </div>
      <Part part="removedLine" as="div" className="flex bg-diff-removed-line text-term-removed">
        <DiffGutter old={13} />
        <span className="min-w-0 ps-2">
          {"- return "}
          <Part part="removedText" className="rounded-sm bg-diff-removed-text/30">
            old
          </Part>
          (theme);
        </span>
      </Part>
      <Part part="addedLine" as="div" className="flex bg-diff-added-line text-term-added">
        <DiffGutter now={13} />
        <span className="min-w-0 ps-2">
          {"+ return "}
          <Part part="addedText" className="rounded-sm bg-diff-added-text/30">
            paint
          </Part>
          (theme, size);
        </span>
      </Part>
      <Part part="addedLine" as="div" repeat className="flex bg-diff-added-line text-term-added">
        <DiffGutter now={14} />
        <span className="min-w-0 ps-2">{"+ // Cached per draft."}</span>
      </Part>
      <div className="flex">
        <DiffGutter old={14} now={15} />
        <span className="min-w-0 ps-2">{"}"}</span>
      </div>
    </Part>
  );
}

const LANE_PARTS = ["lane1", "lane2", "lane3", "lane4", "lane5", "lane6"] as const;

/** Static class names, so the build keeps them. */
const LANE_FILL = [
  "bg-graph-lane-1",
  "bg-graph-lane-2",
  "bg-graph-lane-3",
  "bg-graph-lane-4",
  "bg-graph-lane-5",
  "bg-graph-lane-6",
] as const;

const COMMITS = [
  { message: "Merge the theme builder", hash: "3087465", time: "now" },
  { message: "Add the preview scene", hash: "39aa898", time: "1h" },
  { message: "Fix contrast of hints", hash: "7daabcf", time: "3h" },
  { message: "Bundle more fonts", hash: "609a6ce", time: "1d" },
  { message: "Follow the app theme", hash: "7601256", time: "2d" },
  { message: "Start the theme engine", hash: "1f0c2aa", time: "4d" },
];

/** Width of one lane column. */
const LANE_WIDTH = 0.875;

/** A Git graph with all six lanes, one commit on each. */
export function SceneGraph({ className }: { className?: string }) {
  const row = "var(--ui-row, 1.75rem)";
  return (
    <Part
      part="graph"
      as="div"
      className={cx(
        "relative overflow-hidden rounded-panel border bg-surface-base py-1 font-chrome text-ui-md text-text",
        className,
      )}
    >
      <div className="absolute inset-y-1 start-2">
        {LANE_PARTS.map((part, lane) => (
          <Part
            key={part}
            part={part}
            as="div"
            className="absolute inset-y-0 flex justify-center"
            style={{
              left: `${String(lane * LANE_WIDTH)}rem`,
              width: `${String(LANE_WIDTH)}rem`,
            }}
          >
            <span
              className={cx("absolute w-0.5", LANE_FILL[lane])}
              style={
                lane === 0
                  ? { top: `calc(${row} / 2)`, bottom: 0 }
                  : { top: 0, height: `calc(${row} * ${String(lane)} + ${row} / 2)` }
              }
            />
            <span
              className={cx(
                "absolute size-2.5 rounded-full border-2 border-surface-base",
                LANE_FILL[lane],
              )}
              style={{ top: `calc(${row} * ${String(lane)} + ${row} / 2 - 0.3125rem)` }}
            />
          </Part>
        ))}
      </div>
      {COMMITS.map((commit, index) => (
        <div
          key={commit.hash}
          className="flex h-row items-center gap-2 pe-3"
          style={{ paddingInlineStart: `${String(6 * LANE_WIDTH + 1)}rem` }}
        >
          <span className="min-w-0 flex-1 truncate">{commit.message}</span>
          {index === 0 && (
            <Part
              part="branch"
              className="shrink-0 rounded bg-brand-subtle px-1.5 text-ui-xs font-medium text-brand"
            >
              main
            </Part>
          )}
          <Part
            part="commitDetail"
            repeat={index > 0}
            className="shrink-0 font-mono text-ui-sm text-text-subtle"
          >
            {commit.hash} {commit.time}
          </Part>
        </div>
      ))}
    </Part>
  );
}
