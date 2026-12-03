// Shared look of text like controls, so TextInput and the Select trigger
// restyle in one place. Height and text size come from each control's sizes.
// Width comes from the wrapper the caller sizes, so it never fights a class.
export const controlFrame =
  "w-full min-w-0 rounded-lg border border-line-strong bg-surface-sunken px-3 text-text " +
  "transition-[border-color,background-color] duration-150 ease-out " +
  "placeholder:text-text-faint hover:border-text-faint motion-reduce:transition-none " +
  "aria-invalid:border-signal-failed data-invalid:border-signal-failed " +
  "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed " +
  "data-disabled:opacity-50";

// Coarse pointers get a 44px target. Phones get 16px text, because iOS zooms
// into inputs under 16px.
export const controlSize = {
  sm: "h-8 text-base md:text-sm pointer-coarse:h-11",
  md: "h-9 text-base md:text-sm pointer-coarse:h-11",
  lg: "h-11 text-base",
} as const;

export type ControlSize = keyof typeof controlSize;

export const fieldLabel = "text-sm font-medium text-text";

export const fieldHint = "text-xs leading-5 text-text-muted";

export const fieldError = "text-xs leading-5 text-signal-failed";
