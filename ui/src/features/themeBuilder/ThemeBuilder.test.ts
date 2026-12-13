import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "@/features/theming/builtinThemes";
import {
  THEME_BUILDER_KEY,
  openSession,
  storedSessionText,
  type BuilderSession,
} from "./builderSession";
import type { BuilderTarget } from "./builderTypes";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

const day: ThemeEntry = { id: "day", name: "Day", scheme: "light", pair: "night" };
const night: ThemeEntry = { id: "night", name: "Night", scheme: "dark", pair: "day" };

function session(target: BuilderTarget, themes: ThemeEntry[] = []): BuilderSession {
  return openSession(target, {
    themes,
    selection: { darkTheme: TMUXDE_DARK_ID, lightTheme: TMUXDE_LIGHT_ID },
    screen: "dark",
  });
}

/**
 * A server render reads the stores' initial state, so the session goes in
 * storage first and the builder loads fresh over it.
 */
async function render(layout: "desktop" | "phone", stored: BuilderSession | null): Promise<string> {
  const items = new Map<string, string>();
  if (stored) items.set(THEME_BUILDER_KEY, storedSessionText(stored, ""));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
  vi.resetModules();
  const [{ createElement }, { renderToStaticMarkup }, { ThemeBuilder }] = await Promise.all([
    import("react"),
    import("react-dom/server"),
    import("./ThemeBuilder"),
  ]);
  return renderToStaticMarkup(
    createElement(ThemeBuilder, {
      layout,
      onBack: layout === "phone" ? () => {} : undefined,
      onClose: () => {},
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ThemeBuilder", () => {
  it("offers a way in when nothing is open", async () => {
    const markup = await render("desktop", null);
    expect(markup).toContain("No theme open");
    expect(markup).toContain(">New theme</button>");
    expect(markup).toContain(">Customize current theme</button>");
  });

  it("shows the header, the control column and the preview on desktop", async () => {
    const markup = await render("desktop", session({ kind: "new" }));
    expect(markup).toContain('aria-label="Theme name"');
    expect(markup).toContain('value="New theme"');
    expect(markup).toContain(">Dark</span>");
    expect(markup).toContain(">Make pair</button>");
    for (const label of ["Undo", "Redo", "Compare with saved", "Inspect", "Preview on app"]) {
      expect(markup).toContain(`aria-label="${label}"`);
    }
    expect(markup).toContain(">Discard</button>");
    expect(markup).toContain(">Save</button>");
    expect(markup).toContain('aria-label="More theme actions"');
    expect(markup).toContain('aria-label="Theme controls"');
    expect(markup).toContain('aria-label="Preview"');
    // No Back on desktop. The tab closes the builder.
    expect(markup).not.toContain("Theming, back");
  });

  it("switches schemes for a pair and stacks the preview on a phone", async () => {
    const markup = await render(
      "phone",
      session({ kind: "theme", themeId: "night" }, [night, day]),
    );
    expect(markup).toContain('aria-label="Theming, back"');
    expect(markup).toContain('aria-label="Scheme of the pair"');
    expect(markup).not.toContain(">Make pair</button>");
    expect(markup).toContain('aria-label="Show preview"');
    expect(markup).not.toContain('aria-label="Theme controls"');
  });
});
