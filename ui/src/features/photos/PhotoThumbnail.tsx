import { ImageOff } from "lucide-react";
import { cx } from "@/shared/ui/kit";
import { useFileObjectUrl } from "@/features/files/useFileObjectUrl";

export function PhotoThumbnail({ path, className }: { path: string; className?: string }) {
  const { url, loading } = useFileObjectUrl(path);
  return (
    <span
      className={cx(
        "flex shrink-0 items-center justify-center overflow-hidden rounded bg-surface-panel",
        className,
      )}
      title={loading ? "Loading photo" : url ? "Uploaded photo" : "Preview unavailable"}
    >
      {url ? (
        // Blob URLs come from authenticated requests and expire on unmount.
        <img src={url} alt="Uploaded photo" className="h-full w-full object-cover" />
      ) : (
        <ImageOff className="h-4 w-4 text-text-muted" aria-hidden />
      )}
    </span>
  );
}
