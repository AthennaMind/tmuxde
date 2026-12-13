import { useState } from "react";
import { Wand2 } from "lucide-react";
import { THEME_TERMINAL_KEYS, type ThemeEntry, type ThemeTerminalKey } from "@/protocol";
import { autoMap } from "@/features/theming/roleMap";
import { issueAt, withColor } from "@/features/theming/themeEditing";
import { THEME_TOKENS, TOKEN_GROUPS } from "@/features/theming/tokenRegistry";
import { Badge, Button } from "@/shared/ui/kit";
import { Disclosure } from "@/shared/ui/kit/Disclosure";
import { ColorRoleRow, PanelIssues, panelHint, type PanelProps } from "./BuilderPanelFields";
import { panelIssues, roleGroupOf, TERMINAL_LABELS, type RoleGroupId } from "./panelModel";
import { useThemeBuilderStore } from "./themeBuilderStore";

const SEEDS = [
  { key: "background", label: "Background", token: "surface.base" },
  { key: "foreground", label: "Foreground", token: "text" },
  { key: "accent", label: "Accent", token: "brand.fill" },
] as const;

const GROUPS: readonly { id: RoleGroupId; label: string; description: string }[] = [
  {
    id: "seeds",
    label: "Seeds",
    description: "Tokens without a role of their own are made from these three.",
  },
  ...TOKEN_GROUPS.filter((group) => group.id !== "elevation").map((group) => ({
    id: group.id as RoleGroupId,
    label: group.label,
    description: group.description,
  })),
  { id: "terminal", label: "Terminal", description: "The 16 terminal colors, text and cursor." },
];

/** Roles every value of a group can take, and how many the theme sets. */
function groupKeys(id: RoleGroupId): string[] {
  if (id === "seeds") return SEEDS.map((seed) => `seeds.${seed.key}`);
  if (id === "terminal") return THEME_TERMINAL_KEYS.map((key) => `terminal.${key}`);
  return THEME_TOKENS.filter((token) => token.group === id && token.kind === "color").map(
    (token) => token.key,
  );
}

function ownValue(theme: ThemeEntry, key: string): string | undefined {
  if (key.startsWith("seeds.")) {
    return theme.seeds?.[key.slice("seeds.".length) as (typeof SEEDS)[number]["key"]];
  }
  if (key.startsWith("terminal.")) {
    return theme.terminal?.[key.slice("terminal.".length) as ThemeTerminalKey];
  }
  return theme.colors?.[key];
}

/**
 * Roles: which color each token takes, by group. Every token can point at
 * a palette color with alpha, or hold a custom color. An unset token shows
 * what it inherits. Auto map points every token at the palette by the
 * default role map.
 */
export function BuilderPanelRoles(props: PanelProps) {
  const { theme, compiled, scheme, edit, issues } = props;
  const reveal = useThemeBuilderStore((s) => s.reveal);
  const [open, setOpen] = useState<ReadonlySet<RoleGroupId>>(() => new Set());
  // A reveal opens the group of its token until the user closes it.
  const [dismissed, setDismissed] = useState(0);
  const revealed =
    reveal?.panel === "roles" && reveal.token && reveal.seq !== dismissed
      ? roleGroupOf(reveal.token)
      : null;
  const isOpen = (id: RoleGroupId) => open.has(id) || id === revealed;
  const hasPalette = Object.keys(compiled.palette).length > 0;

  const setGroup = (id: RoleGroupId, next: boolean) => {
    if (!next && id === revealed && reveal) setDismissed(reveal.seq);
    setOpen((current) => {
      const updated = new Set(current);
      if (next) updated.add(id);
      else updated.delete(id);
      return updated;
    });
  };

  const mapAll = () => {
    const mapped = autoMap(compiled.palette, scheme);
    edit((current) => {
      const next: ThemeEntry = { ...current, colors: mapped.colors, terminal: mapped.terminal };
      if (Object.keys(mapped.colors).length === 0) delete next.colors;
      if (Object.keys(mapped.terminal).length === 0) delete next.terminal;
      return next;
    });
  };

  const change = (key: string, text: string, coalesceKey?: string) => {
    edit((current) => {
      if (key.startsWith("seeds.")) return withColor(current, "seeds", key.slice(6), text);
      if (key.startsWith("terminal.")) return withColor(current, "terminal", key.slice(9), text);
      return withColor(current, "colors", key, text);
    }, coalesceKey);
  };

  const shownOf = (key: string): string | undefined => {
    if (key.startsWith("seeds.")) {
      const seed = SEEDS.find((entry) => `seeds.${entry.key}` === key);
      return seed ? compiled.hex[seed.token] : undefined;
    }
    if (key.startsWith("terminal.")) {
      return compiled.terminal[key.slice("terminal.".length) as ThemeTerminalKey];
    }
    return compiled.hex[key];
  };

  const labelOf = (key: string): string => {
    if (key.startsWith("seeds.")) {
      return SEEDS.find((entry) => `seeds.${entry.key}` === key)?.label ?? key;
    }
    if (key.startsWith("terminal.")) {
      return TERMINAL_LABELS[key.slice("terminal.".length) as ThemeTerminalKey] ?? key;
    }
    return THEME_TOKENS.find((token) => token.key === key)?.label ?? key;
  };

  return (
    <div className="space-y-3">
      <PanelIssues issues={panelIssues(issues, "roles")} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={Wand2} disabled={!hasPalette} onClick={mapAll}>
          Auto map all
        </Button>
        <p className={panelHint}>
          {hasPalette
            ? "Points every token and terminal color at the palette. Undo brings yours back."
            : "Add a palette first."}
        </p>
      </div>
      <div className="-mx-2">
        {GROUPS.map((group) => {
          const keys = groupKeys(group.id);
          const set = keys.filter((key) => ownValue(theme, key)?.trim()).length;
          return (
            <Disclosure
              key={group.id}
              variant="group"
              level={4}
              title={group.label}
              open={isOpen(group.id)}
              onOpenChange={(next) => setGroup(group.id, next)}
              badge={set > 0 ? <Badge size="sm">{set} set</Badge> : undefined}
            >
              <p className={`${panelHint} pb-2`}>{group.description}</p>
              <div className="space-y-1">
                {keys.map((key) => {
                  const token = THEME_TOKENS.find((entry) => entry.key === key);
                  return (
                    <ColorRoleRow
                      key={key}
                      token={key}
                      label={labelOf(key)}
                      hint={
                        token ? (
                          <>
                            <code className="font-mono">{key}</code>. {token.description}
                          </>
                        ) : (
                          <code className="font-mono">{key}</code>
                        )
                      }
                      value={ownValue(theme, key)}
                      shown={shownOf(key)}
                      palette={compiled.palette}
                      issue={issueAt(
                        issues,
                        key.startsWith("seeds.") || key.startsWith("terminal.")
                          ? key
                          : `colors.${key}`,
                      )}
                      onChange={(text, coalesceKey) => change(key, text, coalesceKey)}
                    />
                  );
                })}
              </div>
            </Disclosure>
          );
        })}
      </div>
    </div>
  );
}
