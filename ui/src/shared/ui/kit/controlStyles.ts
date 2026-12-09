// Shared look of text like controls, so TextInput and the Select trigger
// restyle in one place. Height and text size come from each control's sizes.
// Width comes from the wrapper the caller sizes, so it never fights a class.
// The border is `line-control`, so a theme can raise control contrast alone.
export const controlFrame =
  "w-full min-w-0 rounded-control border border-line-control bg-surface-sunken px-2.5 " +
  "font-chrome text-text " +
  "transition-[border-color,background-color] duration-150 ease-out " +
  "placeholder:text-text-faint hover:border-text-faint motion-reduce:transition-none " +
  "aria-invalid:border-signal-failed data-invalid:border-signal-failed " +
  "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed " +
  "data-disabled:opacity-50";

// Coarse pointers get a 44px target. Phones get 16px text, because iOS zooms
// into inputs under 16px.
export const controlSize = {
  sm: "h-row text-base md:text-ui-md pointer-coarse:h-touch",
  md: "h-control text-base md:text-ui-md pointer-coarse:h-touch",
  lg: "h-touch text-base",
} as const;

export type ControlSize = keyof typeof controlSize;

export const fieldLabel = "font-chrome text-ui-md font-medium text-text";

export const fieldHint = "text-ui-sm text-text-muted";

export const fieldError = "text-ui-sm text-signal-failed";
