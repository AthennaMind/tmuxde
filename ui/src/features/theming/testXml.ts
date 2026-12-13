import type { XmlElementLike } from "./terminalImport";

/**
 * A small XML reader for tests, since Node has no DOMParser. It knows
 * elements, text, self closing tags, the prolog, a DOCTYPE, comments and
 * the five named entities. Text is the joined text of every descendant,
 * as a DOM's `textContent`. Mismatched or unclosed tags give null, like a
 * parse error.
 */

interface TestElement {
  tagName: string;
  children: TestElement[];
  textContent: string;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => ENTITIES[name]!);
}

export function parseTestXml(text: string): XmlElementLike | null {
  const body = text
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const tokens = body.match(/<\/?[A-Za-z][^>]*>|[^<]+/g) ?? [];
  if (tokens.join("") !== body) return null;
  const root: TestElement = { tagName: "#document", children: [], textContent: "" };
  const stack: TestElement[] = [root];
  for (const token of tokens) {
    const top = stack.at(-1)!;
    if (token.startsWith("</")) {
      const closed = stack.pop();
      if (!closed || closed === root || closed.tagName !== token.slice(2, -1).trim()) return null;
      stack.at(-1)!.textContent += closed.textContent;
    } else if (token.startsWith("<")) {
      const element: TestElement = {
        tagName: /^<([A-Za-z][\w.-]*)/.exec(token)![1]!,
        children: [],
        textContent: "",
      };
      top.children.push(element);
      if (!token.endsWith("/>")) stack.push(element);
    } else {
      top.textContent += decode(token);
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) return null;
  return root.children[0]!;
}
