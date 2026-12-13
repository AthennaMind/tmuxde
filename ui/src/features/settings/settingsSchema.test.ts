import { describe, expect, expectTypeOf, it } from "vitest";
import {
  SETTINGS,
  SETTINGS_KEYS,
  diffFromDefaults,
  explicitSettingKeys,
  parseSettingValue,
  parseSettingsText,
  resolveSettings,
  settingDefault,
  validateSettingsDocument,
  type Settings,
} from "./settingsSchema";
import { DEFAULT_EDITOR_SETTINGS, defaultToolbarKeys } from "./settingsStore";
import { getDefaultFontSize } from "@/features/terminal/terminalStore";
import { THEME_FONT_WEIGHTS, type ThemeFontWeight } from "@/protocol";

describe("settings registry", () => {
  it("holds the keys of the plan", () => {
    expect(SETTINGS_KEYS).toHaveLength(53);
    expect(SETTINGS_KEYS.filter((key) => SETTINGS[key].scope === "device").sort()).toEqual([
      "appearance.darkTheme",
      "appearance.density",
      "appearance.lightTheme",
      "appearance.reduceMotion",
      "appearance.theme",
      "appearance.uiScale",
      "editor.zoom",
      "terminal.fontSize",
      "terminal.gpuRendering",
      "terminal.theme",
    ]);
  });

  it("defaults the theme choice to tmuxde", () => {
    expect(settingDefault("appearance.theme")).toBe("dark");
    expect(settingDefault("appearance.darkTheme")).toBe("tmuxdeDark");
    expect(settingDefault("appearance.lightTheme")).toBe("tmuxdeLight");
    expect(settingDefault("terminal.theme")).toBe("tmuxde");
    expect(settingDefault("appearance.reduceMotion")).toBe("system");
  });

  it("takes theme ids by pattern, so user themes fit", () => {
    expect(parseSettingValue("appearance.darkTheme", "deepSea")).toBe("deepSea");
    expect(parseSettingValue("appearance.lightTheme", "solarizedLight")).toBe("solarizedLight");
    for (const bad of ["DeepSea", "deep-sea", "", "a".repeat(49), 3]) {
      expect(parseSettingValue("appearance.darkTheme", bad), String(bad)).toBeUndefined();
    }
    // Named palettes and user theme ids. Unknown names fall back at compile.
    for (const name of ["tmuxde", "nord", "tmuxdeLight", "deepSea", "Theme2"]) {
      expect(parseSettingValue("terminal.theme", name), name).toBe(name);
    }
    for (const bad of ["", "has space", "semi;colon", "a".repeat(65)]) {
      expect(parseSettingValue("terminal.theme", bad), bad).toBeUndefined();
    }
    expect(parseSettingValue("appearance.reduceMotion", "on")).toBe("on");
    expect(parseSettingValue("appearance.reduceMotion", "always")).toBeUndefined();
  });

  it("gives every key a section, label and description", () => {
    for (const key of SETTINGS_KEYS) {
      expect(SETTINGS[key].section, key).toBeTruthy();
      expect(SETTINGS[key].label, key).toBeTruthy();
      expect(SETTINGS[key].description, key).toBeTruthy();
    }
  });

  it("types values by key", () => {
    expectTypeOf<Settings["appearance.theme"]>().toEqualTypeOf<"light" | "dark" | "system">();
    expectTypeOf<Settings["appearance.reduceMotion"]>().toEqualTypeOf<"system" | "on" | "off">();
    expectTypeOf<Settings["appearance.darkTheme"]>().toEqualTypeOf<string>();
    expectTypeOf<Settings["terminal.fontWeight"]>().toEqualTypeOf<ThemeFontWeight>();
    expectTypeOf<Settings["editor.lineHeight"]>().toEqualTypeOf<number | null>();
    expectTypeOf<Settings["appearance.fontFamily"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Settings["appearance.density"]>().toEqualTypeOf<
      "compact" | "default" | "comfortable"
    >();
    expectTypeOf<Settings["touch.toolbarKeys"]>().toEqualTypeOf<string[]>();
    expectTypeOf<Settings["terminal.cursorBlink"]>().toEqualTypeOf<boolean>();
  });

  it("takes the font size default from the device", () => {
    expect(settingDefault("terminal.fontSize")).toBe(getDefaultFontSize());
  });

  it("defaults the toolbar to the visible default keys", () => {
    expect(settingDefault("touch.toolbarKeys")).toEqual(
      defaultToolbarKeys.filter((key) => key.visible).map((key) => key.id),
    );
  });
});

describe("customization keys", () => {
  it("default to today's look and behavior", () => {
    expect(
      Object.fromEntries(
        [
          "editor.fontFamily",
          "editor.lineHeight",
          "editor.letterSpacing",
          "editor.ligatures",
          "editor.fontWeight",
          "terminal.fontWeight",
          "terminal.boldWeight",
          "terminal.lineHeight",
          "terminal.letterSpacing",
          "terminal.minimumContrastRatio",
          "terminal.cursorInactiveStyle",
          "terminal.boldIsBright",
          "appearance.fontFamily",
          "appearance.uiScale",
          "appearance.density",
        ].map((key) => [key, settingDefault(key as keyof Settings)]),
      ),
    ).toEqual({
      "editor.fontFamily": '"Cascadia Code", "IBM Plex Mono", monospace',
      // Unset: each view keeps its own leading.
      "editor.lineHeight": null,
      "editor.letterSpacing": 0,
      "editor.ligatures": true,
      "editor.fontWeight": 600,
      "terminal.fontWeight": 600,
      "terminal.boldWeight": 700,
      "terminal.lineHeight": 1.15,
      "terminal.letterSpacing": 0,
      // xterm has used 4.5 since before settings.
      "terminal.minimumContrastRatio": 4.5,
      "terminal.cursorInactiveStyle": "outline",
      "terminal.boldIsBright": true,
      // Unset: the theme's chrome and sans faces.
      "appearance.fontFamily": null,
      "appearance.uiScale": 1,
      "appearance.density": "default",
    });
  });

  it("puts editor behavior in the Editor section with Monaco's options of today", () => {
    const keys = SETTINGS_KEYS.filter((key) => SETTINGS[key].section === "Editor");
    expect(keys.sort()).toEqual(
      Object.keys(DEFAULT_EDITOR_SETTINGS)
        .map((field) => `editor.${field}`)
        .sort(),
    );
    for (const key of keys) expect(SETTINGS[key].scope, key).toBe("user");
    expect(resolveSettings({})["editor.stickyScroll"]).toBe(true);
    expect(resolveSettings({})["editor.minimap"]).toBe(false);
    expect(resolveSettings({})["editor.tabSize"]).toBe(2);
  });

  it("puts each key in the section and scope of the plan", () => {
    const placed = (key: keyof Settings) => [SETTINGS[key].section, SETTINGS[key].scope];
    expect(placed("editor.fontFamily")).toEqual(["Text", "user"]);
    expect(placed("terminal.boldWeight")).toEqual(["Text", "user"]);
    expect(placed("terminal.minimumContrastRatio")).toEqual(["Terminal", "user"]);
    expect(placed("terminal.boldIsBright")).toEqual(["Terminal", "user"]);
    expect(placed("appearance.fontFamily")).toEqual(["Text", "user"]);
    expect(placed("appearance.uiScale")).toEqual(["Appearance", "device"]);
    expect(placed("appearance.density")).toEqual(["Appearance", "device"]);
  });

  it("takes weights 100 to 900 in steps of 100", () => {
    for (const key of [
      "terminal.fontWeight",
      "editor.fontWeight",
      "terminal.boldWeight",
    ] as const) {
      for (const weight of THEME_FONT_WEIGHTS) {
        expect(parseSettingValue(key, weight), `${key} ${weight}`).toBe(weight);
      }
      for (const bad of [0, 50, 450, 1000, "600"]) {
        expect(parseSettingValue(key, bad), `${key} ${bad}`).toBeUndefined();
      }
    }
  });

  it("keeps numbers in range", () => {
    const cases: [keyof Settings, unknown[], unknown[]][] = [
      ["terminal.lineHeight", [1, 1.4, 2], [0.9, 2.1, "1.2"]],
      ["editor.lineHeight", [1, 1.6, 2], [0.5, 3, null]],
      ["terminal.letterSpacing", [-0.05, 0, 0.2], [-0.06, 0.21]],
      ["editor.letterSpacing", [-0.05, 0.1, 0.2], [-1, 1]],
      ["terminal.minimumContrastRatio", [1, 4.5, 21], [0.5, 22]],
      ["appearance.uiScale", [0.85, 1, 1.3], [0.8, 1.31]],
      ["editor.tabSize", [1, 4, 8], [0, 9, 2.5]],
    ];
    for (const [key, good, bad] of cases) {
      for (const value of good)
        expect(parseSettingValue(key, value), `${key} ${value}`).toBe(value);
      for (const value of bad) {
        expect(parseSettingValue(key, value), `${key} ${String(value)}`).toBeUndefined();
      }
    }
  });

  it("takes only the listed choices", () => {
    expect(parseSettingValue("appearance.density", "comfortable")).toBe("comfortable");
    expect(parseSettingValue("appearance.density", "tiny")).toBeUndefined();
    expect(parseSettingValue("terminal.cursorInactiveStyle", "none")).toBe("none");
    expect(parseSettingValue("terminal.cursorInactiveStyle", "blink")).toBeUndefined();
    expect(parseSettingValue("editor.lineNumbers", "relative")).toBe("relative");
    expect(parseSettingValue("editor.lineNumbers", "interval")).toBeUndefined();
    expect(parseSettingValue("editor.renderWhitespace", "trailing")).toBe("trailing");
    expect(parseSettingValue("editor.cursorStyle", "block-outline")).toBe("block-outline");
    expect(parseSettingValue("editor.cursorBlinking", "phase")).toBe("phase");
    expect(parseSettingValue("editor.cursorBlinking", "fast")).toBeUndefined();
  });

  it("reads font lists into the quoted form and refuses CSS", () => {
    for (const key of [
      "terminal.fontFamily",
      "editor.fontFamily",
      "appearance.fontFamily",
    ] as const) {
      expect(parseSettingValue(key, "'Fira Code', monospace"), key).toBe('"Fira Code", monospace');
      expect(parseSettingValue(key, "Inter"), key).toBe('"Inter"');
      for (const bad of ["url(x.woff2)", "a; color: red", "x{}", "", 3]) {
        expect(parseSettingValue(key, bad), `${key} ${String(bad)}`).toBeUndefined();
      }
    }
  });

  it("never stores null for an unset key", () => {
    const { issues } = validateSettingsDocument({
      "editor.lineHeight": null,
      "appearance.fontFamily": null,
    });
    expect(issues.map((issue) => [issue.path, issue.severity])).toEqual([
      ["editor.lineHeight", "error"],
      ["appearance.fontFamily", "error"],
    ]);
    expect(diffFromDefaults(resolveSettings({}))).toEqual({});
    expect(explicitSettingKeys({ "editor.lineHeight": null }).size).toBe(0);
  });
});

describe("resolveSettings", () => {
  it("gives every default for an empty document", () => {
    const settings = resolveSettings({});
    for (const key of SETTINGS_KEYS) expect(settings[key], key).toEqual(settingDefault(key));
  });

  it("takes valid document values and ignores wrong types", () => {
    const settings = resolveSettings({
      "terminal.cursorBlink": false,
      "terminal.scrollback": "lots",
      "terminal.fontWeight": 650,
      "appearance.theme": "light",
    });
    expect(settings["terminal.cursorBlink"]).toBe(false);
    expect(settings["terminal.scrollback"]).toBe(5000);
    expect(settings["terminal.fontWeight"]).toBe(600);
    expect(settings["appearance.theme"]).toBe("light");
  });

  it("lets device values win for device keys only", () => {
    const settings = resolveSettings(
      { "terminal.fontSize": 18, "terminal.cursorStyle": "bar" },
      { "terminal.fontSize": 12, "terminal.cursorStyle": "underline", "editor.zoom": 9 },
    );
    expect(settings["terminal.fontSize"]).toBe(12);
    // Device overrides never reach a user key.
    expect(settings["terminal.cursorStyle"]).toBe("bar");
    // Out of range device value falls through to the default.
    expect(settings["editor.zoom"]).toBe(1);
  });

  it("falls back to the document for a device key this browser never set", () => {
    expect(resolveSettings({ "terminal.fontSize": 18 }, {})["terminal.fontSize"]).toBe(18);
  });

  it("uses the document theme choice as the default for devices without their own", () => {
    const document = {
      "appearance.theme": "light",
      "appearance.lightTheme": "paper",
      "terminal.theme": "nord",
    };
    const fresh = resolveSettings(document, {});
    expect(fresh["appearance.theme"]).toBe("light");
    expect(fresh["appearance.lightTheme"]).toBe("paper");
    expect(fresh["terminal.theme"]).toBe("nord");
    const own = resolveSettings(document, {
      "appearance.theme": "dark",
      "terminal.theme": "tmuxde",
    });
    expect(own["appearance.theme"]).toBe("dark");
    expect(own["appearance.lightTheme"]).toBe("paper");
    expect(own["terminal.theme"]).toBe("tmuxde");
  });

  it("keeps toolbar ids in toolbar order and drops unknown ones", () => {
    const settings = resolveSettings({ "touch.toolbarKeys": ["at", "removed", "tab", "at"] });
    expect(settings["touch.toolbarKeys"]).toEqual(["tab", "at"]);
  });
});

describe("diffFromDefaults", () => {
  it("is empty for defaults", () => {
    expect(diffFromDefaults(resolveSettings({}))).toEqual({});
  });

  it("round trips through resolveSettings", () => {
    const document = {
      "terminal.fontWeight": 500,
      "changes.filterPatterns": "*.md",
      "changes.filterMode": "only",
      "touch.gesture.pinchToZoom": false,
      "touch.toolbarKeys": ["tab", "esc", "at"],
    };
    const settings = resolveSettings(document);
    expect(diffFromDefaults(settings)).toEqual(document);
    expect(resolveSettings(diffFromDefaults(settings))).toEqual(settings);
  });

  it("leaves device keys out", () => {
    const settings = {
      ...resolveSettings({}),
      "terminal.fontSize": 20,
      "editor.zoom": 1.5,
      "appearance.theme": "system" as const,
      "terminal.theme": "nord",
    };
    expect(diffFromDefaults(settings)).toEqual({});
  });
});

describe("explicitSettingKeys", () => {
  it("lists keys set to a valid value, even the default", () => {
    const keys = explicitSettingKeys(
      { "terminal.fontWeight": 600, "editor.fontWeight": 9, "future.thing": 1 },
      { "terminal.fontSize": 14 },
    );
    expect([...keys].sort()).toEqual(["terminal.fontSize", "terminal.fontWeight"]);
  });

  it("counts device values only for device keys", () => {
    const keys = explicitSettingKeys({}, { "terminal.fontFamily": "Fira Code" });
    expect(keys.size).toBe(0);
  });
});

describe("validateSettingsDocument", () => {
  it("keeps unknown keys and warns about them", () => {
    const input = { "terminal.cursorBlink": false, "future.thing": 3 };
    const { document, issues } = validateSettingsDocument(input);
    expect(document).toEqual(input);
    expect(issues).toEqual([
      expect.objectContaining({ severity: "warning", path: "future.thing" }),
    ]);
  });

  it("reports wrong types as errors that resolve ignores", () => {
    const { document, issues } = validateSettingsDocument({
      "terminal.scrollback": 50,
      "appearance.theme": "blue",
    });
    expect(issues.map((issue) => [issue.path, issue.severity])).toEqual([
      ["terminal.scrollback", "error"],
      ["appearance.theme", "error"],
    ]);
    expect(resolveSettings(document)["terminal.scrollback"]).toBe(5000);
    expect(resolveSettings(document)["appearance.theme"]).toBe("dark");
  });

  it("rejects keys the server would refuse", () => {
    const { issues } = validateSettingsDocument({ Terminal: 1, "a..b": 2 });
    expect(issues.every((issue) => issue.severity === "error")).toBe(true);
    expect(issues).toHaveLength(2);
  });

  it("warns that a device key in the document is only a fallback", () => {
    const { issues } = validateSettingsDocument({ "terminal.fontSize": 16 });
    expect(issues).toEqual([
      expect.objectContaining({ severity: "warning", path: "terminal.fontSize" }),
    ]);
  });

  it("refuses anything but an object", () => {
    for (const input of [[], null, 3, "x"]) {
      const { document, issues } = validateSettingsDocument(input);
      expect(document).toEqual({});
      expect(issues[0]?.severity).toBe("error");
    }
  });

  it("parses text and reports broken JSON", () => {
    expect(parseSettingsText('{"files.wrapLines": true}')).toMatchObject({
      document: { "files.wrapLines": true },
      issues: [],
      valid: true,
    });
    const broken = parseSettingsText("{");
    expect(broken.valid).toBe(false);
    expect(broken.issues[0]?.message).toMatch(/^Invalid JSON/);
  });
});
