import {
  createContext,
  useContext,
  useId,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { cx } from "./cx";
import { createCommandStore, type CommandStore } from "./commandStore";

interface CommandContextValue {
  store: CommandStore;
  listId: string;
}

const CommandContext = createContext<CommandContextValue | null>(null);

function useCommand(): CommandContextValue {
  const context = useContext(CommandContext);
  if (!context) throw new Error("Command parts must sit inside CommandRoot");
  return context;
}

export interface CommandRootProps {
  children: ReactNode;
  /** Arrow keys wrap from the last row to the first and back. */
  loop?: boolean;
  /**
   * Runs before the list handles a key. Call preventDefault to keep the key
   * from moving the highlight or running the active row.
   */
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Layout only: flex layout of the input, list and footer. */
  className?: string;
}

/**
 * A search box over a list of rows, as a combobox and a listbox. It does not
 * filter or rank. The caller renders the rows it wants, in order, and the
 * list keeps one row active: Up and Down move it, Home and End jump, Enter
 * runs it, and the pointer moves it too. A new query starts at the first row.
 */
export function CommandRoot({ children, loop = false, onKeyDown, className }: CommandRootProps) {
  const [store] = useState(createCommandStore);
  const setRoot = useCallback((node: HTMLDivElement | null) => store.setRoot(node), [store]);
  const listId = useId();
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        store.move(1, loop);
        break;
      case "ArrowUp":
        event.preventDefault();
        store.move(-1, loop);
        break;
      case "Home":
        event.preventDefault();
        store.edge("first");
        break;
      case "End":
        event.preventDefault();
        store.edge("last");
        break;
      case "Enter":
        event.preventDefault();
        store.run();
        break;
    }
  };
  return (
    <CommandContext.Provider value={{ store, listId }}>
      <div ref={setRoot} onKeyDown={handleKeyDown} className={className}>
        {children}
      </div>
    </CommandContext.Provider>
  );
}

type NativeInput = Omit<
  ComponentPropsWithoutRef<"input">,
  "value" | "onChange" | "role" | "aria-controls" | "aria-activedescendant" | "className"
>;

export interface CommandInputProps extends NativeInput {
  value: string;
  onValueChange: (value: string) => void;
  "aria-label": string;
  ref?: Ref<HTMLInputElement>;
}

/** The search box. Each new value makes the first row active. */
export function CommandInput({ value, onValueChange, ref, ...input }: CommandInputProps) {
  const { store, listId } = useCommand();
  const activeId = useSyncExternalStore(store.subscribe, store.activeId, () => undefined);
  useLayoutEffect(() => {
    store.selectFirst();
  }, [store, value]);
  return (
    <input
      {...input}
      ref={ref}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      role="combobox"
      aria-expanded
      aria-autocomplete="list"
      aria-controls={listId}
      aria-activedescendant={activeId}
      className={cx(
        "h-full min-w-0 flex-1 bg-transparent font-chrome text-base text-text outline-none",
        "placeholder:text-text-faint md:text-ui-lg",
      )}
    />
  );
}

export interface CommandListProps {
  children: ReactNode;
  "aria-label": string;
  "aria-busy"?: boolean;
}

/** The scrolling listbox of rows. */
export function CommandList({ children, ...aria }: CommandListProps) {
  const { listId } = useCommand();
  return (
    <div
      {...aria}
      id={listId}
      role="listbox"
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
    >
      {children}
    </div>
  );
}

const HEADING = "px-2 pt-2.5 pb-1 font-chrome text-ui-xs font-medium text-text-muted select-none";

/** A titled run of rows. */
export function CommandGroup({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <div role="presentation" data-command-group="">
      <div id={headingId} aria-hidden data-command-heading="" className={HEADING}>
        {heading}
      </div>
      <div role="group" aria-labelledby={headingId}>
        {children}
      </div>
    </div>
  );
}

/** A group title with no rows under it, such as a machine with no matches. */
export function CommandHeading({ children }: { children: ReactNode }) {
  return (
    <div role="presentation" className={HEADING}>
      {children}
    </div>
  );
}

export interface CommandItemProps {
  /** Unique among the rows. It identifies the active row. */
  value: string;
  onSelect: () => void;
  children: ReactNode;
  /** `row` lines up an icon, a label and hints. `block` holds free content. */
  layout?: "row" | "block";
  title?: string;
  "aria-label"?: string;
}

// A row is a little taller than a menu row, since it often holds a second
// line of detail. Coarse pointers get the touch target.
const ITEM_LAYOUT = {
  row: "flex min-h-9 items-center gap-2.5 px-2 py-1 pointer-coarse:min-h-touch",
  block: "block px-2 py-1.5",
} as const;

/** One row. Active rows carry data-selected, for group-data-selected styles inside. */
export function CommandItem({
  value,
  onSelect,
  children,
  layout = "row",
  ...props
}: CommandItemProps) {
  const { store } = useCommand();
  const id = useId();
  const selected = useSyncExternalStore(
    store.subscribe,
    () => store.active() === value,
    () => false,
  );
  useLayoutEffect(() => {
    store.register(value, id);
    store.schedule();
    return () => {
      store.unregister(value, id);
      store.schedule();
    };
  }, [store, value, id]);
  return (
    <div
      {...props}
      id={id}
      role="option"
      aria-selected={selected}
      data-command-item=""
      data-value={value}
      data-selected={selected ? "" : undefined}
      onPointerMove={() => store.set(value)}
      onClick={onSelect}
      className={cx(
        "group cursor-pointer rounded-control font-chrome text-ui-md text-text outline-none",
        "select-none",
        "data-selected:bg-surface-hover data-selected:text-text-strong",
        ITEM_LAYOUT[layout],
      )}
    >
      {children}
    </div>
  );
}
