import {
  Atom,
  BookOpen,
  Braces,
  Container,
  Database,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Folder,
  GitBranch,
  Image,
  Link,
  Music,
  Package,
  Palette,
  Settings2,
  SquareTerminal,
  Table2,
  Type,
} from "lucide-react";
import { cx } from "@/shared/ui/kit";
import type { FileEntry } from "@/protocol";
import { repositoryFileKind } from "./repositoryFileKind";

const icons = {
  react: Atom,
  code: FileCode2,
  shell: SquareTerminal,
  json: Braces,
  config: Settings2,
  document: FileText,
  image: Image,
  audio: Music,
  video: Film,
  archive: FileArchive,
  database: Database,
  table: Table2,
  font: Type,
  style: Palette,
  package: Package,
  container: Container,
  git: GitBranch,
  readme: BookOpen,
  file: File,
  directory: Folder,
  symlink: Link,
};

export function RepositoryFileIcon({
  path,
  type = "file",
  repository,
  size = "md",
}: {
  path: string;
  type?: FileEntry["type"];
  repository?: boolean;
  /** sm for chrome rows and tabs, md for lists. */
  size?: "sm" | "md";
}) {
  const kind = repository
    ? "git"
    : type === "file"
      ? repositoryFileKind(path)
      : type === "other"
        ? "file"
        : type;
  const Icon = icons[kind];
  return (
    <Icon
      aria-hidden="true"
      data-file-kind={kind}
      className={cx(
        "shrink-0",
        size === "sm" ? "size-3.5" : "size-4",
        kind === "file" || kind === "symlink"
          ? "text-muted-foreground"
          : kind === "code" || kind === "react" || kind === "shell"
            ? "text-term-keyword"
            : kind === "image" ||
                kind === "audio" ||
                kind === "video" ||
                kind === "style" ||
                kind === "font"
              ? "text-term-value"
              : "text-term-path",
      )}
    />
  );
}
