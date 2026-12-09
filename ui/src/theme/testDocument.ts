/**
 * A small stand in for `document`, for tests of the pre paint script and the
 * theme stores. The unit suite runs in Node without a DOM. It covers what
 * those modules touch: root classes and color scheme, head children, style
 * and meta elements, and lookups by id and by `meta[name="theme-color"]`.
 */

export interface TestElement {
  tagName: string;
  id: string;
  name: string;
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  remove(): void;
}

export interface TestDocument {
  documentElement: {
    classList: {
      add(...names: string[]): void;
      remove(...names: string[]): void;
      contains(name: string): boolean;
      toggle(name: string, force?: boolean): boolean;
    };
    style: { colorScheme: string };
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
  };
  head: { children: TestElement[]; appendChild(element: TestElement): TestElement };
  body: object;
  createElement(tag: string): TestElement;
  getElementById(id: string): TestElement | null;
  querySelector(selector: string): TestElement | null;
  /** Root classes, for assertions. */
  classes: Set<string>;
}

export function createTestDocument(): TestDocument {
  const classes = new Set<string>();
  const rootAttributes = new Map<string, string>();
  const children: TestElement[] = [];

  const head = {
    children,
    appendChild(element: TestElement) {
      children.push(element);
      return element;
    },
  };

  const createElement = (tag: string): TestElement => {
    const attributes = new Map<string, string>();
    const element: TestElement = {
      tagName: tag.toUpperCase(),
      id: "",
      name: "",
      textContent: null,
      setAttribute(name, value) {
        if (name === "name") element.name = value;
        if (name === "id") element.id = value;
        attributes.set(name, value);
      },
      getAttribute(name) {
        if (name === "name") return element.name || null;
        if (name === "id") return element.id || null;
        return attributes.get(name) ?? null;
      },
      remove() {
        const index = children.indexOf(element);
        if (index >= 0) children.splice(index, 1);
      },
    };
    return element;
  };

  return {
    classes,
    documentElement: {
      classList: {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
        toggle: (name, force) => {
          const on = force ?? !classes.has(name);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
      },
      style: { colorScheme: "" },
      setAttribute: (name, value) => void rootAttributes.set(name, value),
      getAttribute: (name) => rootAttributes.get(name) ?? null,
    },
    head,
    body: {},
    createElement,
    getElementById: (id) => children.find((element) => element.id === id) ?? null,
    querySelector: (selector) => {
      const meta = /^meta\[name="([\w-]+)"\]$/.exec(selector);
      if (!meta) throw new Error(`Test document cannot select ${selector}`);
      return (
        children.find((element) => element.tagName === "META" && element.name === meta[1]) ?? null
      );
    },
  };
}

/** A meta element as index.html declares it. */
export function addMetaTag(document: TestDocument, name: string, content: string): TestElement {
  const meta = document.createElement("meta");
  meta.setAttribute("name", name);
  meta.setAttribute("content", content);
  return document.head.appendChild(meta);
}

/** A Storage backed by a map. */
export function createTestStorage(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}
