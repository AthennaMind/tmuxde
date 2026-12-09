# TmuxDE themes

A theme sets the look of the whole IDE. It covers app colors, the terminal palette, the code editor, file and diff views, the commit graph, Markdown and Mermaid. It can also name its colors in a palette, set fonts per surface, density, corners, border and focus widths, UI scale and shadows. The desktop app window and the phone status bar follow it.

Each device picks its own mode and themes. Themes themselves live in one file on the server, so every device sees the same library. The default look is tmuxde Dark and tmuxde Light, the same as before themes existed.

## Where to change it

- **Settings > Theming.** Mode, color themes, terminal colors, devices, text, motion and theme files. On a phone, open the Settings tab, then Theming.
- **Command palette.** Press Ctrl/Cmd+K. **Color theme…** lists the themes of the scheme on screen. Moving the highlight previews a theme, Enter keeps it and Escape restores the one before. **Customize color theme** opens the editor on the active theme. **Theming settings** opens the tab. **Light theme**, **Dark theme** and **System theme** set the mode.
- **`themes.json`.** The server keeps it in `TMUXDE_CONFIG_DIR`, default `~/.config/tmuxde`, beside `settings.json` and `keybindings.json`. Edit it by hand, or export, import and reset it from Settings.

The palette commands are `theme.selectColorTheme`, `theme.customize` and `settings.openTheming`. They have no default keys. Bind them in keybindings if you want one.

## Theming tab

| Section | What it holds |
| --- | --- |
| Appearance | **Mode**: Light, Dark or System. **Color theme**: a gallery of cards, each a small mock of the IDE in that theme. With System you get two rows, **Dark theme** and **Light theme**. **Terminal theme**: Match app, the named palettes and themes with terminal colors of their own |
| Devices | This device's name, the choice of every other device and **Make default for new devices**, see [Devices](#devices) |
| Text | Terminal font, size and weight. File and diff text size and weight |
| Motion | **Reduce motion**: System, On or Off. On turns animations off |
| Theme files | **Import theme**, **Export themes** and **Import terminal colors** |

Built in themes come first in the gallery, then yours with a **Yours** badge. A card with problems or failing contrast pairs carries a **Warnings** badge.

Mode, the chosen themes, the terminal palette, font sizes and reduce motion are kept per device. Fonts and weights in Text follow the theme until you pick your own. Each such row says **From theme** or **Custom**, and **Reset to theme** drops your pick.

Settings > General > Settings files also has a Themes row with Export, Import and **Reset themes**.

## Theme editor

**Customize** sits on the chosen built in card. It makes your own copy that extends that theme, named after it, such as "Nord custom". Your own themes have **Edit** instead. The editor opens inside the Theming tab. A phone shows it alone at full height, with Back.

| Section | What it does |
| --- | --- |
| Theme | Live preview card, name, scheme and **Based on**, the theme this one extends |
| Problems | Errors and warnings in the draft. Errors stop Save, warnings do not |
| Quick colors | Background, foreground and accent seeds, with two contrast hints. Enough for most themes |
| Contrast | Failing contrast pairs with their ratios. **Show all pairs** lists every pair. **Go to** jumps to the token |
| Tokens | Every color token by group. Each row shows the inherited value until you set one, and resets to it |
| Terminal | The 22 terminal colors over a live prompt, and **Import terminal colors** |
| Fonts | Interface, reading, code and terminal font with an availability check. Code and terminal weight |
| Layout | Density, corners, border and focus widths and UI scale |
| Shadows | Ambient and float shadows as layers |
| Advanced | **Show Monaco options**: editor color ids and token rules |
| JSON | **Edit JSON**: the theme as text. Apply takes it once it is valid |

The header holds Discard, Save and a menu with Duplicate, Export, Copy JSON and Delete.

Edits preview live on this device. Save writes `themes.json`. Discard, or leaving the editor without saving, restores the saved theme. Leaving asks first. A draft survives a reload in this browser until you save or drop it. The Theming tab offers it back.

A new theme takes its id from its name until you save it. After that the id stays when you rename it, since devices refer to the theme by id.

If the same theme is saved in another browser while you edit, a draft without changes of its own moves to the new version. A draft with its own changes shows a notice, and Save asks **Replace the newer version?** first.

## `themes.json`

The file is a JSON object with two optional keys. `themes` is a list of your themes. `devices` holds the choice of each device. An empty file is `{}`.

```json
{
  "themes": [
    {
      "id": "deepSea",
      "name": "Deep Sea",
      "scheme": "dark",
      "extends": "tmuxdeDark",
      "palette": { "bg": "#0b1220", "fg": "#d6deeb", "accent": "#5ec8ff", "purple": "#c792ea" },
      "seeds": { "background": "$bg", "foreground": "$fg", "accent": "$accent" },
      "colors": {
        "surface.panel": "#111a2b",
        "syntax.keyword": "$purple",
        "graph.lane1": "$accent",
        "brand.subtle": "$accent/15"
      },
      "terminal": { "background": "$bg", "foreground": "$fg", "red": "#ff6b6b" },
      "fonts": {
        "code": { "family": "\"IBM Plex Mono\", monospace", "weight": 500, "lineHeight": 1.6 },
        "terminal": { "family": "\"Cascadia Code\", monospace", "weight": 500, "boldWeight": 800 }
      },
      "layout": { "density": "comfortable", "radius": 1.6, "uiScale": 1.05 }
    }
  ],
  "devices": {
    "3f9a0c1d2e4b5a69": {
      "name": "Safari on macOS",
      "mode": "system",
      "darkTheme": "deepSea",
      "lightTheme": "tmuxdeLight",
      "terminalTheme": "tmuxde",
      "updatedAt": "2026-12-08T21:00:00.000Z"
    }
  }
}
```

A theme lists only what differs from the theme it extends. `id`, `name` and `scheme` are required. Every other block is optional.

| Field | Meaning |
| --- | --- |
| `id` | Stable name. Settings and devices refer to it |
| `name` | Name shown in the gallery and the palette |
| `scheme` | `dark` or `light`. A theme shows only in its own scheme |
| `extends` | Parent theme id. Everything left unset comes from it |
| `pair` | Id of the theme of the other scheme that goes with this one, see [Pairs](#pairs) |
| `palette` | Named colors. Other colors can refer to them, see [Palette](#palette) |
| `seeds` | `background`, `foreground` and `accent`. The engine derives surfaces, lines, text and brand from them |
| `colors` | Token keys to colors, see [Tokens](#tokens) |
| `terminal` | Terminal palette, see [Terminal colors](#terminal-colors) |
| `monaco` | Editor overrides, see [Monaco overrides](#monaco-overrides) |
| `fonts` | Fonts per surface, see [Fonts](#fonts) |
| `layout` | Density, corners, border and focus widths and UI scale, see [Layout](#layout) |
| `shadows` | Ambient and float shadows, see [Shadows](#shadows) |

The devices map is keyed by a random device id. Each entry holds the device's `name`, `mode`, `darkTheme`, `lightTheme`, optional `terminalTheme` and `updatedAt`. The app writes these entries. You rarely need to touch them.

### Limits

The server refuses a file that breaks any of these rules. Every object is strict, so an unknown field is an error.

| What | Limit |
| --- | --- |
| Whole file | 256 KiB |
| Themes | At most 64 |
| Devices | At most 32 entries. Keys are 16 lower case hex characters |
| Theme id | `^[a-z][a-zA-Z0-9]{0,47}$`: a lower case letter, then letters and digits, 48 characters at most. Unique in the file. `extends`, `darkTheme` and `lightTheme` use the same pattern |
| Names | Theme and device names are 1 to 64 characters |
| String values | At most 128 bytes of UTF-8. Font lists at most 256 bytes |
| `palette` | At most 32 colors. Keys are a lower case letter, then letters and digits, 32 characters at most, such as `bg` or `accent2` |
| `colors` | At most 200 keys. Keys at most 128 characters, dotted lower camel case such as `surface.panel` |
| `monaco.colors` | At most 300 keys. Keys at most 128 characters, such as `editor.lineHighlightBackground` |
| `monaco.rules` | At most 200 rules |
| Shadows | At most 4 layers each |
| Font features | At most 16 per surface |
| `terminalTheme` | 1 to 64 letters and digits |
| `updatedAt` | RFC 3339 time, at most 40 characters |

No string value may contain `;`, `{`, `}`, `<`, `>`, a backslash or `url(` in any case.

The server checks structure only. The browser checks colors and fonts when it applies a theme. A bad value falls back to the inherited one and shows as a problem in the editor. An unknown token key in `colors` passes the server. The browser warns about it, skips it and keeps it in the file. A theme with the id of a built in theme also passes the server, and the browser ignores it.

[PROTOCOL.md](../ui/src/protocol/PROTOCOL.md#themes-document) holds the exact rules both sides apply.

### Colors

A color is one of these forms:

- `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`
- `rgb()`, `rgba()`, `hsl()` or `hsla()`, with commas or spaces and an optional `/ alpha`
- `oklch()` or `oklab()`
- `transparent`

Named colors other than `transparent`, `var()`, `calc()` and every other CSS function are refused.

Any color in `seeds`, `colors`, `terminal`, `monaco` and `shadows` can also be a palette reference, see [Palette](#palette).

### Palette

`palette` names the colors of a theme. Every other color can then point at one:

- `$accent` takes the palette color `accent`.
- `$accent/40` takes it at 40 percent of its alpha. The number is a whole percent from 0 to 100.

The palette merges along the `extends` chain, and the child's colors win. A parent's references read the merged palette too. So a theme that extends a palette driven theme and changes only `bg` repaints everything its parent drew with `$bg`.

A palette value is a color, never another reference. A reference to a missing key, or to a palette value that does not parse, keeps the inherited value and shows a problem. The server stores references as plain text.

A theme built around a palette uses these keys, so tools and the default role map can read it: `bg`, `bgAlt`, `surface`, `raised`, `line`, `lineStrong`, `text`, `textMuted`, `textFaint`, `accent`, `red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple` and `pink`. Other keys are fine too.

### Pairs

`pair` links a dark theme and a light theme that go together, such as tmuxde Dark and tmuxde Light. A pair counts only when both themes name each other and their schemes differ. A one sided pair, a pair of the same scheme or a missing theme is a warning. A duplicate drops `pair`, since the other theme still names the original.

### Editing by hand

Browsers read the file when they connect. Reload open pages after a hand edit.

A hand edit can break a rule. The server still serves the file, and the browser ignores each broken part on its own: an unknown top level field, a theme without a valid id, name or scheme, an invalid block or field of a theme, a duplicate id, themes past 64 and invalid device entries. The rest applies. The Theming tab then lists those parts at the top. While they remain, this device does not share its choice. A theme save, delete or import asks before it writes the file without them.

### Import and export

**Export themes** saves the whole file. The editor menu exports one theme or copies its JSON.

**Import theme** takes a whole `themes.json`, one theme object or a list of themes. It merges themes by id and replaces a theme with the same id. It leaves device choices out. You confirm first. **Reset themes** empties the file.

## How a theme resolves

1. **Device choice.** Mode, dark theme, light theme and terminal palette are device settings. This device's value wins. Then the value in `settings.json`, the default for new devices. Then the built in default: mode Dark, `tmuxdeDark`, `tmuxdeLight` and terminal palette `tmuxde`.
2. **Scheme.** Mode Light or Dark is the scheme. System follows the device. The scheme picks the dark or the light theme.
3. **Fallback.** An unknown id, an ignored theme or a theme of the other scheme falls back to tmuxde Dark or tmuxde Light, with a warning in the Theming tab.
4. **Chain.** Palette references resolve first, against the palette merged along the chain. Then, most specific first: the theme's own `colors`, then what its `seeds` derive, then its parent the same way, then the base tokens of tmuxde. A theme extends at most 4 levels deep. A loop or a missing parent is cut with a problem. Fonts, layout, shadows, terminal and Monaco blocks merge key by key along the same chain. Fonts merge field by field within each surface.
5. **Fonts.** Your own terminal font, terminal font size, terminal weight and file and diff weight in Settings win over the theme. Without them the theme's value applies, then the default. The File and diff text size setting scales the theme's code size.
6. **Terminal palette.** See [Terminal colors](#terminal-colors).

Seeds work like this:

- `background` sets `surface.base` and steps the other surfaces from it.
- `background` and `foreground` set the line and text ramp between them. Muted, subtle and faint text then move until they reach their contrast floor.
- `accent` becomes `brand.fill`. `brand` moves its lightness until it reads at about 4.85:1 on every reading surface, a little over the 4.5:1 floor. `brand.contrast` picks whichever side reads better on it.
- Signals keep their values. They carry meaning and need their own contrast.

A seed changes only the groups it feeds. An accent alone leaves surfaces and text as the parent has them.

The tmuxde themes compile to nothing. They are the base tokens. A theme writes only what differs, so a broken or empty theme never breaks the app.

## Devices

Each browser is a device. It gets a random id and a name such as "Safari on iPhone". The id names no person and no machine.

When this device's mode, themes or terminal palette change, the app writes its entry to `themes.json` after about a second. A device that still uses what new devices get, under its default name, writes no entry. Once a device has an entry, the entry stays current. With more than 32 entries, the oldest entry goes. Forget this device in Settings gives the browser a new id next time. Its old entry stays until it is the oldest.

The Devices section on the Theming tab shows:

- **This device**: its name. Rename it here. Other devices list your choice under this name.
- **Other devices**: each with small swatches, its mode, themes and the time of its last change. **Use on this device** copies that device's mode, dark theme, light theme and terminal palette into this device's settings. **Remove** deletes that device's entry after a confirm. The device comes back if it opens TmuxDE again with its own theme or name.
- **Make default for new devices**: writes this device's choice into `settings.json` as `appearance.theme`, `appearance.darkTheme`, `appearance.lightTheme` and `terminal.theme`. Devices that never chose use it. Devices with their own choice keep it.

## Tokens

A token is one named color the app paints with. Theme files use the key. The CSS variable is internal and can change between releases, so never rely on it. Built in themes, the editor and this table use the same list, from `ui/src/features/theming/tokenRegistry.ts`.

| Key | CSS variable | Group | Paints |
| --- | --- | --- | --- |
| `surface.base` | `--surface-base` | Surfaces | Page background behind every view. |
| `surface.raised` | `--surface-raised` | Surfaces | Cards and secondary buttons. |
| `surface.panel` | `--surface-panel` | Surfaces | Menus, panels and hunk headers. |
| `surface.sunken` | `--surface-sunken` | Surfaces | Fields, code and gutters. |
| `surface.inverse` | `--surface-inverse` | Surfaces | A fill that flips the scheme. |
| `surface.hover` | `--surface-hover` | Surfaces | Fill of a hovered, focused or selected row. |
| `line.subtle` | `--line-subtle` | Lines | Faint dividers inside a panel. |
| `line` | `--line` | Lines | Default borders and dividers. |
| `line.strong` | `--line-strong` | Lines | Borders of panels and overlays. |
| `line.control` | `--line-control` | Lines | Border of fields, selects and secondary buttons. Raise it to reach 3:1. |
| `text.strong` | `--text-strong` | Text | Headings and emphasis. |
| `text` | `--text` | Text | Body text. |
| `text.muted` | `--text-muted` | Text | Secondary labels and icons. |
| `text.subtle` | `--text-subtle` | Text | Hints and timestamps. Needs 3:1. |
| `text.faint` | `--text-faint` | Text | Placeholders and disabled labels. Needs 3:1. |
| `text.inverse` | `--text-inverse` | Text | Text on inverse and failed fills. |
| `brand` | `--brand` | Brand | Links, active marks and the primary button. Needs 4.5:1 as text. |
| `brand.hover` | `--brand-hover` | Brand | Primary button on hover. |
| `brand.contrast` | `--brand-contrast` | Brand | Text on a brand fill. |
| `brand.subtle` | `--brand-subtle` | Brand | Quiet brand tint behind items. |
| `brand.fill` | `--brand-fill` | Brand | Bright brand used only as a background. |
| `signal.done` | `--signal-done` | Signals | Success, finished work and added counts. |
| `signal.blocked` | `--signal-blocked` | Signals | Waiting and warning states. |
| `signal.stalled` | `--signal-stalled` | Signals | Idle and informational states. |
| `signal.failed` | `--signal-failed` | Signals | Errors and destructive actions. |
| `signal.agent` | `--signal-agent` | Signals | Agent activity. |
| `signal.done.surface` | `--signal-done-surface` | Signals | Tint behind done text in banners and badges. |
| `signal.blocked.surface` | `--signal-blocked-surface` | Signals | Tint behind blocked text in banners and badges. |
| `signal.stalled.surface` | `--signal-stalled-surface` | Signals | Tint behind stalled text in banners and badges. |
| `signal.failed.surface` | `--signal-failed-surface` | Signals | Tint behind failed text in banners and badges. |
| `signal.agent.surface` | `--signal-agent-surface` | Signals | Tint behind agent text in banners and badges. |
| `focus.ring` | `--focus-ring` | Interaction | Keyboard focus outline. |
| `selection.background` | `--selection-background` | Interaction | Background of selected text. |
| `selection.foreground` | `--selection-foreground` | Interaction | Color of selected text. |
| `scrollbar.thumb` | `--scrollbar-thumb` | Interaction | Scrollbar thumb. |
| `scrollbar.thumbHover` | `--scrollbar-thumb-hover` | Interaction | Scrollbar thumb under the pointer. |
| `syntax.prompt` | `--term-prompt` | Syntax | Shell prompt marks. |
| `syntax.path` | `--term-path` | Syntax | Paths, names, entities and headings. |
| `syntax.value` | `--term-value` | Syntax | Strings and literal values. |
| `syntax.comment` | `--term-comment` | Syntax | Comments. Needs 3:1. |
| `syntax.keyword` | `--term-keyword` | Syntax | Keywords and storage words. |
| `syntax.flag` | `--term-flag` | Syntax | Command line flags. |
| `syntax.added` | `--term-added` | Syntax | Added lines, markers and counts. |
| `syntax.removed` | `--term-removed` | Syntax | Removed lines, markers and counts. |
| `syntax.function` | `--term-function` | Syntax | Function names. Follows path until set. |
| `syntax.type` | `--term-type` | Syntax | Types and classes. Follows path until set. |
| `syntax.number` | `--term-number` | Syntax | Numbers. Follows value until set. |
| `syntax.constant` | `--term-constant` | Syntax | Language constants and escapes. Follows value until set. |
| `syntax.tag` | `--term-tag` | Syntax | Markup tags and components. Follows path until set. |
| `syntax.attribute` | `--term-attribute` | Syntax | Attributes and property names. Follows path until set. |
| `syntax.operator` | `--term-operator` | Syntax | Operators. Follows keyword until set. |
| `syntax.punctuation` | `--term-punctuation` | Syntax | Delimiters in the editor. Follows text until set. |
| `diff.addedLine` | `--diff-added-line` | Diff | Background of an added line in diff lists. |
| `diff.removedLine` | `--diff-removed-line` | Diff | Background of a removed line in diff lists. |
| `diff.addedText` | `--diff-added-text` | Diff | Inserted text in the editor diff. Drawn translucent, fainter on whole lines. |
| `diff.removedText` | `--diff-removed-text` | Diff | Removed text in the editor diff. Drawn translucent, fainter on whole lines. |
| `graph.lane1` | `--graph-lane-1` | Graph | A graph lane. |
| `graph.lane2` | `--graph-lane-2` | Graph | A graph lane. |
| `graph.lane3` | `--graph-lane-3` | Graph | A graph lane. |
| `graph.lane4` | `--graph-lane-4` | Graph | A graph lane. |
| `graph.lane5` | `--graph-lane-5` | Graph | A graph lane. |
| `graph.lane6` | `--graph-lane-6` | Graph | A graph lane. |
| `shadow.ambient` | `--shadow-ambient` | Elevation | Soft shadow under cards. |
| `shadow.float` | `--shadow-float` | Elevation | Deep shadow under menus and dialogs. |

The two Elevation tokens are shadows. Set them under `shadows`, not `colors`.

Syntax colors paint the file viewer, diffs, file icons and the code editor. Mermaid diagrams in Markdown follow the theme too.

## Contrast

The app measures 109 contrast pairs with the WCAG 2 ratio:

- Strong, body and muted text, brand, brand hover and the five signals at 4.5:1 on each reading surface: `surface.base`, `raised`, `panel` and `sunken`.
- Subtle text, faint text and the focus ring at 3:1 on the same surfaces.
- Text on fills at 4.5:1: brand contrast on brand, inverse text on the inverse surface and on failed, strong text on hover, the base surface on done, blocked and stalled, selected text on its selection, and added and removed syntax on their diff lines.
- Each signal at 4.5:1 on its own surface tint.
- The hover fill at 1.2:1 on the panel and 1.1:1 on the other reading surfaces, so a focused row stays visible.
- Every syntax role at 4.5:1 on `surface.base` and `surface.sunken`. Comments need 3:1.
- Each graph lane at 3:1 on `surface.base`.

The **Contrast** section of the editor lists the failing pairs, the furthest under their floor first. **Show all pairs** adds the passing ones. **Go to** jumps to the text or mark token of a pair. Failing pairs warn but never block Save. A gallery card of your own theme shows a warning badge while it fails pairs or has problems.

Every built in theme passes every pair. A test checks them.

## Terminal colors

The `terminal` block takes these 22 keys:

- `foreground`, `background`, `cursor`, `cursorAccent`, `selectionBackground`, `selectionForeground`
- `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`
- `brightBlack`, `brightRed`, `brightGreen`, `brightYellow`, `brightBlue`, `brightMagenta`, `brightCyan`, `brightWhite`

A key the theme leaves out comes from its parent. With no parent value, the key follows the theme's tokens: foreground from `text`, background from `surface.base`, cursor from `brand`, selection from the selection tokens, red, green, yellow, magenta and cyan from the signals, and fixed values for blue and most bright colors. The tmuxde themes pass on no fixed palette, so a theme that extends tmuxde gets a palette that matches its own colors. A theme that extends Nord gets the Nord palette.

The **Terminal theme** setting, `terminal.theme`, picks the palette per device:

- `tmuxde`, shown as **Match app**, uses the app theme's palette in the scheme on screen.
- A named palette: `tmuxdeDark`, `tmuxdeLight`, `dracula`, `solarizedDark`, `oneDark`, `tokyoNight`, `catppuccin`, `nord`, `gruvbox`, `monokai`, `highContrastDark` or `solarizedLight`.
- A theme id. That theme's palette applies, in that theme's own scheme. The grid lists themes with a terminal block of their own.

An unknown value falls back to Match app. Named palettes win over a theme with the same id, so the editor never gives a new theme such an id. The terminal still raises text below 4.5:1 against its background, whatever the palette.

## Monaco overrides

Monaco is the code editor. Its colors and token rules come from the theme's tokens. The optional `monaco` block applies after them. It is advanced. The editor hides it behind **Show Monaco options**, and no built in theme uses it.

```json
"monaco": {
  "colors": { "editor.lineHighlightBackground": "#14203a" },
  "rules": [{ "token": "comment", "foreground": "#637777", "fontStyle": "italic" }]
}
```

- `colors` maps Monaco color ids to colors. They replace the derived values. Monaco ignores ids it does not know.
- `rules` are `{ token, foreground?, background?, fontStyle? }`. They come after the derived rules. A child's rule for a token replaces its parent's. `token` is letters, digits, dots and hyphens. Empty is the default rule. `fontStyle` is empty or words from `italic`, `bold`, `underline` and `strikethrough`, joined by one space.

## Fonts

`fonts` has one object per surface. Each field is optional, and an unset field keeps the default.

| Surface | Sets | Fields |
| --- | --- | --- |
| `chrome` | Interface font: titles, labels, buttons, tabs and the sidebar | `family`, `weight`, `letterSpacing`, `ligatures`, `features` |
| `sans` | Reading font: body text, help text and other prose | `family`, `weight`, `letterSpacing`, `ligatures`, `features` |
| `code` | Files, diffs and the code editor | `family`, `weight`, `size`, `lineHeight`, `letterSpacing`, `ligatures`, `features` |
| `terminal` | Terminal text | `family`, `weight`, `boldWeight`, `size`, `lineHeight`, `letterSpacing` |

| Field | Values | Default |
| --- | --- | --- |
| `family` | A font list, see below | Chrome: the code font. Sans: IBM Plex Sans. Code and terminal: Cascadia Code, then IBM Plex Mono |
| `weight` | 100 to 900 in steps of 100 | Chrome: as the element sets it. Sans: 400. Code and terminal: 600 |
| `boldWeight` | 100 to 900 in steps of 100 | 700 |
| `size` | 9 to 28, in px | Code: 12px on a phone, 13px in desktop file tabs, 14px in the editor. Terminal: the Terminal font size setting |
| `lineHeight` | 1 to 2, a multiple of the size | Code: 1.667 on a phone, 1.6 in desktop file tabs, the editor's own. Terminal: 1.15 |
| `letterSpacing` | -0.05 to 0.2, in em | Sans: -0.003. Others: 0 |
| `ligatures` | `true` or `false` | Chrome: off. Sans and code: as the font draws them. The editor: on |
| `features` | At most 16 OpenType features | Sans: `cv02`, `cv03`, `cv04`, `ss01`. Code elements: `zero`, `ss01` |

A font list is written as CSS writes it, such as `"IBM Plex Mono", monospace`. At most 12 families. Each name is quoted, or plain words, or a generic family such as `monospace` or `system-ui`.

A feature is a four character OpenType tag in lower case letters and digits, such as `ss01`, `zero` or `cv02`. `=N` picks a variant from 0 to 99, such as `cv02=3`. `=0` turns a feature off. The same tag twice keeps the last one. A theme's list replaces its parent's, and an empty list turns off the default features too.

The terminal takes whole pixels. It rounds the size and turns letter spacing into whole pixels at the size in use.

TmuxDE bundles these faces, so they work on every device:

- Cascadia Code, every weight from 200 to 700, with italics
- IBM Plex Mono, 400, 500 and 600
- IBM Plex Sans, 400, 500 and 600
- Symbols Nerd Font Mono, for icons in the terminal

Any other font must be installed on the device. The editor checks each name on this device and lists the missing ones. A missing font falls through to the next name in the list, so end the list with a generic family. Devices check their own fonts. A font present on your laptop may be missing on your phone.

Your own terminal font, terminal font size and weights in Settings > Theming > Text win over the theme, see [How a theme resolves](#how-a-theme-resolves).

## Layout

| Key | Values | Effect |
| --- | --- | --- |
| `density` | `compact`, `default`, `comfortable` | Height of rows, controls and header bars. Compact 24, 28 and 40px. Default 28, 32 and 44px. Comfortable 32, 36 and 48px |
| `radius` | 0 to 2, default 1 | Scales the radius of rows, controls and panels. 0 is square. 1 is 6px on controls and 8px on panels. 1.6 is round |
| `borderWidth` | 1 or 2, default 1 | Width of lines and borders, in px |
| `focusWidth` | 1 to 4, default 2 | Width of the keyboard focus outline, in whole px. Thin focus rings in dense rows take half of it, at least 1px |
| `uiScale` | 0.85 to 1.3, default 1 | Size of interface text |

Compact density applies only with a mouse or trackpad. Touch targets stay 44px in every density. Under any UI scale, fields on a phone keep 16px text, so iOS does not zoom into them. The terminal and the code editor keep their own font sizes.

## Shadows

`shadows` has `ambient`, under cards, and `float`, under menus and dialogs. Each is a list of at most 4 layers:

```json
"shadows": {
  "float": [{ "x": 0, "y": 24, "blur": 60, "spread": -24, "color": "#00000080" }]
}
```

`x`, `y` and `spread` are whole numbers from -64 to 64 pixels. `blur` is a whole number from 0 to 128. Every field is required. An empty list draws no shadow.

## Built in themes

| Id | Name | Scheme | Look |
| --- | --- | --- | --- |
| `tmuxdeDark` | tmuxde Dark | dark | The default dark look. Pairs with tmuxde Light |
| `tmuxdeLight` | tmuxde Light | light | The default light look. Pairs with tmuxde Dark |
| `highContrastDark` | High Contrast Dark | dark | Pure black, white text, strong lines and control borders, an orange focus ring. Comfortable density, radius 0, code and terminal weight 600 |
| `tokyoNight` | Tokyo Night | dark | Blue violet night variant with its terminal palette |
| `catppuccinMocha` | Catppuccin Mocha | dark | Soft pastels with mauve accent and rounder corners (radius 1.4), with its terminal palette |
| `nord` | Nord | dark | Arctic blue grey with its terminal palette |
| `solarizedLight` | Solarized Light | light | Warm paper with darker inks for contrast, IBM Plex Mono for code, with its terminal palette |

Built ins have the same shape as your themes, so any of them can be the base of your own. Their ids are taken. A theme in `themes.json` with a built in id is ignored with a problem.

Where an original palette color misses a contrast pair, the theme keeps its hue and changes only its lightness until the pair passes.

## Import terminal colors

**Import terminal colors** reads a color scheme from another terminal. Choose a file or paste its text.

| Format | Reads | Limits |
| --- | --- | --- |
| Windows Terminal | One scheme, a list of schemes or a whole `settings.json` with comments and trailing commas | No cursor text or selected text color, so those come from the theme. A file with several schemes asks which one |
| iTerm2 | `.itermcolors` plist: background, foreground, cursor, cursor text, selection, selected text and Ansi 0 to 15 | Color space keys are ignored, so Display P3 colors can shift a little. Files with (Dark) and (Light) colors give two palettes |
| base16 | YAML with `base00` to `base0F` at the top or under `palette:`, and `scheme:` or `name:` | Other YAML is skipped. Bright colors repeat the normal ones, except bright black (`base03`) and bright white (`base07`), as base16-shell does |

Every import:

- refuses input over 256 KB before parsing,
- parses each color and writes it back as `#rrggbb`, with alpha dropped,
- needs a background and a foreground,
- guesses the scheme from the background,
- cleans the name to the `themes.json` rules,
- lists what it left out.

From the Theming tab, the import makes a new theme that extends tmuxde Dark or tmuxde Light and carries the palette. **Also tint the app** adds seeds from the palette's background, foreground and accent, so the whole app takes on its colors. The theme opens in the editor unsaved. Save keeps it.

In the editor, **Import terminal colors** replaces the terminal colors of the theme you edit.

A `themes.json` or a theme object is refused here. Use **Import theme** under Theme files.

## Desktop app

The desktop app window follows the theme. Its background takes `surface.base`. In Dark or Light mode the macOS title bar and sheets follow the scheme. In System mode they follow macOS. The start page opens in the last theme on the next launch. See [Theme in the desktop app guide](DESKTOP.md#theme).

## Phones and the installed app

- The status bar and the installed app's title bar take the theme's `surface.base`. Light mode on a phone set to dark shows a light bar.
- The app manifest and the offline page stay dark. Browsers read the manifest once, so it cannot follow the theme. The launch screen of an installed app stays dark.
- System mode follows the phone's dark mode setting.
- Touch targets stay 44px in every density, and fields keep 16px text under every UI scale.
- The editor opens at full height with Back. The color picker is the phone's own. The text field beside it takes exact values.
- Each phone is its own device, with its own mode and themes.

## Security

Themes are untrusted input. A theme can come from another person, a file you import or a hand edit on the server. The app parses every value and writes its own output.

- **Colors** go through one parser. Only its output, in `oklch()` or hex form, reaches CSS, the terminal and Monaco. A palette reference is read by its own small grammar and replaced by the parsed palette color.
- **Fonts** are split into family names, and each name is checked and quoted. No `url()`, `local()` or `@font-face` comes from a theme. Only installed and bundled fonts load. Font features are checked tag by tag and written back in our own form. Sizes, weights and spacing are numbers in fixed ranges.
- **Shadows** are numbers and colors, not CSS text.
- **No custom CSS**, images or gradients. Custom CSS would bypass every rule above, so it stays out.
- **The server** refuses `;`, `{`, `}`, `<`, `>`, a backslash and `url(` in every string, as a second line of defense.
- **Imports** parse and rewrite every color. The iTerm2 reader loads no external file or entity.
- **No network.** The engine makes no request. The page's content security policy also blocks remote fonts and images.
- **First paint** uses a copy of the compiled theme in this browser's storage. It is the app's own output, never theme text.

A broken or hostile theme falls back value by value to its parent and reports problems. It never breaks the app.

`themes.json` sits on the server like `settings.json`. The server and every signed in browser can read your themes and device names. Device ids are random and name no person or machine.
