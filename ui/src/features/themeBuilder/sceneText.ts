import { fontCssVars, type CompiledFont, type CompiledFonts } from "@/features/theming/typography";
import { unsetFont } from "./typographyDefaults";

/**
 * Text settings the user set, each of which wins over every theme on this
 * device. A field is undefined while the theme decides.
 *
 * Code weight is File and diff text weight, `editor.fontWeight`. Code line
 * height, spacing and ligatures are the compiled settings. Terminal values
 * are the terminal settings.
 */
export interface DeviceText {
  code: Pick<CompiledFont, "weight" | "lineHeight" | "letterSpacing" | "ligatures">;
  terminal: Pick<CompiledFont, "size" | "weight" | "boldWeight" | "lineHeight" | "letterSpacing">;
}

/**
 * Variables for the scene root, so the scene draws text as this device
 * would with the theme.
 *
 * `--code-weight`: the app sets it on the document root from the weight in
 * effect there, and `text-code` reads it before the theme's weight. So the
 * scene always sets its own: the user's setting, else the theme's weight,
 * else the default.
 *
 * Each other setting of the user replaces the theme's variable, as the
 * compile and the terminal do in the app.
 *
 * `--code-zoom` stays inherited from the document root. File and diff text
 * size scales code text on this device whatever the theme.
 */
export function sceneTextVars(fonts: CompiledFonts, device: DeviceText): Record<string, string> {
  const vars = {
    ...fontCssVars("code", device.code),
    ...fontCssVars("terminal", device.terminal),
  };
  const weight = device.code.weight ?? fonts.code.weight ?? unsetFont("code").weight;
  if (weight !== null) vars["--code-weight"] = String(weight);
  return vars;
}
