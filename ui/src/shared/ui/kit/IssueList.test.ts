import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IssueList, type IssueListProps } from "./IssueList";

function render(props: IssueListProps): string {
  return renderToStaticMarkup(createElement(IssueList, props));
}

describe("IssueList", () => {
  it("renders nothing without issues", () => {
    expect(render({ issues: [] })).toBe("");
  });

  it("lists each issue with its severity in words, the path and the message", () => {
    const markup = render({
      issues: [
        { severity: "error", path: "colors.text", message: "Not a color." },
        { severity: "warning", message: "Low contrast." },
      ],
      "aria-label": "Problems",
    });
    expect(markup).toContain('aria-label="Problems"');
    expect(markup.match(/<li /g)).toHaveLength(2);
    expect(markup).toContain('<span class="sr-only">Error:</span>');
    expect(markup).toContain('<span class="sr-only">Warning:</span>');
    expect(markup).toContain(">colors.text</code>");
    expect(markup).toContain(">Not a color.</span>");
    // A warning has no path, so no code element for it.
    expect(markup.match(/<code /g)).toHaveLength(1);
    // Icons are decorative. The words carry the severity.
    expect(markup.match(/<svg [^>]*aria-hidden="true"/g)).toHaveLength(2);
  });

  it("picks its scroll height by size", () => {
    const issues = [{ severity: "error" as const, message: "Broken." }];
    expect(render({ issues })).toContain("max-h-48");
    expect(render({ issues, size: "md" })).toContain("max-h-56");
  });
});
