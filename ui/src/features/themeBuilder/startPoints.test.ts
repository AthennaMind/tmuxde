import { describe, expect, it } from "vitest";
import { ThemeEntry } from "@/protocol";
import { parseColor } from "@/shared/color";
import { TMUXDE_DARK_ID, builtinTheme } from "@/features/theming/builtinThemes";
import { compileScheme, createThemeLibrary } from "@/features/theming/compileTheme";
import { contrastReport } from "@/features/theming/contrastReport";
import { blankStart, copyStart, fitImageSize, imageStart, paletteFromColors } from "./startPoints";

function compile(theme: ThemeEntry) {
  return compileScheme(createThemeLibrary([], theme), theme.id, theme.scheme);
}

/** A synthetic image: a dark field with bands of strong colors. RGBA bytes. */
function bands(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const colors: [number, number, number][] = [
    [214, 64, 69],
    [64, 160, 90],
    [70, 120, 220],
    [230, 180, 60],
  ];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      // Two thirds of the image is a deep blue gray background, a strip is light text.
      const [r, g, b] =
        x < (width * 2) / 3
          ? [20, 24, 32]
          : y < height / 6
            ? [225, 228, 235]
            : colors[Math.floor((y / height) * colors.length) % colors.length]!;
      pixels.set([r, g, b, 255], at);
    }
  }
  return pixels;
}

describe("image start", () => {
  it("scales an image to 256 on the long side and keeps its aspect", () => {
    expect(fitImageSize(1024, 512)).toEqual({ width: 256, height: 128 });
    expect(fitImageSize(300, 1200)).toEqual({ width: 64, height: 256 });
    expect(fitImageSize(100, 80)).toEqual({ width: 100, height: 80 });
    expect(fitImageSize(5000, 1)).toEqual({ width: 256, height: 1 });
    expect(fitImageSize(Number.NaN, 0)).toEqual({ width: 1, height: 1 });
  });

  it("makes a palette driven theme from pixels that passes every contrast pair", () => {
    const result = imageStart(bands(96, 64), 96, 64)!;
    expect(result).not.toBeNull();
    const { theme } = result;
    expect(theme.scheme).toBe("dark");
    expect(ThemeEntry.safeParse(theme).success).toBe(true);
    expect(Object.keys(theme.palette!)).toEqual(
      expect.arrayContaining(["bg", "text", "accent", "red", "green", "blue", "yellow"]),
    );
    expect(theme.colors!["surface.base"]).toBe("$bg");
    expect(theme.terminal!.red).toBe("$red");
    expect(theme.seeds).toEqual({ background: "$bg", foreground: "$text", accent: "$accent" });
    // The image's hues reach their slots.
    const red = parseColor(theme.palette!.red)!;
    expect(red.h < 45 || red.h > 345).toBe(true);
    const compiled = compile(theme);
    expect(compiled.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(contrastReport(compiled.colors).failing).toBe(0);
    expect(result.colors.length).toBeGreaterThan(3);
  });

  it("gives the same theme for the same pixels and follows a chosen scheme", () => {
    const pixels = bands(64, 64);
    expect(imageStart(pixels, 64, 64)).toEqual(imageStart(pixels, 64, 64));
    expect(imageStart(pixels, 64, 64, "light")!.theme.scheme).toBe("light");
  });

  it("gives null for an image with no opaque pixel", () => {
    expect(imageStart(new Uint8ClampedArray(16 * 16 * 4), 16, 16)).toBeNull();
  });
});

describe("other start points", () => {
  it("makes a blank theme from three seeds", () => {
    const theme = blankStart(
      {
        background: parseColor("#fbfaf7")!,
        foreground: parseColor("#2a2a2a")!,
        accent: parseColor("#0a7a5a")!,
      },
      "light",
    );
    expect(theme.scheme).toBe("light");
    expect(ThemeEntry.safeParse(theme).success).toBe(true);
    expect(contrastReport(compile(theme).colors).failing).toBe(0);
  });

  it("copies a theme without its pair", () => {
    const copy = copyStart(builtinTheme(TMUXDE_DARK_ID)!);
    expect(copy.pair).toBeUndefined();
    expect(copy.terminal).toEqual(builtinTheme(TMUXDE_DARK_ID)!.terminal);
    expect(copy.terminal).not.toBe(builtinTheme(TMUXDE_DARK_ID)!.terminal);
  });

  it("reads a palette off a theme's colors", () => {
    const nord = compileScheme(createThemeLibrary(), "nord", "dark");
    const palette = paletteFromColors(nord);
    expect(palette.bg).toBe(nord.hex["surface.base"]);
    expect(palette.accent).toBe(nord.hex.brand);
    expect(palette.blue).toBe(nord.terminal.blue.toLowerCase());
    expect(palette).not.toHaveProperty("orange");
  });
});
