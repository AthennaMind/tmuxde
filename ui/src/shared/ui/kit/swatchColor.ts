/**
 * Colors a swatch or a slider track may paint, without React. Callers pass
 * hex from our own color math. Anything else is dropped here, so no typed
 * text reaches CSS through the kit.
 */

const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The hex when it is `#rrggbb` or `#rrggbbaa`, else null. */
export function swatchColor(value: string | null | undefined): string | null {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : null;
}

/** True when the hex carries alpha under full. */
export function isTranslucent(hex: string): boolean {
  return hex.length === 9 && hex.slice(7).toLowerCase() !== "ff";
}

/**
 * A left to right gradient through the given stops, for a slider track.
 * Stops that are not our hex are dropped. Undefined under two stops.
 */
export function trackGradient(stops: readonly string[] | undefined): string | undefined {
  const colors = (stops ?? []).flatMap((stop) => {
    const color = swatchColor(stop);
    return color ? [color] : [];
  });
  return colors.length >= 2 ? `linear-gradient(to right, ${colors.join(", ")})` : undefined;
}
