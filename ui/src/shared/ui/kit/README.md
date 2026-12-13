# UI kit

The kit is the set of token based primitives that TmuxDE screens are built from. Import
everything from `@/shared/ui/kit`. Boot code imports that barrel, so all it holds loads at boot.
Three primitives stay out of it because only lazy code uses them: import `Slider`, `Disclosure`
and `Swatch` from `@/shared/ui/kit/Slider`, `@/shared/ui/kit/Disclosure` and
`@/shared/ui/kit/Swatch`. They then load with the code that uses them, Base UI's slider and
collapsible included. Move a primitive into the barrel once boot code needs it. oxlint allows
deep imports of these three only. The token values live in `src/theme/tokens.css`. The behavior
under every overlay and form control comes from Base UI (`@base-ui/react`), and only this folder
may import it. oxlint rejects the import anywhere else.

## Why features never restyle a primitive

Every look is defined once, inside a primitive, and picked by prop name: `variant`, `tone`,
`size`, `width`. Feature code composes primitives and passes a `className` for layout only, which
means margin, width, grid or flex placement. Colors, type sizes, radii and shadows come from the
primitive. That is what lets a redesign touch two places, `tokens.css` and this folder, and
nothing else. When a screen needs a look the kit lacks, the kit gets a new variant.

`cx` joins class names and drops the falsy parts. It does not merge conflicting utilities. Two
classes that set the same property both stay, and the stylesheet order picks the winner, not the
order in the attribute. So a caller class such as `h-11` on a Button no longer beats the button's
own height. Pick a `size` instead. The same rule holds inside the kit, which is why each primitive
splits its classes into parts that never set the same property twice, such as `listItem` and
`listItemTone`.

Controls reach the 44px touch target on a coarse pointer. Text inputs keep 16px text on a phone,
because iOS zooms into smaller inputs.

## Tokens the kit reads

Type comes from the ramp in `tokens.css`: `text-ui-2xs` (10px) to `text-ui-xl` (16px).
`text-ui-md` (13px) is the sidebar row and the tab strip, and the size of every title, label,
button, menu item and field. Height comes from the density scale: `row` (28px) is one sidebar
row, menu item or list option, `control` (32px) is a button, field or select, `bar` (44px) is a
header row such as the tab strip or a dialog title bar, and `touch` (44px) is the target every
control grows to on a coarse pointer. Corners come from two radii: `rounded-control` for rows,
buttons and fields, and `rounded-panel` for every floating panel and card.

The chrome face (`font-chrome`) sets titles, labels, buttons, fields, menu items, tabs, badges
and keycaps, like the sidebar. The sans face is kept for help text that runs over a line.

Fields, selects and secondary buttons draw their border in `line-control`, and every focus outline
uses `focus-ring` at the `outline-focus` width. A row that draws focus as a ring uses `ring-focus`,
the same width, or `ring-focus-thin`, half of it and never under 1px. A focus mark never takes a
fixed width such as `outline-2` or `ring-1`; `app/focusRing.test.ts` checks this. A theme can raise
the color or the width without darkening dividers or moving the brand. The sizes above are the
defaults. A theme's UI scale scales the type ramp, its density changes `row`, `control` and `bar`,
its radius scales every radius, its border width reaches every bare `border` utility, its focus
width sets `outline-focus`, `ring-focus` and `ring-focus-thin`, and its fonts
change the chrome, sans and code faces. `touch` stays 44px and phone fields keep 16px text in every
theme. So size and round with these tokens, never with fixed pixels. Theme files and the full token list are in
[docs/THEMES.md](../../../../../docs/THEMES.md).

## The one overlay recipe

Dialogs, confirm dialogs, sheets, menus, context menus, selects, popovers, toasts and the
palette share one recipe from `overlayStyles.ts`: the page's own `surface-base`, a 1px
`line-strong` border, the panel radius and no shadow. They open and close at once, with no fade or
scale; only a phone sheet slides. Dialogs and sheets share one scrim and one layout. A title
bar one header high holds the title and description over a hairline, the body has 16px padding,
and a footer bar holds the actions over another hairline. Menu, select and palette rows are one
sidebar row high, round like sidebar rows, and highlight with the same `surface-hover` fill.

Overlays sit on `--z-modal` and toasts on `--z-toast`, from the z-index scale in `tokens.css`.
They animate with CSS transitions on Base UI's `data-starting-style` and `data-ending-style`
attributes, and every transition carries `motion-reduce:transition-none`.

## What each primitive is for

Actions. `Button` has the variants primary, secondary, ghost and danger, in sizes xs, sm, md and
lg. Secondary is the default. Danger is a tinted fill that outlines on hover, for an action that
deletes or kills. `icon` puts a leading icon in, `loading` swaps it for a spinner and ignores
clicks, `justify="start"` lines up a list of actions in a sheet, and `to` renders a router link.
Children render as given, so a plain label stays the button's only text node. `elevated` adds
the overlay shadow, for a button that floats over a selection, and `wrap` lets a long label take
a second line in a narrow tile. `IconButton` is the
square form. Its `label` becomes the `aria-label`, `pressed` makes it a toggle drawn in the brand
color, and `spinning` turns the icon for a refresh that is still clickable.

Forms. `TextInput` wires its own `label`, `hint` and `error` when given them. Without a label it
is a bare field for a row that labels it, and `variant="bare"` drops the frame for an input inside
a bar that draws one. `Field` is the label, hint and error wiring on its own, for another control.
`TextArea` is the framed field of several lines. `Select` picks one value from a short `options`
list. `SegmentedControl` picks one of a few as native radios. `RadioList` does the same for
choices that each need a line of description. `CardRadioGroup` picks one of many as a grid of
cards, each a native radio with a preview the caller draws, its name, optional `badges` and
`actions` such as Edit. The chosen card carries a brand ring and a check mark. `ColorField` is
one color: a swatch that opens the native color picker, a text field for exact values, `hint`,
`error` and an optional reset. While unset it shows the `inherited` value as its placeholder and
in a dashed swatch. `Stepper` steps a number down and up and announces
it. `Slider` moves a number along a track, on Base UI's slider, with the value beside its label in
the caller's `format`. Its `track` takes color stops, such as the stops of one OKLCH channel, and
paints only `#rrggbb` and `#rrggbbaa`; without stops the track fills in the brand color. `Switch`
turns a setting on and off. `Tabs`, `TabList` and `TabPanel` switch the views of one
surface. `controlFrame` and `controlSize` style a native control the kit has no primitive for,
such as a `<select>` with many options, so it still reads as a field.

Overlays. `Dialog` is the centered modal panel. Build its content from `DialogHeader`,
`DialogTitle`, `DialogDescription` and `DialogFooter`. `DialogHeader` is the title bar, and its
`actions` sit at the end of it, before the close button. Focus moves to the first field or button,
stays inside, and goes back to the element that had it. Escape and a press on the scrim close it.
`busy` makes the panel inert while work runs. `ConfirmDialog` asks before an action. A press
outside does not close it. `tone="danger"` marks the risky choice, and `closeOnConfirm={false}`
keeps it open while async work runs. `Sheet` is the same modal panel on the bottom edge on a
phone, or on the right edge beside the content. It follows the visual viewport, so pinch zoom
cannot push it away. `DialogRootRaw` and `DialogPopupRaw` are the escape hatch for a dialog that
owns its geometry, such as the command palette or the phone command composer. They keep the
scrim, the focus trap, Escape and return focus, and take the panel's classes from the caller.
`look="panel"` adds the overlay recipe to them.

Menus. `Menu`, `MenuTrigger` and `MenuContent` open a list of actions from a trigger.
`ContextMenu`, `ContextMenuTrigger` and `ContextMenuContent` open the same list at the pointer on
a right click or a long press. Both are filled with `MenuItem`, `MenuSeparator`, `MenuGroup` and
`MenuSub`. A `MenuItem` takes an `icon`, a `shortcut` hint and `tone="danger"`. Triggers take the
element to render in `render`, which keeps its own look and label.

`Popover` and `PopoverContent` place a non modal panel beside an anchor element or a virtual box.
Inside it, `--available-width` and `--available-height` hold the room left on screen.

Feedback. `toast()` raises a message at the top of the screen and works outside React. It has
`toast.success`, `toast.error`, `toast.warning` and `toast.info`. An `id` replaces the toast on
screen instead of stacking another, and `duration: Infinity` keeps it until it is closed.
`Toaster` renders the queue and is mounted once in the root layout. `Callout` sets a short note
apart from the text around it, in a neutral, info, warning or danger tone, such as the warning
before a choice that cannot be undone. `Spinner` sits inside a control or a line that waits.
`EmptyState` stands in for a list with nothing to show, with one recovery action. `IssueList`
lists the problems found in a file or a draft, one per line, each with an error or warning icon,
an optional path in the code face and its message. It scrolls once it reaches its `size`: `sm`
in a dialog, `md` in a page section.

Lists. `CommandRoot`, `CommandInput`, `CommandList`, `CommandGroup`, `CommandHeading` and
`CommandItem` build a search box over rows, as a combobox and a listbox. The list does not filter
or rank. The caller renders the rows it wants, in order. Up and Down move the active row, Home
and End jump, Enter runs it, and the pointer moves it too. A new query starts at the first row,
and the active row scrolls into view. `ScrollArea` is a scrolling box with a thin overlay bar,
and `useMiniScrollbar` adds the same bar to any scrolling element.
`useCommandActive` reads and moves the active row from inside `CommandRoot`, for a list that
opens on the current choice or previews the row under the highlight.

Sections. `Disclosure` is a section that opens and closes, on Base UI's collapsible: a heading
with one button in it, a `badge` such as a count of issues, and `actions` beside the button. A
closed section renders nothing inside. `variant="section"` is a panel of a control column, edged
below; `variant="group"` sits inside one.

Display. `Swatch` is one color as a filled box over a checkerboard, so alpha shows. It paints only
`#rrggbb` and `#rrggbbaa` from our own color math and draws a dashed empty box for anything else.
`size="tile"` holds a short text, such as a palette key, in the `textColor` the caller picks to
read on the fill. A tile takes its width from the caller, such as `w-full` in a grid cell, and
cuts a long text, so give it the whole text as `title`. With `onClick` it is a button with an accessible `label`, `selected` sets
aria-pressed and a brand ring, and it reaches 44px on a coarse pointer. `inherited` dashes its edge.
`Badge` holds a short word about a thing, such as its kind or size, as a `soft` chip or
an `outline` mark. `tone="warning"` draws it in the blocked signal color, for a thing with
problems. `Kbd` is a keycap. `Panel` is a floating panel that belongs to the page rather
than a popup, such as the transfer queue, drawn with the overlay recipe.

## Dialog

```tsx
<Dialog open={open} onOpenChange={setOpen} size="md">
  <DialogHeader>
    <DialogTitle>Move to folder</DialogTitle>
    <DialogDescription>{path}</DialogDescription>
  </DialogHeader>
  <TextInput id={id} label="Destination folder" value={folder} onChange={change} error={error} />
  <DialogFooter>
    <Button onClick={() => setOpen(false)}>Cancel</Button>
    <Button variant="primary" onClick={move}>
      Move
    </Button>
  </DialogFooter>
</Dialog>
```

`initialFocus` and `finalFocus` take an element ref, `true` for the default, or a function that
runs at that moment. A function that moves focus itself returns `false`. `onOpenChange` gets the
reason as its second argument. Call `details.cancel()` to keep the dialog open, for example to
let Escape leave a prompt before it closes the palette.

## ConfirmDialog

```tsx
<ConfirmDialog
  open={confirming}
  onOpenChange={(open) => !open && !saving && setConfirming(false)}
  title="Reset all settings?"
  description="Every browser uses the default settings again."
  confirmLabel={saving ? "Resetting…" : "Reset settings"}
  tone="danger"
  busy={saving}
  closeOnConfirm={false}
  onConfirm={() => void reset()}
/>
```

Leave `confirmLabel` out to show only the cancel button, for an error that needs no choice.

## Menu

```tsx
<Menu>
  <MenuTrigger render={<IconButton size="sm" icon={Terminal} label="Terminal actions" />} />
  <MenuContent align="end">
    <MenuItem onSelect={openInNewSession}>Open in new session</MenuItem>
    <MenuSeparator />
    <MenuItem icon={Trash2} tone="danger" shortcut="Del" onSelect={kill}>
      Kill session
    </MenuItem>
  </MenuContent>
</Menu>
```

## CommandList

```tsx
<CommandRoot loop onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
  <CommandInput aria-label="Command palette" value={query} onValueChange={setQuery} />
  <CommandList aria-label="Commands">
    <CommandGroup heading="Sessions">
      {rows.map((row) => (
        <CommandItem key={row.id} value={row.id} onSelect={row.run}>
          {row.label}
        </CommandItem>
      ))}
    </CommandGroup>
  </CommandList>
</CommandRoot>
```

`onKeyDown` runs first. Call `preventDefault` to keep a key from moving the active row or running
it. An active row carries `data-selected`, so content inside can style itself with
`group-data-selected:`.

## CardRadioGroup

```tsx
<CardRadioGroup
  aria-labelledby={labelId}
  value={themeId}
  onChange={setThemeId}
  cardWidth="md"
  options={themes.map((theme) => ({
    value: theme.id,
    label: theme.name,
    preview: <ThemePreviewCard compiled={compiled[theme.id]} />,
    badges: theme.user ? <Badge size="sm">Yours</Badge> : undefined,
    actions: theme.user ? <Button size="sm" variant="ghost">Edit</Button> : undefined,
  }))}
/>
```

The preview is decorative and hidden from assistive tech. The name labels the radio. Actions sit
outside the radio's label, since a label may not hold a second control. `cardWidth` sets the
narrowest card: `sm` fits a small swatch, `md` a small screen mock.

## Slider

```tsx
<Slider
  label="Lightness"
  value={color.l}
  min={0}
  max={1}
  step={0.005}
  format={(value) => formatChannel("l", value)}
  track={channelStops(color, "l", 12)}
  onValueChange={(value) => move("l", value)}
/>
```

Arrows step, Page keys and Shift with an arrow take `largeStep`, Home and End jump. The thumb's
range input is named by the visible label from the first render, and reads the value in `format`.

## Disclosure

```tsx
<Disclosure
  title="Contrast"
  open={open}
  onOpenChange={setOpen}
  badge={failing > 0 ? <Badge size="sm" tone="warning">{failing}</Badge> : undefined}
>
  <ContrastRows />
</Disclosure>
```

## IssueList

```tsx
<IssueList
  issues={[
    { severity: "error", path: "colors.text", message: "Not a color." },
    { severity: "warning", message: "Text on Panel is 3.9:1. It needs 4.5:1." },
  ]}
  size="md"
/>
```

Each line says Error or Warning to screen readers, so the icon is not the only cue. An empty list
renders nothing, so callers need no check of their own.

## ColorField

```tsx
<ColorField
  label="Panel"
  value={draft.colors["surface.panel"] ?? ""}
  inherited={compiled.hex["surface.panel"]}
  onChange={(text) => setColor("surface.panel", text)}
  onReset={() => setColor("surface.panel", "")}
  resetLabel="Reset Panel"
  error={issue}
/>
```

The swatch and the picker show only hex the kit writes from a parsed color, never the typed
text. The native picker has no alpha, so a pick keeps the alpha of the color on show. Text that
does not parse marks the field invalid and empties the swatch. The caller decides when a value
counts and what an error says.
