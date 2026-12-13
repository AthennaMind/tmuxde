# TmuxDE themes

A theme sets the look of the whole IDE. It covers app colors, the terminal palette, the code editor, file and diff views, the commit graph, Markdown and Mermaid. It can also name its colors in a palette, set fonts per surface, density, corners, border and focus widths, UI scale and shadows. The desktop app window and the phone status bar follow it.

Each device picks its own mode and themes. Themes themselves live in one file on the server, so every device sees the same library. The default look is tmuxde Dark and tmuxde Light, the same as before themes existed.

## Where to change it

- **Settings > Theming.** Mode, color themes, terminal colors, UI scale, density, devices, text, fonts on this device, motion and theme files. On a phone, open the Settings tab, then Theming.
- **Theme builder.** Make and edit themes with a live preview, see [Theme builder](#theme-builder).
- **Command palette.** Press Ctrl/Cmd+K. **Color theme…** lists the themes of the scheme on screen. Moving the highlight previews a theme, Enter keeps it and Escape restores the one before. **Customize color theme** opens the builder on the theme on screen. **New color theme** opens the builder on a blank theme. **Open theme builder** goes back to the builder as you left it. **Theming settings** opens the tab. **Light theme**, **Dark theme** and **System theme** set the mode.
- **`themes.json`.** The server keeps it in `TMUXDE_CONFIG_DIR`, default `~/.config/tmuxde`, beside `settings.json` and `keybindings.json`. Edit it by hand, or export, import and reset it from Settings.

The palette commands are `theme.selectColorTheme`, `theme.customize`, `theme.new`, `theme.openBuilder` and `settings.openTheming`. They have no default keys. Bind them in keybindings if you want one.

### Find a setting from the palette

While you type, the command palette also lists **Settings** entries. They cover every row this page describes under [Text](#text), [UI scale and density](#ui-scale-and-density) and [Editor and terminal settings](#editor-and-terminal-settings). Each word you type must match the row's name, its section, its key, such as `editor.minimap`, or one word of its description. Letters spread over a whole sentence do not match.

An entry opens Settings on the row's tab, scrolls to the row and focuses it. The row shows a tint for about 1.5 seconds, which then fades, or under reduced motion ends without a fade. On a phone it first leaves the theme builder view. The builder keeps its drafts.

Typing "open settings" finds the **Settings** command, and "open theming settings" finds **Theming settings**.

## Theming tab

| Section | What it holds |
| --- | --- |
| Appearance | **New theme** opens the builder on a blank theme. **Mode**: Light, Dark or System. **Color theme**: a gallery of cards, each a small mock of the IDE in that theme. With System you get two rows, **Dark theme** and **Light theme**. **Terminal theme**: Match app, the named palettes and themes with terminal colors of their own. **UI scale** and **Density** for this device, see [UI scale and density](#ui-scale-and-density) |
| Devices | This device's name, the choice of every other device and **Make default for new devices**, see [Devices](#devices) |
| Terminal text | Terminal font, size, weight, bold weight, line height and letter spacing, see [Text](#text) |
| Code text | Code font, file and diff text size and weight, code line height, letter spacing and ligatures |
| Interface text | Interface font |
| Fonts on this device | Font files you add to this browser, see [Fonts on this device](#fonts-on-this-device) |
| Motion | **Reduce motion**: System, On or Off. On turns animations off |
| Theme files | **Import**, **Export themes** and **Import terminal colors** |

Built in themes come first in the gallery, then yours with a **Yours** badge. A card with problems or failing contrast pairs carries a **Warnings** badge. **Customize** sits on the chosen built in card and **Edit** on your own cards. Both open the theme builder.

Picking a theme whose pair counts, while the other scheme shows another theme, offers the pair: "tmuxde Dark pairs with tmuxde Light. Use tmuxde Light as your light theme too, so mode System shows them together." **Use tmuxde Light** sets it. **Not now** closes the note. See [Pairs](#pairs).

While the builder holds unsaved work, the tab starts with "Unsaved changes to Ocean are waiting in the theme builder." **Open in builder** goes back to it. **Drop changes** drops it after a confirm.

Mode, the chosen themes, the terminal palette, UI scale, density, terminal font size, file and diff text size and reduce motion are kept per device.

Settings > General > Settings files also has a Themes row with Export, Import and **Reset themes**.

### Text

Text has three sections: **Terminal text**, **Code text** and **Interface text**. Every row but **File and diff text size** follows the active theme until you pick a value. While it does, its hint starts with **From theme.** After a pick the hint starts with **Custom.**, and **Use theme** beside the control drops your pick. Sizes stay on this device. The other rows sync through the server.

- **Font rows.** Terminal font, Code font and Interface font each have a button that opens the font picker, and a **Font list** field under it. The button shows the font in effect, with **From theme** beside it while the theme decides. The picker lists fonts uploaded here first, under **On this device**, then the bundled fonts under **Monospace** and **Sans serif**. Code and terminal rows list only the monospace bundled fonts. Search narrows the list. A plain name the list does not hold shows as **Use** and the name, under **By name**, after the matches. That is for a font installed on this device. A pick applies at once. Text typed in **Font list** applies on blur or Enter, and Escape drops it. An empty list follows the theme again. Each row draws in its own face once it scrolls into view, so opening the picker loads only the faces you see.
- **Missing fonts.** The field hint names the fonts this device lacks: "Not on this device: Fira Sans. The next font in the list shows."
- **Weights.** Weight rows offer the weights the font in effect draws: from the catalog, or from the files uploaded for it. A font the app does not know offers all nine, 100 to 900. The weight in use always shows, even when the font lacks it.
- **Terminal font size** follows the theme's terminal size while you have not picked one. Larger and smaller text keys pick a size on this device. Ctrl+0, Cmd+0 on a Mac, and the palette's **Reset text size** go back to the theme's size, else the default. In a file or diff the same keys change **File and diff text size**, and Ctrl+0 sets it back to 100%.
- **Code line height** shows **Auto** while neither you nor the theme set it. Each view then picks its own.
- **Code font** also sets names in the sidebar, unless the theme or the interface font gives them their own.
- **Interface font** sets names, labels, buttons and help text, the theme's `chrome` and `sans` surfaces both. The theme keeps its weights for each.
- **Features.** A code or interface font you pick that puts another face on screen drops the theme's OpenType features for that surface. Tags such as `ss01` mean something else in another font.

### UI scale and density

**UI scale** and **Density** in Appearance are kept per device. They follow the theme's `layout` until you pick one. UI scale steps by 5% from 85% to 130%. Density is Compact, Default or Comfortable. Compact applies only under a fine pointer, a mouse or a trackpad. On touch the rows keep their default height.

UI scale, density, the code font rows and the interface font compile into the theme's CSS. The browser keeps a copy of that CSS for first paint, so a reload shows your picks at once, without a flash.

## Theme builder

The theme builder makes and edits themes with a live preview. On a desktop it is a main tab, one at most. On a phone it shows in Settings at full height, in place of the Theming page. Both show the same drafts.

### Open the builder

- **New theme** on the Theming tab, or the palette's **New color theme** (`theme.new`), opens a blank theme with the Start panel open.
- **Customize** on the chosen built in card makes your own copy that extends that theme, named after it, such as "Nord custom". **Edit** on one of your cards opens that theme. The palette's **Customize color theme** (`theme.customize`) opens the theme on screen the same way.
- **Open theme builder** (`theme.openBuilder`) goes back to what the builder holds, or opens the theme on screen when it holds nothing.
- **Import terminal colors** under Theme files opens a new theme in the builder, unsaved.

A saved theme whose pair counts opens with its pair, see [Pairs in the builder](#pairs-in-the-builder). Opening another theme while the builder holds unsaved work asks **Drop unsaved changes?** first.

The desktop tab shows the theme's name, with ` *` while changes are not saved, and it comes back after a reload. Closing the tab, or Back on a phone, keeps the drafts without asking. The Theming tab then offers them. On a phone a reload closes the builder view. Open it again from the Theming tab.

### Header and layout

The header holds the theme name and its scheme. One theme shows its scheme and **Make pair**. A pair shows a **Dark** and **Light** switch. Then come **Undo**, **Redo**, **Compare with saved**, **Inspect**, **Preview on app**, **Discard**, **Save** and a menu: **Duplicate**, **Export**, **Copy JSON**, **Unpair** for a linked pair and **Delete** for a saved theme.

A desktop puts the panels in a column on the left and the preview on the right. A phone stacks them: a preview strip on top, then the panels. **Show preview** in the header hides and shows the strip. **Back** returns to the Theming tab.

**Preview on app** is on at first. It also shows the draft on the whole app while the draft's scheme is on screen. Closing the builder ends the preview.

Problems of the draft list at the top of the column. Errors stop Save. Warnings do not. Each panel header counts its issues, and Contrast counts its failing pairs.

### Preview and inspect

The preview is a mock of the IDE drawn only from the draft: rail, file tree, tab strip, an editor with every syntax role, a terminal with the 16 ANSI colors, a prompt and a command line, a diff, Git graph lanes, buttons and fields, text with a link and a selection, signal callouts, a dialog, a menu, a toast and scrollbars. Every token and every terminal color paints a part of it. Nothing in it opens or acts.

**Inspect** turns on inspect mode. The pointer outlines the part under it with a dashed line. A click or a tap picks the part instead of acting, and the pick gets a solid outline. The inspector then lists the colors that paint it. Each row shows the color, its palette reference or custom value, what it inherits and how many other parts use it. Those parts get a faint outline. The row edits the color with the same editor as the Roles panel, see [Color editor](#color-editor). **Inherit** unsets it. **Go to** opens the panel that edits it. A shadow row points to the Shadows panel.

Inspector names of terminal colors follow the Terminal panel's labels, such as "Foreground, terminal", "Cursor text, terminal" and "Selection text, terminal".

With the keyboard, the preview is one tab stop. Arrow keys, Home and End move between parts. Enter or Space picks one. Tab goes on to the inspector. Escape leaves inspect mode, unless focus is in a text field, a dialog, a menu or a list. Focus then goes back to the preview, or to **Inspect** when it was in the inspector.

A desktop shows the inspector as a column beside the preview. A phone opens it as a sheet after a tap, and **Done** over the preview leaves inspect mode. **Go to** on a phone leaves inspect mode too, so the panel shows.

A tap with a finger or a pen can miss a small part, such as a menu separator, a scrollbar thumb, a Git lane or an ANSI cell. When more than one part lies within 22 px of such a tap, the inspector lists up to 8 of them under **Parts near your tap**, each as a button. Pick the one you meant. A mouse click or a key picks one part only.

### Compare

**Compare with saved** offers **No compare**, **Side by side** and **Toggle saved**. Side by side draws the saved version beside the draft, stacked on a phone, and scrolls both in step. Toggle saved draws one at a time, with a button that switches. Labels say **Draft** and **Saved**, or **As opened** for a theme never saved.

### Panels

| Panel | What it does |
| --- | --- |
| Start | Start points, see [Start points](#start-points). First for a new theme. Last for a saved one, as **Start a new theme** |
| Palette | The named colors as tiles, the theme's own and inherited ones. A tile opens its editor: **Lightness**, **Chroma**, **Hue** and **Alpha** sliders, **Hex** and **OKLCH** text, **Name** with **Rename**, and **Delete**. **Add color** adds `color1`, `color2` and so on. **Harmony** and **Neutral ramp** set many colors at once. A theme without a palette offers **Take palette from colors** |
| Roles | Which color each token takes, in groups: Seeds, the token groups and Terminal. A row opens the color editor. **Auto map all** points every token and terminal color at the palette by the default role map |
| Contrast | Every contrast pair, failing ones first, with **Fix**, **Fix all** and **Go to**, see [Contrast](#contrast) |
| Typography | Interface, Reading, Code and Terminal fonts: font, weight, bold weight, size, line height, letter spacing, ligatures and OpenType features, see [Fonts](#fonts) |
| Layout | Density, UI scale, corners with **Square**, **Default** and **Round** presets, border width and focus width, see [Layout](#layout) |
| Shadows | Ambient and float shadows, up to 4 layers each with offsets, blur, spread and a color. **No shadow** draws none |
| Terminal | The 22 terminal colors over a live prompt, in three groups. **Import colors** reads a terminal color file. **Map to palette** points them at the palette |
| Advanced | **Based on**, the theme this one extends. **Pair with a saved theme**, see [Pairs in the builder](#pairs-in-the-builder). **Monaco colors and rules**, see [Monaco overrides](#monaco-overrides) |
| JSON | The theme as it saves. **Apply** takes edited text once it is one valid theme. **Reset text** drops the edit |

The palette sliders keep the chroma you asked for. Moving lightness to an end and back brings it back, though the stored color fits sRGB.

**Harmony** makes colors from the accent's hue: Complementary, Analogous, Triadic, Split complementary, Tetradic or Monochrome. The first color becomes the accent. Each other color takes the free hue slot nearest its hue, and only one within 35 degrees, so signals keep their hues apart. Monochrome sets the accent only. Harmonies need `bg` and `accent` in the palette. Rename either one and the panel says "Needs bg and accent in the palette."

**Neutral ramp** rebuilds surfaces, lines and muted text from `bg` and `text`. Muted and faint text move until they read on every surface.

In Typography, picking a font also writes its features: an empty list, unless you turn some on. So the default features of another face never reach this one. A weight the font lacks shows as "drawn by the browser". A surface takes at most 16 features. Where your own Text or Appearance setting wins on this device, the row says so.

### Color editor

Roles rows and the inspector share one color editor:

- The palette as tiles. A tile points the token at that color.
- **Alpha** while a palette color is chosen, from 0 to 100% in 1% steps. Picking another tile keeps the alpha.
- **Custom color**, a text field with a picker. It takes hex, `rgb()`, `hsl()`, `oklch()` or a reference such as `$accent/40`. `rgb()` and `hsl()` are stored as hex. `oklch()` stays `oklch()`.

**Reset** in a Roles row unsets the value, and the row shows what it inherits.

### Start points

The Start panel replaces the open draft with a new theme, as one undo step. **Also make the light or dark twin** makes the other scheme too, as a linked pair.

- **Blank, from three colors.** Pick Dark or Light, then Background, Text and Accent. It makes a palette of surfaces, text, accent and eight hues, then points every token at it. Every contrast pair passes.
- **From a theme.** Any built in or saved theme, shown as a card. The copy keeps its parent, drops its pair and takes the name "Nord custom" and so on.
- **From terminal colors.** A Windows Terminal, iTerm2 or base16 file, see [Import terminal colors](#import-terminal-colors).
- **From an image.** A PNG, JPEG, WebP, GIF, AVIF or BMP file up to 25 MB, in the scheme picked above. The browser reads it at 256 px and finds its main colors for the palette. The image is not kept or sent anywhere.

### Undo, Discard and Save

Every change is one step of **Undo** and **Redo**: Ctrl+Z and Ctrl+Shift+Z, or Cmd on a Mac. Ctrl+Y also redoes, off Apple devices. Changes to one control within 400 ms make one step, so a slider drag undoes at once. History keeps 100 steps and starts over when a theme opens or saves. Text fields, dialogs, menus and lists keep these keys.

**Discard** takes the drafts back to how they were saved, or to how they opened for a theme never saved. It asks first, and Undo brings the changes back. Discard also undoes **Make pair**.

**Save** writes every changed draft, a pair included, in one `themes.json` write. Each saved theme becomes this device's theme for its scheme. A saved theme without changes that this device does not use can be saved too. That only puts it to use here.

A new theme takes its id from its name until you save it. After that the id stays when you rename it, since devices refer to the theme by id. A new theme whose id another browser took meanwhile does not save, and the message asks you to rename it.

**Duplicate** makes unsaved copies named "Ocean copy" and so on. A pair stays a pair. **Delete** removes the saved theme after a confirm. Themes that name it as their pair lose `pair` in the same write.

Unsaved work survives a reload in this browser until you save or drop it. The Theming tab offers it back.

If a theme open in the builder is saved in another browser, a draft without changes of its own moves to the new version. A draft with its own changes shows a notice that names it, and Save asks **Replace the newer version?** first. Discard shows the new version.

### Pairs in the builder

A saved theme whose pair counts opens with its pair, linked. **Make pair** in the header derives a twin for the other scheme instead: hues stay, the neutrals flip lightness, then contrast is fixed. The twin's name swaps Dark and Light, or adds the scheme. When the parent has a pair, the twin extends that pair. **Pair with a saved theme** in Advanced links a saved theme of the other scheme. It lists only themes without a partner, so it never takes a theme from its pair.

On a linked pair:

- Typography and Layout edits apply to both sides, as one undo step. Those panels say "Changes here apply to both the dark and the light theme."
- Colors, the palette and shadows stay per scheme.
- A palette rename covers both sides that have the key. A palette delete changes only the side on screen.
- Save writes both in one write. Export writes both in one file, see [Import and export](#import-and-export).

**Unpair** drops `pair` from both. A side never saved leaves the builder. A saved side stays until Save writes it without the pair.

### Palette keys and themes based on this one

**Rename** points every reference in the theme at the new name. **Delete** asks what the references show after it, when anything uses the key: **Keep the color they show now**, **Use** another key, or **Leave the references, inherit**.

Saved themes based on this one, at any depth, follow a rename or a delete when you save, in the same write. The palette color editor names them: "Kid is based on this theme and uses it too. A rename or a delete changes that theme too when you save." A theme on the way that sets the key itself keeps its own uses. A rename is refused when such a theme, or one between, already has the new key: "Kid already has a $wave. Pick another name."

With **Leave the references, inherit**, those themes point at a key that is gone. Unless a theme above them has the key, they show "Unknown palette color" and the inherited value.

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

The server checks structure only. The browser checks colors and fonts when it applies a theme. A bad value falls back to the inherited one and shows as a problem in the builder. An unknown token key in `colors` passes the server. The browser warns about it, skips it and keeps it in the file. A theme with the id of a built in theme also passes the server, and the browser ignores it.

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

Picking a theme whose pair counts on the Theming tab offers its pair for the other scheme, see [Theming tab](#theming-tab). The builder edits both themes of a pair together, see [Pairs in the builder](#pairs-in-the-builder).

### Editing by hand

Browsers read the file when they connect. Reload open pages after a hand edit.

A hand edit can break a rule. The server still serves the file, and the browser ignores each broken part on its own: an unknown top level field, a theme without a valid id, name or scheme, an invalid block or field of a theme, a duplicate id, themes past 64 and invalid device entries. The rest applies. The Theming tab then lists those parts at the top. While they remain, this device does not share its choice. A theme save, delete or import asks before it writes the file without them.

### Import and export

**Export themes** saves the whole file. **Export** in the builder menu saves the theme as one JSON object. A linked pair saves as one JSON list with both themes, dark first, in a file named like `tmuxde-theme-oceanDark-oceanLight.json`. **Copy JSON** copies only the theme on screen.

**Import** under Theme files takes a whole `themes.json`, one theme object or a list of themes, so it reads a pair export back in one step. It merges themes by id and replaces a theme with the same id. It leaves device choices out. You confirm first. **Reset themes** empties the file.

## How a theme resolves

1. **Device choice.** Mode, dark theme, light theme and terminal palette are device settings. This device's value wins. Then the value in `settings.json`, the default for new devices. Then the built in default: mode Dark, `tmuxdeDark`, `tmuxdeLight` and terminal palette `tmuxde`.
2. **Scheme.** Mode Light or Dark is the scheme. System follows the device. The scheme picks the dark or the light theme.
3. **Fallback.** An unknown id, an ignored theme or a theme of the other scheme falls back to tmuxde Dark or tmuxde Light, with a warning in the Theming tab.
4. **Chain.** Palette references resolve first, against the palette merged along the chain. Then, most specific first: the theme's own `colors`, then what its `seeds` derive, then its parent the same way, then the base tokens of tmuxde. A theme extends at most 4 levels deep. A loop or a missing parent is cut with a problem. Fonts, layout, shadows, terminal and Monaco blocks merge key by key along the same chain. Fonts merge field by field within each surface.
5. **Your settings.** Your own [Text](#text) settings win over the theme: terminal font, size, weight, bold weight, line height and letter spacing, code font, file and diff text weight, code line height, letter spacing and ligatures, and the interface font. So do UI scale and density. Each one applies only once you set it. Without it the theme's value applies, then the default. The File and diff text size setting scales the theme's code size.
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

A token is one named color the app paints with. Theme files use the key. The CSS variable is internal and can change between releases, so never rely on it. Built in themes, the builder and this table use the same list, from `ui/src/features/theming/tokenRegistry.ts`.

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

A translucent color counts as it shows over `surface.base`.

The builder's **Contrast** panel lists the failing pairs, the furthest under their floor first. **Show passing pairs** adds the others. **Fix** moves one pair and **Fix all** moves every failing pair. A fix changes lightness only: of the palette color a token points at, else of the token's own color. **Go to** opens the text or mark token of a pair in Roles. Failing pairs warn but never block Save. A gallery card of your own theme shows a warning badge while it fails pairs or has problems. It counts pairs the same way as the panel.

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

An unknown value falls back to Match app. Named palettes win over a theme with the same id, so the builder never gives a new theme such an id. Whatever the palette, the terminal raises text that reads below the **Minimum contrast** setting against its background, 4.5:1 unless you change it, see [Editor and terminal settings](#editor-and-terminal-settings).

## Monaco overrides

Monaco is the code editor. Its colors and token rules come from the theme's tokens. The optional `monaco` block applies after them. It is advanced. The builder keeps it in the Advanced panel behind **Monaco colors and rules**, and no built in theme uses it.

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

Your own Text settings win over the theme, see [How a theme resolves](#how-a-theme-resolves).

### Bundled fonts

TmuxDE bundles these families, so they work on every device. A face downloads only when text uses it. Font lists that a picker writes for code and the terminal end with Symbols Nerd Font Mono, for icons, then `monospace`.

| Family | Kind | Weights | Italic | Coding ligatures |
| --- | --- | --- | --- | --- |
| 0xProto | Mono | 400, 700 | Yes | Yes |
| Cascadia Code | Mono | 200 to 700 | Yes | Yes |
| Commit Mono | Mono | 400, 700 | Yes | No |
| Departure Mono | Mono | 400 | No | No |
| Fira Code | Mono | 300 to 700 | No | Yes |
| Geist Mono | Mono | 100 to 900 | Yes | No |
| Hack | Mono | 400, 700 | Yes | No |
| IBM Plex Mono | Mono | 400, 500, 600 | No | No |
| Inconsolata | Mono | 200 to 900 | No | No |
| Intel One Mono | Mono | 400, 700 | Yes | No |
| Iosevka | Mono | 400, 700 | No | Yes |
| JetBrains Mono | Mono | 100 to 800 | Yes | Yes |
| Maple Mono | Mono | 400, 700 | Yes | Yes |
| Martian Mono | Mono | 100 to 800 | No | Yes |
| Monaspace Argon, Krypton, Neon, Radon and Xenon | Mono | 200 to 800 | Yes | No |
| Recursive Mono | Mono | 400, 700 | Yes | No |
| Roboto Mono | Mono | 100 to 700 | Yes | No |
| Source Code Pro | Mono | 200 to 900 | Yes | No |
| Space Mono | Mono | 400, 700 | Yes | No |
| Victor Mono | Mono | 400, 700 | Yes | Yes |
| Atkinson Hyperlegible Next | Sans | 200 to 800 | Yes | No |
| Geist | Sans | 100 to 900 | Yes | No |
| IBM Plex Sans | Sans | 400, 500, 600 | No | No |
| Inter | Sans | 100 to 900 | Yes | No |
| Manrope | Sans | 200 to 800 | No | No |
| Source Sans 3 | Sans | 200 to 900 | Yes | No |
| Space Grotesk | Sans | 300 to 700 | No | No |

A range is a variable font that draws every weight in it. Fonts without coding ligatures by default may still offer them as features, such as the Monaspace sets. The picker in Typography lists the named features each font offers.

Hack uses the MIT and Bitstream Vera licenses. Every other family uses the SIL Open Font License 1.1. [ui/public/fonts/NOTICE.txt](../ui/public/fonts/NOTICE.txt) lists where each family comes from and the files taken from it. Each family's license file sits beside it.

Any other font must be installed on the device or added under [Fonts on this device](#fonts-on-this-device). A font picker checks each name on this device and lists the missing ones. A missing font falls through to the next name in the list, so end the list with a generic family. Devices check their own fonts. A font present on your laptop may be missing on your phone.

### Fonts on this device

**Fonts on this device**, on the Theming tab after Interface text, takes your own font files. **Add fonts** picks them, or drop them on the section.

- WOFF2, TTF or OTF files, up to 10 MB each. A device keeps at most 20. The file's first bytes decide the format, not its name. WOFF 1 files and font collections are refused.
- Files stay in this browser, in IndexedDB. They are never synced or sent to the server. A private window may not keep them.
- Weight and style come from the file. Files with the same family name group as faces of one family, such as a Regular and a Bold file. Two files of one family must differ in weight or style.
- **Rename** changes only the family name of one file. Names of bundled families and generic names such as `monospace` are refused.
- Every font picker on this device lists your fonts first, under **On this device**. The browser reads a file only when text uses its family.

A theme or setting may name an uploaded font. Other devices do not have it, so they show the next font in the list. A font row that names one says so. Renaming or removing an upload leaves themes and settings that name it as they are. They then show the next font in the list.

## Layout

| Key | Values | Effect |
| --- | --- | --- |
| `density` | `compact`, `default`, `comfortable` | Height of rows, controls and header bars. Compact 24, 28 and 40px. Default 28, 32 and 44px. Comfortable 32, 36 and 48px |
| `radius` | 0 to 2, default 1 | Scales the radius of rows, controls and panels. 0 is square. 1 is 6px on controls and 8px on panels. 1.6 is round |
| `borderWidth` | 1 or 2, default 1 | Width of lines and borders, in px |
| `focusWidth` | 1 to 4, default 2 | Width of the keyboard focus outline, in whole px. Thin focus rings in dense rows take half of it, at least 1px |
| `uiScale` | 0.85 to 1.3, default 1 | Size of interface text |

Compact density applies only with a mouse or trackpad. Touch targets stay 44px in every density. Under any UI scale, fields on a phone keep 16px text, so iOS does not zoom into them. The terminal and the code editor keep their own font sizes.

A device can pick its own UI scale and density, and its pick wins over the theme, see [UI scale and density](#ui-scale-and-density).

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

From the Theming tab, the import makes a new theme that extends tmuxde Dark or tmuxde Light and carries the palette. **Also tint the app** adds seeds from the palette's background, foreground and accent, so the whole app takes on its colors. The theme opens in the builder unsaved. Save keeps it. **From terminal colors** in the builder's Start panel starts a new theme the same way.

In the builder's Terminal panel, **Import colors** replaces the terminal colors of the theme you edit.

A `themes.json` or a theme object is refused here. Use **Import** under Theme files.

## Editor and terminal settings

These rows sit in Settings > General. They are not part of a theme and sync through the server.

The **Editor** section sets the file editor and the conflict diff. The conflict diff keeps its minimap off.

| Row | Choices | Default |
| --- | --- | --- |
| Line numbers | On, Off or Relative to the cursor line | On |
| Show whitespace | None, Boundary, In selection, Trailing or All | In selection |
| Editor cursor | Line, Block, Underline, Thin line, Block outline or Thin underline | Line |
| Cursor animation | Blink, Smooth, Phase, Expand or Solid | Blink |
| Tab size | 1 to 8 columns. Files indented with spaces keep their width | 2 |
| Minimap | On or off | Off |
| Sticky scroll | On or off | On |
| Color bracket pairs | On or off | On |
| Indent guides | On or off | On |
| Smooth scrolling | On or off | Off |

The **Terminal** section has these rows beside Cursor, Blink the cursor, Copy on select, Scrollback lines and GPU rendering:

| Row | Choices | Default |
| --- | --- | --- |
| Cursor when unfocused | Outline, Block, Bar, Underline or Hidden, while another part of the app has focus | Outline |
| Minimum contrast | Off, 3:1, 4.5:1, 7:1 or 21:1. Text colors move until they reach it against their background. `settings.json` takes 1 to 21, and 1 is Off | 4.5:1 |
| Bright colors for bold | Bold text in the first eight colors uses their bright versions | On |

## Desktop app

The desktop app window follows the theme. Its background takes `surface.base`. In Dark or Light mode the macOS title bar and sheets follow the scheme. In System mode they follow macOS. The start page opens in the last theme on the next launch. See [Theme in the desktop app guide](DESKTOP.md#theme).

## Phones and the installed app

- The status bar and the installed app's title bar take the theme's `surface.base`. Light mode on a phone set to dark shows a light bar.
- The app manifest and the offline page stay dark. Browsers read the manifest once, so it cannot follow the theme. The launch screen of an installed app stays dark.
- System mode follows the phone's dark mode setting.
- Touch targets stay 44px in every density, and fields keep 16px text under every UI scale. Compact density does not apply on touch.
- The theme builder opens in Settings at full height, with Back and a preview strip on top. In inspect mode a tap opens the inspector as a sheet, with **Parts near your tap** when small parts sit close together. The color picker is the phone's own. The text field beside it takes exact values.
- Each phone is its own device, with its own mode, themes, UI scale and density.

## Security

Themes are untrusted input. A theme can come from another person, a file you import or a hand edit on the server. The app parses every value and writes its own output.

- **Colors** go through one parser. Only its output, in `oklch()` or hex form, reaches CSS, the terminal and Monaco. A palette reference is read by its own small grammar and replaced by the parsed palette color.
- **Fonts** are split into family names, and each name is checked and quoted. No `url()`, `local()` or `@font-face` comes from a theme. Only bundled, installed and uploaded fonts load. Font features are checked tag by tag and written back in our own form. Sizes, weights and spacing are numbers in fixed ranges.
- **Uploaded fonts** are checked for a WOFF2, TrueType or OpenType signature and for size before they are stored. They load from a local blob URL through the FontFace API. They never leave the browser.
- **Shadows** are numbers and colors, not CSS text.
- **No custom CSS**, images or gradients. Custom CSS would bypass every rule above, so it stays out.
- **Image start points** are read in the browser at 256 px. Only the colors found go into the draft, as text. The image is not stored or sent.
- **The server** refuses `;`, `{`, `}`, `<`, `>`, a backslash and `url(` in every string, as a second line of defense.
- **Imports** parse and rewrite every color. The iTerm2 reader loads no external file or entity.
- **No network.** The engine makes no request. The page's content security policy also blocks remote fonts and images.
- **First paint** uses a copy of the compiled theme in this browser's storage. It is the app's own output, never theme text.

A broken or hostile theme falls back value by value to its parent and reports problems. It never breaks the app.

`themes.json` sits on the server like `settings.json`. The server and every signed in browser can read your themes and device names. Device ids are random and name no person or machine.

## Known limits

- Two browser tabs with unsaved builder work share one stored session. The last tab to write wins on reload. A tab with no unsaved work takes the other tab's session instead.
- Saved themes based on a theme you save get their palette references rewritten without a conflict prompt. The rewrite changes only those references, in the file as it is at write time.
- Focus marks drawn as fills or borders keep fixed widths and ignore `focusWidth`: the sidebar resize handle, the pane grid border handle and the border of a live pane preview. The desktop app's start page keeps its own 2px outline, since no theme reaches it.
