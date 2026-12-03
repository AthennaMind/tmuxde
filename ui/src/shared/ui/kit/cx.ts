export type ClassPart = string | false | null | undefined | 0;

/**
 * Joins class names and drops the falsy parts, so variants read as plain
 * conditions. It does not merge conflicting utilities. Two classes that set
 * the same property both stay, and the stylesheet order picks the winner. So
 * a primitive owns its look, and callers pass layout classes only.
 */
export function cx(...parts: ClassPart[]): string {
  return parts.filter(Boolean).join(" ");
}
