/**
 * Active row of a CommandList, kept outside React state. Rows read it with
 * useSyncExternalStore, so moving the highlight renders only the two rows
 * that change and never the list or its parent.
 */
export interface CommandStore {
  subscribe: (listener: () => void) => () => void;
  active: () => string | null;
  activeId: () => string | undefined;
  set: (value: string | null, scroll?: boolean) => void;
  register: (value: string, id: string) => void;
  unregister: (value: string, id: string) => void;
  /** After rows mount or unmount: keep the active row, or fall back to the first. */
  schedule: () => void;
  selectFirst: () => void;
  move: (step: 1 | -1, loop: boolean) => void;
  edge: (which: "first" | "last") => void;
  /** Runs the active row, as a click on it would. */
  run: () => void;
  /** The element that holds the rows. Read only in events and effects. */
  setRoot: (root: HTMLElement | null) => void;
}

const ITEM = "[data-command-item]";

export function createCommandStore(): CommandStore {
  let root: HTMLElement | null = null;
  let active: string | null = null;
  let pending = false;
  const ids = new Map<string, string>();
  const listeners = new Set<() => void>();

  const items = (): HTMLElement[] => (root ? [...root.querySelectorAll<HTMLElement>(ITEM)] : []);

  const element = (value: string | null): HTMLElement | undefined =>
    value === null ? undefined : items().find((item) => item.dataset.value === value);

  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** The group heading too, when the row opens its group. */
  const scrollIntoView = (item: HTMLElement | undefined) => {
    if (!item) return;
    const group = item.closest<HTMLElement>("[data-command-group]");
    if (group && group.querySelector(ITEM) === item) {
      group
        .querySelector<HTMLElement>("[data-command-heading]")
        ?.scrollIntoView({ block: "nearest" });
    }
    item.scrollIntoView({ block: "nearest" });
  };

  const set = (value: string | null, scroll = false) => {
    if (value === active) return;
    active = value;
    notify();
    if (scroll) scrollIntoView(element(value));
  };

  // The first row may already be active while the list sits scrolled down
  // after a wheel, so it scrolls into view even when nothing else changes.
  const selectFirst = () => {
    const first = items()[0]?.dataset.value ?? null;
    if (first !== null && first === active) scrollIntoView(element(first));
    else set(first, true);
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    active: () => active,
    activeId: () => (active === null ? undefined : ids.get(active)),
    set,
    register(value, id) {
      ids.set(value, id);
    },
    unregister(value, id) {
      if (ids.get(value) === id) ids.delete(value);
    },
    schedule() {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (!element(active)) selectFirst();
        else notify();
      });
    },
    selectFirst,
    move(step, loop) {
      const list = items();
      if (!list.length) return;
      const index = list.findIndex((item) => item.dataset.value === active);
      let next = index + step;
      if (index < 0) next = step === 1 ? 0 : list.length - 1;
      else if (next < 0) next = loop ? list.length - 1 : 0;
      else if (next >= list.length) next = loop ? 0 : list.length - 1;
      set(list[next]!.dataset.value ?? null, true);
    },
    edge(which) {
      const list = items();
      const item = which === "first" ? list[0] : list[list.length - 1];
      set(item?.dataset.value ?? null, true);
    },
    run() {
      element(active)?.click();
    },
    setRoot(node) {
      root = node;
    },
  };
}
