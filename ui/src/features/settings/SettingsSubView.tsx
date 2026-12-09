import { useId, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Button, cx } from "@/shared/ui/kit";
import { settingsHint } from "./SettingsRows";

export interface SettingsSubViewProps {
  title: string;
  description?: ReactNode;
  /** Name of the view Back returns to, such as Theming. */
  backLabel: string;
  onBack: () => void;
  /** Controls at the end of the bar, such as Save and a menu. */
  actions?: ReactNode;
  /** `data-settings-section` value, so a reveal can land on the view. */
  section?: string;
  children?: ReactNode;
}

/**
 * A view inside a Settings tab that replaces the tab's sections, such as
 * the theme editor. A bar with Back, the title and actions stays at the top
 * while the content scrolls. Desktop shows it under the Settings tabs. The
 * phone shows it alone, at full height.
 */
export function SettingsSubView({
  title,
  description,
  backLabel,
  onBack,
  actions,
  section,
  children,
}: SettingsSubViewProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-settings-section={section}
      tabIndex={-1}
      className="scroll-mt-6 outline-none"
    >
      <div className="sticky top-0 z-(--z-banner) flex min-h-bar flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface-base py-1">
        <Button
          variant="ghost"
          size="sm"
          icon={ChevronLeft}
          aria-label={`${backLabel}, back`}
          onClick={onBack}
        >
          {backLabel}
        </Button>
        {/* The basis keeps a readable title. On a narrow screen the actions
            wrap to their own row instead of squeezing it. */}
        <h2 id={titleId} className="min-w-0 flex-1 basis-40 truncate text-ui-lg">
          {title}
        </h2>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {description && <p className={cx("pt-3", settingsHint)}>{description}</p>}
      <div className="space-y-8 pt-4">{children}</div>
    </section>
  );
}
