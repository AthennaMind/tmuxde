import { Bot, Braces, CirclePlay, GitBranch, Server, SquareTerminal } from "lucide-react";
import { processPresentation } from "@/features/session/sessionPresentation";
import { cx } from "@/shared/ui/kit";

const ICONS = {
  agent: Bot,
  code: Braces,
  server: Server,
  git: GitBranch,
  terminal: SquareTerminal,
  process: CirclePlay,
};

/** Agents keep the primary color in every state, so they are easy to spot. */
export function ProcessIcon({
  command,
  active,
  size = "md",
}: {
  command?: string;
  active?: boolean;
  /** sm for chrome rows, md for lists. */
  size?: "sm" | "md";
}) {
  const { kind } = processPresentation(command);
  const Icon = ICONS[kind];
  return (
    <Icon
      aria-hidden
      strokeWidth={1.5}
      className={cx(
        "shrink-0",
        size === "sm" ? "size-3.5" : "size-4",
        kind === "agent" ? "text-primary" : active ? "text-foreground" : "text-muted-foreground",
      )}
    />
  );
}
