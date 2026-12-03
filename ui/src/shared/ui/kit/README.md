# UI kit

The kit is the set of token based primitives that TmuxDE screens are built from. Import
everything from `@/shared/ui/kit`. The token values live in `src/theme/tokens.css`. The behavior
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

## The one overlay recipe

Dialogs, confirm dialogs, sheets, menus, context menus, selects, popovers and toasts share one
recipe from `overlayStyles.ts`: the `surface-panel` fill, a 1px `line` border, the `xl` panel
radius and `shadow-float`. Dialogs and sheets share one scrim. Titles, menu items and list rows
use the chrome face (`font-chrome`), like the sidebar and the tab strip. Multi line help text
stays in the sans face.

Overlays sit on `--z-modal` and toasts on `--z-toast`, from the z-index scale in `tokens.css`.
They animate with CSS transitions on Base UI's `data-starting-style` and `data-ending-style`
attributes, and every transition carries `motion-reduce:transition-none`.

## What each primitive is for

Actions. `Button` has the variants primary, secondary, ghost and danger, in sizes xs, sm, md and
lg. Secondary is the default. Danger is a tinted fill that outlines on hover, for an action that
deletes or kills. `icon` puts a leading icon in, `loading` swaps it for a spinner and ignores
clicks, `justify="start"` lines up a list of actions in a sheet, and `to` renders a router link.
Children render as given, so a plain label stays the button's only text node. `IconButton` is the
square form. Its `label` becomes the `aria-label`, `pressed` makes it a toggle drawn in the brand
color, and `spinning` turns the icon for a refresh that is still clickable.

Forms. `TextInput` wires its own `label`, `hint` and `error` when given them. Without a label it
is a bare field for a row that labels it, and `variant="bare"` drops the frame for an input inside
a bar that draws one. `Field` is the label, hint and error wiring on its own, for another control.
`Select` picks one value from a short `options` list. `SegmentedControl` picks one of a few as
native radios. `Stepper` steps a number down and up and announces it. `Switch` turns a setting on
and off. `Tabs`, `TabList` and `TabPanel` switch the views of one surface.

Overlays. `Dialog` is the centered modal panel. Build its content from `DialogHeader`,
`DialogTitle`, `DialogDescription` and `DialogFooter`. Focus moves to the first field or button,
stays inside, and goes back to the element that had it. Escape and a press on the scrim close it.
`busy` makes the panel inert while work runs. `ConfirmDialog` asks before an action. A press
outside does not close it. `tone="danger"` marks the risky choice, and `closeOnConfirm={false}`
keeps it open while async work runs. `Sheet` is the same modal panel on the bottom edge on a
phone, or on the right edge beside the content. It follows the visual viewport, so pinch zoom
cannot push it away. `DialogRootRaw` and `DialogPopupRaw` are the escape hatch for a dialog that
owns its geometry, such as the command palette or the phone command composer. They keep the
scrim, the focus trap, Escape and return focus, and take the panel's classes from the caller.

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
`Toaster` renders the queue and is mounted once in the root layout. `Spinner` sits inside a
control or a line that waits. `EmptyState` stands in for a list with nothing to show, with one
recovery action.

Lists. `CommandRoot`, `CommandInput`, `CommandList`, `CommandGroup`, `CommandHeading` and
`CommandItem` build a search box over rows, as a combobox and a listbox. The list does not filter
or rank. The caller renders the rows it wants, in order. Up and Down move the active row, Home
and End jump, Enter runs it, and the pointer moves it too. A new query starts at the first row,
and the active row scrolls into view. `ScrollArea` is a scrolling box with a thin overlay bar,
and `useMiniScrollbar` adds the same bar to any scrolling element.

Display. `Badge` holds a short word about a thing, such as its kind or size, as a `soft` chip or
an `outline` mark. `Kbd` is a keycap.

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
