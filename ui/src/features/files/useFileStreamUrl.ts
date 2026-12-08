import { useCallback, useEffect, useState } from "react";
import { machineId } from "@/features/connection/machineContext";
import { fetchFileBlob, probeSealedMediaUrl } from "./fileUrl";
import { fileMimeType } from "./fileUtils";
import { type SealedFile, openSealedFile } from "./sealedFile";
import {
  dropSealedMedia,
  mediaRoute,
  renewDelay,
  renewSealedMedia,
  sealedWorkerReady,
  showSealedMedia,
} from "./sealedMedia";

interface FileStreamState {
  url: string | null;
  loading: boolean;
  error: boolean;
  /** Above the blob limit and no worker to stream it. */
  tooLarge: boolean;
  /** The service worker serves url. False for a blob URL. */
  viaWorker: boolean;
}

/** State for one request. A result is only ever shown for its own. */
interface KeyedState extends FileStreamState {
  key: string;
}

const RENEW_RETRY_MS = 15_000;

function requestKey(
  path: string,
  target: string | undefined,
  generation: number,
  blob: boolean,
): string {
  return `${generation}\0${blob ? "blob" : "auto"}\0${target ?? ""}\0${path}`;
}

function loadingState(key: string): KeyedState {
  return { key, url: null, loading: true, error: false, tooLarge: false, viaWorker: false };
}

function baseName(path: string): string {
  return path.split("/").pop() || "file";
}

/**
 * A URL for a video, an audio element or a PDF frame. With a service worker
 * it is `/_sealed/<fileId>/file.<ext>`, which streams and seeks, and the ticket
 * behind it is renewed before it expires. Without one, or when the worker
 * fails, it is a blob URL of the whole file, up to MEDIA_BLOB_LIMIT.
 *
 * `refresh` opens the file again, for an element whose source failed.
 * `fallback` does the same without the worker. `target` is the machine
 * the path lives on. Without it the active route decides.
 */
export function useFileStreamUrl(
  path: string,
  target?: string,
): FileStreamState & { refresh: () => void; fallback: () => void } {
  const [generation, setGeneration] = useState(0);
  const [blobOnly, setBlobOnly] = useState(false);
  const key = requestKey(path, target, generation, blobOnly);
  const [state, setState] = useState<KeyedState>(() => loadingState(key));

  // A new path or a refresh starts over during render, so no render shows
  // the old URL, and an answer that lands for an old request is dropped.
  if (state.key !== key) setState(loadingState(key));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const machine = target ?? machineId();
    let file: SealedFile | null = null;
    let shownId: string | null = null;
    let objectUrl: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (change: Partial<FileStreamState>) => {
      if (signal.aborted) return;
      setState({ ...loadingState(key), loading: false, ...change });
    };

    const renewLater = (opened: SealedFile, validUntil: number, delay = renewDelay(validUntil)) => {
      timer = setTimeout(() => {
        opened.renew(signal).then(
          (next) => {
            if (signal.aborted) return;
            renewSealedMedia(opened.fileId, next.url);
            renewLater(opened, next.validUntil);
          },
          () => {
            if (!signal.aborted) renewLater(opened, validUntil, RENEW_RETRY_MS);
          },
        );
      }, delay);
    };

    const load = async () => {
      const [ready, opened] = await Promise.all([
        blobOnly ? false : sealedWorkerReady(),
        openSealedFile(path, machine, { signal }),
      ]);
      file = opened;
      if (signal.aborted) {
        opened.close();
        return;
      }
      if (mediaRoute(ready, opened.size, blobOnly) === "worker") {
        // Set first, so a cleanup during the hand over drops it too.
        shownId = opened.fileId;
        const url = await showSealedMedia({
          fileId: opened.fileId,
          key: opened.key,
          size: opened.size,
          type: fileMimeType(path),
          name: baseName(path),
          sealedUrl: opened.url,
        });
        if (url && (await probeSealedMediaUrl(url, signal)) && !signal.aborted) {
          renewLater(opened, opened.validUntil);
          settle({ url, viaWorker: true });
          return;
        }
        dropSealedMedia(opened.fileId);
        shownId = null;
      }
      if (signal.aborted) return;
      if (mediaRoute(false, opened.size) === "too-large") {
        opened.close();
        settle({ tooLarge: true });
        return;
      }
      // fetchFileBlob closes the file when it is done.
      const blob = await fetchFileBlob(path, machine, signal, opened);
      if (signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      settle({ url: objectUrl });
    };

    load().catch(() => settle({ error: true }));

    return () => {
      controller.abort();
      clearTimeout(timer);
      if (shownId) dropSealedMedia(shownId);
      file?.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, target, key, blobOnly]);

  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const fallback = useCallback(() => {
    setBlobOnly(true);
    setGeneration((value) => value + 1);
  }, []);
  return {
    url: state.url,
    loading: state.loading,
    error: state.error,
    tooLarge: state.tooLarge,
    viaWorker: state.viaWorker,
    refresh,
    fallback,
  };
}
