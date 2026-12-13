import { Pencil, SlidersHorizontal, TriangleAlert } from "lucide-react";
import type { ThemeScheme } from "@/protocol";
import { Badge, Button, CardRadioGroup, type CardRadioOption } from "@/shared/ui/kit";
import { isBuiltinThemeId } from "./builtinThemes";
import type { ThemeLibrary } from "./compileTheme";
import {
  compiledTheme,
  shownThemeId,
  themeWarnings,
  themesOfScheme,
  warningsText,
} from "./themeChoices";
import { ThemePreviewCard } from "./ThemePreviewCard";

export interface ThemeGalleryProps {
  library: ThemeLibrary;
  scheme: ThemeScheme;
  /** The selected theme id for this scheme, as stored. */
  value: string;
  onChange: (id: string) => void;
  /**
   * Customize on the chosen built in card, Edit on a user theme card. Gets
   * the theme id. The theme builder makes a user copy of a built in theme.
   */
  onEditTheme: (themeId: string) => void;
  /** Shared radio name of the row. */
  name: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

/**
 * Theme cards of one scheme, each a mock of the IDE in that theme. Built
 * in themes come first, then user themes with a Yours badge. A theme with
 * issues or failing contrast pairs carries a warning badge.
 */
export function ThemeGallery({
  library,
  scheme,
  value,
  onChange,
  onEditTheme,
  name,
  ...aria
}: ThemeGalleryProps) {
  const shown = shownThemeId(library, scheme, value);
  const options: CardRadioOption<string>[] = themesOfScheme(library, scheme).map((theme) => {
    const builtin = isBuiltinThemeId(theme.id);
    const warnings = warningsText(themeWarnings(library, theme));
    const chosen = theme.id === shown;
    return {
      value: theme.id,
      label: theme.name,
      preview: <ThemePreviewCard compiled={compiledTheme(library, theme.id, scheme)} />,
      badges: (
        <>
          {!builtin && <Badge size="sm">Yours</Badge>}
          {warnings && (
            <Badge size="sm" tone="warning" title={warnings}>
              <TriangleAlert className="size-2.5" aria-hidden />
              Warnings<span className="sr-only">: {warnings}</span>
            </Badge>
          )}
        </>
      ),
      actions: builtin ? (
        chosen ? (
          <Button
            size="sm"
            variant="ghost"
            icon={SlidersHorizontal}
            aria-label={`Customize ${theme.name}`}
            onClick={() => onEditTheme(theme.id)}
          >
            Customize
          </Button>
        ) : undefined
      ) : (
        <Button
          size="sm"
          variant="ghost"
          icon={Pencil}
          aria-label={`Edit ${theme.name}`}
          onClick={() => onEditTheme(theme.id)}
        >
          Edit
        </Button>
      ),
    };
  });

  return (
    <CardRadioGroup
      {...aria}
      name={name}
      value={shown}
      onChange={onChange}
      options={options}
      cardWidth="md"
    />
  );
}
