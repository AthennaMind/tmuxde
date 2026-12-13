import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { toHex } from "@/shared/color";

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock("mermaid", () => ({ default: mermaid }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

function mockDocument() {
  const containers: {
    style: { cssText: string };
    setAttribute: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal("document", {
    body: { append: vi.fn() },
    createElement: () => {
      const container = {
        style: { cssText: "" },
        setAttribute: vi.fn(),
        remove: vi.fn(),
      };
      containers.push(container);
      return container;
    },
  });
  return containers;
}

describe("renderMermaid", () => {
  it("serializes theme changes and produces inert SVG image URLs", async () => {
    const containers = mockDocument();
    const { renderMermaid } = await import("./mermaid");
    let finish!: (value: { svg: string }) => void;
    mermaid.render.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mermaid.render.mockResolvedValueOnce({ svg: "<svg>light</svg>" });
    const dark = renderMermaid("flowchart LR\nA --> B", { scheme: "dark" });
    const light = renderMermaid("sequenceDiagram\nA->>B: Hi", { scheme: "light" });
    await vi.waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));
    expect(mermaid.initialize).toHaveBeenCalledTimes(1);
    expect(mermaid.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        theme: "dark",
        securityLevel: "strict",
        htmlLabels: false,
        secure: expect.arrayContaining([
          "securityLevel",
          "dompurifyConfig",
          "themeCSS",
          "htmlLabels",
        ]),
      }),
    );
    finish({ svg: '<svg aria-label="A & B"/>' });
    expect(await dark).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg aria-label="A & B"/>')}`,
    );
    await light;
    expect(mermaid.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: "default" }),
    );
    expect(mermaid.render.mock.calls[0]?.[0]).not.toBe(mermaid.render.mock.calls[1]?.[0]);
    expect(containers).toHaveLength(2);
    for (const container of containers) {
      expect(container.remove).toHaveBeenCalledOnce();
    }
  });

  it("cleans up failed renders and lets later diagrams render", async () => {
    const containers = mockDocument();
    const { renderMermaid } = await import("./mermaid");
    mermaid.render.mockRejectedValueOnce(new Error("Invalid syntax"));
    mermaid.render.mockResolvedValueOnce({ svg: "<svg/>" });
    await expect(renderMermaid("invalid", { scheme: "dark" })).rejects.toThrow("Invalid syntax");
    await expect(renderMermaid("graph TD; A-->B", { scheme: "dark" })).resolves.toContain(
      "data:image/svg+xml",
    );
    for (const container of containers) {
      expect(container.remove).toHaveBeenCalledOnce();
    }
  });
});

describe("mermaid look", () => {
  const colors = {
    "surface.panel": { l: 0.3, c: 0, h: 0, alpha: 1 },
    text: { l: 0.95, c: 0, h: 0, alpha: 1 },
    brand: { l: 0.7, c: 0.15, h: 140, alpha: 0.5 },
  };

  function compiled(themeId: string, scheme: "dark" | "light" = "dark") {
    return { themeId, scheme, colors } as unknown as CompiledScheme;
  }

  it("keeps Mermaid's own look for the tmuxde themes", async () => {
    const { mermaidLook } = await import("./mermaid");
    expect(mermaidLook(compiled("tmuxdeDark"))).toEqual({ scheme: "dark" });
    expect(mermaidLook(compiled("tmuxdeLight", "light"))).toEqual({ scheme: "light" });
  });

  it("draws other themes from their tokens as opaque hex", async () => {
    const { mermaidLook } = await import("./mermaid");
    const look = mermaidLook(compiled("deepSea"));
    expect(look.scheme).toBe("dark");
    expect(look.variables).toMatchObject({
      darkMode: true,
      primaryColor: toHex(colors["surface.panel"]),
      primaryTextColor: toHex(colors.text),
    });
    expect(look.variables!.noteBorderColor).toMatch(/^#[0-9a-f]{6}$/);
    // A token the compile did not resolve still gives a valid color.
    expect(look.variables!.errorTextColor).toBe("#000000");
  });

  it("renders a themed look on Mermaid's base theme", async () => {
    mockDocument();
    const { renderMermaid } = await import("./mermaid");
    mermaid.render.mockResolvedValueOnce({ svg: "<svg/>" });
    await renderMermaid("graph TD; A-->B", {
      scheme: "dark",
      variables: { darkMode: true, primaryColor: "#303030" },
    });
    const [config] = mermaid.initialize.mock.calls.at(-1)!;
    expect(config).toMatchObject({
      theme: "base",
      themeVariables: { darkMode: true, primaryColor: "#303030" },
      secure: expect.arrayContaining(["theme", "themeVariables"]),
    });
  });

  it("passes no variables for Mermaid's own look", async () => {
    mockDocument();
    const { renderMermaid } = await import("./mermaid");
    mermaid.render.mockResolvedValueOnce({ svg: "<svg/>" });
    await renderMermaid("graph TD; A-->B", { scheme: "light" });
    const [config] = mermaid.initialize.mock.calls.at(-1)!;
    expect(config.theme).toBe("default");
    expect(config).not.toHaveProperty("themeVariables");
  });

  it("keys a render by every value of the look and nothing else", async () => {
    const { mermaidLook, mermaidLookKey } = await import("./mermaid");
    const look = { scheme: "dark" as const };
    expect(mermaidLookKey(look)).not.toBe(mermaidLookKey({ scheme: "light" }));
    expect(mermaidLookKey(look)).not.toBe(
      mermaidLookKey({ scheme: "dark", variables: { darkMode: true } }),
    );
    expect(
      mermaidLookKey({ scheme: "dark", variables: { darkMode: true, primaryColor: "#303030" } }),
    ).not.toBe(
      mermaidLookKey({ scheme: "dark", variables: { darkMode: true, primaryColor: "#404040" } }),
    );
    // A new object with the same values, as after a compile that changed
    // nothing Mermaid reads, keeps the key.
    expect(mermaidLookKey(look)).toBe(mermaidLookKey({ scheme: "dark" }));
    expect(mermaidLookKey(mermaidLook(compiled("deepSea")))).toBe(
      mermaidLookKey(mermaidLook(compiled("deepSea"))),
    );
  });

  it("skips a queued render whose caller left", async () => {
    const containers = mockDocument();
    const { MermaidRenderCancelled, renderMermaid } = await import("./mermaid");
    let finish!: (value: { svg: string }) => void;
    mermaid.render.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mermaid.render.mockResolvedValue({ svg: "<svg/>" });
    const first = renderMermaid("graph TD; A-->B", { scheme: "dark" });
    let gone = false;
    const second = renderMermaid("graph TD; B-->C", { scheme: "dark" }, () => gone);
    const third = renderMermaid("graph TD; C-->D", { scheme: "dark" });
    await vi.waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));
    gone = true;
    finish({ svg: "<svg/>" });
    await first;
    await expect(second).rejects.toBeInstanceOf(MermaidRenderCancelled);
    await expect(third).resolves.toContain("data:image/svg+xml");
    // The cancelled render never reached Mermaid and left no container.
    expect(mermaid.render).toHaveBeenCalledTimes(2);
    expect(mermaid.render.mock.calls.map(([, text]) => text)).toEqual([
      "graph TD; A-->B",
      "graph TD; C-->D",
    ]);
    expect(containers).toHaveLength(2);
  });
});
