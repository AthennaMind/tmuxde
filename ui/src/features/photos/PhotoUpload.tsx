import { useEffect, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { cx } from "@/shared/ui/kit";
import { useConnectionStore } from "@/features/connection/connectionStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useBelievedInCopyMode } from "@/features/terminal/useCopyMode";
import { usePhotoHistory } from "./usePhotoHistory";
import { PhotoThumbnail } from "./PhotoThumbnail";
import { canUploadPhotos, insertPhoto, usePhotoUploads } from "./photoInsert";

/** `row` sits in the sidebar Photos panel. `tile` is an action tile in terminal controls. */
const LOOK = {
  // The same frame as a secondary kit button, in a row or as an action tile.
  row: "h-control w-full justify-start rounded-control border border-line-strong bg-surface-raised px-3 font-chrome text-ui-md hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-focus-thin focus-visible:ring-focus-ring",
  tile: "min-h-control w-full justify-start gap-2 rounded-control border border-line-strong bg-surface-raised px-3 py-1.5 font-chrome text-ui-md pointer-coarse:min-h-touch hover:bg-surface-hover active:bg-surface-hover focus-visible:outline-focus focus-visible:-outline-offset-2 focus-visible:outline-focus-ring",
} as const;

export function PhotoUpload({ look }: { look: keyof typeof LOOK }) {
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  // Shared with paste, so a pasted screenshot shows progress here too.
  const uploading = usePhotoUploads((s) => s.pending > 0);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const status = useConnectionStore((s) => s.status);
  const capabilities = useConnectionStore((s) => s.capabilities);
  const features = useConnectionStore((s) => s.features);
  const directory = useConnectionStore((s) => s.defaultPath);
  const session = useSessionStore((s) => s.activeSessionId);
  const inCopyMode = useBelievedInCopyMode(session);
  const { paths, scope } = usePhotoHistory();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!canUploadPhotos({ features, defaultPath: directory, capabilities })) return null;

  const upload = async (file: File) => {
    if (mounted.current) setSavedPath(null);
    const result = await insertPhoto(file);
    // Not inserted means the terminal changed mid-upload. Keep the path
    // where it can be copied.
    if (result && !result.inserted && mounted.current) setSavedPath(result.path);
  };

  return (
    <div
      className={cx(
        "flex shrink-0 gap-2",
        look === "tile" ? "min-w-0 flex-col items-stretch" : "items-center",
      )}
    >
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="Choose photo"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && !uploading) void upload(file);
        }}
      />
      <button
        type="button"
        aria-label="Upload photo"
        aria-busy={uploading}
        disabled={uploading || status !== "connected" || !session || inCopyMode}
        title={inCopyMode ? "Leave copy mode to upload a photo" : "Upload photo"}
        className={cx(
          "flex min-w-0 shrink-0 items-center gap-1.5 font-medium text-text disabled:opacity-40",
          LOOK[look],
        )}
        onClick={() => input.current?.click()}
      >
        {paths[0] ? (
          <PhotoThumbnail key={`${scope}:${paths[0]}`} path={paths[0]} className="h-5 w-5" />
        ) : (
          <ImagePlus className="h-4 w-4" aria-hidden />
        )}
        <span>{uploading ? "Uploading…" : "Photo"}</span>
      </button>
      {savedPath && (
        <input
          aria-label="Uploaded photo path"
          value={savedPath}
          readOnly
          className={cx(
            "min-w-0 rounded-control border border-line bg-surface-sunken p-2 font-chrome text-ui-sm",
            look === "tile" ? "w-full" : "w-48",
          )}
          onFocus={(e) => e.target.select()}
        />
      )}
    </div>
  );
}
