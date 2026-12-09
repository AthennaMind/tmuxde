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
import { defaultToolbarKeys } from "./settingsStore";
import { getDefaultFontSize } from "@/features/terminal/terminalStore";

describe("settings registry", () => {
  it("holds the keys of the plan", () => {
    expect(SETTINGS_KEYS).toHaveLength(30);
    expect(SETTINGS_KEYS.filter((key) => SETTINGS[key].scope === "device").sort()).toEqual([
      "appearance.darkTheme",
      "appearance.lightTheme",
      "appearance.reduceMotion",
      "appearance.theme",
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
    expectTypeOf<Settings["terminal.fontWeight"]>().toEqualTypeOf<400 | 500 | 600 | 700>();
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
