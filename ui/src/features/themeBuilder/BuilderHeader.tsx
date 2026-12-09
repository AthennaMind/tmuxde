import {
  AppWindow,
  Braces,
  Check,
  ChevronLeft,
  Columns2,
  Copy,
  Crosshair,
  Download,
  Ellipsis,
  Eye,
  Redo2,
  SunMoon,
  Trash2,
  Undo2,
  Unlink,
} from "lucide-react";
import type { ThemeScheme } from "@/protocol";
import { isMacLike } from "@/features/keybindings/platform";
import { issueAt } from "@/features/theming/themeEditing";
import {
  Badge,
  Button,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  TextInput,
  cx,
  toast,
} from "@/shared/ui/kit";
import type { BuilderTheme } from "./builderTheme";
import type { BuilderLayout, CompareMode } from "./builderTypes";
import { useThemeBuilderStore } from "./themeBuilderStore";

const SCHEME_NAMES: Record<ThemeScheme, string> = { dark: "Dark", light: "Light" };

const COMPARE_OPTIONS: { value: CompareMode; label: string }[] = [
  { value: "off", label: "No compare" },
  { value: "split", label: "Side by side" },
  { value: "toggle", label: "Toggle saved" },
];

export interface BuilderHeaderProps {
  layout: BuilderLayout;
  /** Phone: back to Settings. */
  onBack?: () => void;
  /** The active draft. */
  view: BuilderTheme;
  /** Drafts are open for both schemes. */
  bothSchemes: boolean;
  /** Changes not saved yet in either draft. */
  unsaved: boolean;
  canSave: boolean;
  /** Why Save is off, for its title. */
  saveHint?: string;
  /** Id of the phone's preview strip, for its toggle. */
  previewId: string;
  onSave: () => void;
  onDiscard: () => void;
  onDelete: () => void;
}

/**
 * The builder's header bar: Back on a phone, name, scheme, history,
 * compare, inspect, preview on app, Discard, Save and a menu. A phone puts
 * the tools on a second row.
 */
export function BuilderHeader({
  layout,
  onBack,
  view,
  bothSchemes,
  unsaved,
  canSave,
  saveHint,
  previewId,
  onSave,
  onDiscard,
  onDelete,
}: BuilderHeaderProps) {
  const active = useThemeBuilderStore((s) => s.active);
  const linked = useThemeBuilderStore((s) => s.linked);
  const canUndo = useThemeBuilderStore((s) => s.past.length > 0);
  const canRedo = useThemeBuilderStore((s) => s.future.length > 0);
  const compare = useThemeBuilderStore((s) => s.compare);
  const inspecting = useThemeBuilderStore((s) => s.inspecting);
  const previewOnApp = useThemeBuilderStore((s) => s.previewOnApp);
  const phonePreview = useThemeBuilderStore((s) => s.phonePreview);
  const busy = useThemeBuilderStore((s) => s.busy);
  const store = useThemeBuilderStore.getState;
  const mod = isMacLike() ? "Cmd" : "Ctrl";
  const nameIssue = issueAt(view.issues, "name") ?? issueAt(view.issues, "id");
  const saved = view.draft.savedId !== null;
  const phone = layout === "phone";

  const makePair = () => {
    const made = store().makePair();
    if (!made) {
      toast.error("Couldn't make a pair for this theme.");
      return;
    }
    const twin = store().drafts[made.scheme]?.theme.name ?? SCHEME_NAMES[made.scheme];
    if (made.unresolved > 0) {
      toast.warning(
        `Made ${twin}. ${made.unresolved === 1 ? "One contrast pair still fails" : `${made.unresolved} contrast pairs still fail`}. The Contrast panel lists them.`,
      );
    } else {
      toast.success(`Made ${twin}. Switch to ${SCHEME_NAMES[made.scheme]} to edit it.`);
    }
  };

  const name = (
    <TextInput
      size="sm"
      aria-label="Theme name"
      autoComplete="off"
      maxLength={64}
      value={view.draft.theme.name}
      aria-invalid={nameIssue ? true : undefined}
      title={nameIssue}
      onChange={(event) => store().rename(event.target.value)}
      className={phone ? "min-w-0 flex-1" : "w-56 max-w-full"}
    />
  );

  const scheme = bothSchemes ? (
    <SegmentedControl
      aria-label={linked ? "Scheme of the pair" : "Scheme"}
      value={active}
      onChange={(value) => store().setActiveScheme(value)}
      options={[
        { value: "dark", label: "Dark" },
        { value: "light", label: "Light" },
      ]}
    />
  ) : (
    <div className="flex items-center gap-1.5">
      <Badge>{SCHEME_NAMES[active]}</Badge>
      <Button size="sm" variant="ghost" icon={SunMoon} onClick={makePair}>
        Make pair
      </Button>
    </div>
  );

  const tools = (
    <div className="flex flex-wrap items-center gap-1">
      <IconButton
        size="sm"
        icon={Undo2}
        label="Undo"
        title={`Undo (${mod}+Z)`}
        aria-keyshortcuts={isMacLike() ? "Meta+Z" : "Control+Z"}
        disabled={!canUndo}
        onClick={() => store().undo()}
      />
      <IconButton
        size="sm"
        icon={Redo2}
        label="Redo"
        title={`Redo (${mod}+Shift+Z)`}
        aria-keyshortcuts={isMacLike() ? "Meta+Shift+Z" : "Control+Shift+Z"}
        disabled={!canRedo}
        onClick={() => store().redo()}
      />
      <Menu>
        <MenuTrigger
          render={
            <IconButton
              size="sm"
              icon={Columns2}
              label="Compare with saved"
              pressed={compare !== "off"}
            />
          }
        />
        <MenuContent>
          {COMPARE_OPTIONS.map((option) => (
            <MenuItem
              key={option.value}
              icon={compare === option.value ? Check : undefined}
              iconSpace={compare !== option.value}
              onSelect={() => store().setCompare(option.value)}
            >
              {option.label}
              {compare === option.value && <span className="sr-only">, chosen</span>}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <IconButton
        size="sm"
        icon={Crosshair}
        label="Inspect"
        title="Inspect: pick a part of the preview to see its colors"
        data-builder-inspect-toggle=""
        pressed={inspecting}
        onClick={() => store().setInspect(!inspecting)}
      />
      <IconButton
        size="sm"
        icon={AppWindow}
        label="Preview on app"
        title={`Preview on app. Shows while the app is ${active}.`}
        pressed={previewOnApp}
        onClick={() => store().setPreviewOnApp(!previewOnApp)}
      />
      {phone && (
        <IconButton
          size="sm"
          icon={Eye}
          label="Show preview"
          pressed={phonePreview}
          aria-controls={previewId}
          onClick={() => store().setPhonePreview(!phonePreview)}
        />
      )}
    </div>
  );

  const discard = (
    <Button size="sm" variant="ghost" disabled={!unsaved || busy !== null} onClick={onDiscard}>
      Discard
    </Button>
  );

  const actions = (
    <div className="flex shrink-0 items-center gap-1.5">
      {!phone && discard}
      <Button
        size="sm"
        variant="primary"
        disabled={!canSave && busy !== "save"}
        loading={busy === "save"}
        title={saveHint}
        onClick={onSave}
      >
        Save
      </Button>
      <Menu>
        <MenuTrigger render={<IconButton size="sm" icon={Ellipsis} label="More theme actions" />} />
        <MenuContent align="end">
          <MenuItem icon={Copy} disabled={busy !== null} onSelect={() => store().duplicate()}>
            Duplicate
          </MenuItem>
          <MenuItem icon={Download} onSelect={() => store().exportTheme()}>
            Export
          </MenuItem>
          <MenuItem icon={Braces} onSelect={() => void store().copyJson()}>
            Copy JSON
          </MenuItem>
          {linked && (
            <MenuItem icon={Unlink} disabled={busy !== null} onSelect={() => store().unlinkPair()}>
              Unpair
            </MenuItem>
          )}
          {saved && <MenuSeparator />}
          {saved && (
            <MenuItem icon={Trash2} tone="danger" disabled={busy !== null} onSelect={onDelete}>
              Delete
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
    </div>
  );

  const back = onBack && (
    <Button
      variant="ghost"
      size="sm"
      icon={ChevronLeft}
      aria-label="Theming, back"
      onClick={onBack}
    >
      Back
    </Button>
  );

  if (phone) {
    return (
      <header className="shrink-0 space-y-1.5 border-b border-line bg-surface-base px-2 py-1.5 font-chrome">
        <div className="flex items-center gap-1.5">
          {back}
          {name}
          {actions}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {scheme}
          {tools}
          {discard}
        </div>
      </header>
    );
  }

  return (
    <header
      className={cx(
        "flex min-h-bar shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line",
        "bg-surface-base px-3 py-1.5 font-chrome",
      )}
    >
      {back}
      {name}
      {scheme}
      {tools}
      <div className="min-w-0 flex-1" />
      {actions}
    </header>
  );
}
