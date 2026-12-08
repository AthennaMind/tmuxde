import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Download, Upload, X } from "lucide-react";
import { Button, ConfirmDialog, IconButton, Panel } from "@/shared/ui/kit";
import { isDesktopShell } from "@/shared/desktop";
import { machineId } from "@/features/connection/machineContext";
import { uploadLimit } from "./fileUpload";
import { formatFileSize } from "./fileUtils";
import { useConnectionStore } from "@/features/connection/connectionStore";
import { useMachineStore } from "@/features/connection/machineStore";
import {
  cancelTransfer,
  clearFinishedTransfers,
  startDownload,
  startUploads,
  useTransferStore,
} from "./transferStore";

export function DownloadButton({ path, target = machineId() }: { path: string; target?: string }) {
  return (
    <IconButton
      size="lg"
      icon={Download}
      label={`Download ${path.split("/").pop()}`}
      title="Download"
      onClick={() => startDownload(path, target)}
    />
  );
}

export type UploadPicker = { choose: (directory?: string) => void };

/** Picker captures destination before browser focus leaves this page. */
export function UploadControl({
  directory,
  pickerRef,
  showButton = true,
}: {
  directory: string;
  pickerRef?: Ref<UploadPicker>;
  showButton?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  // Captured when the picker opens. The confirmation shows it and the upload
  // goes there.
  const [destination, setDestination] = useState(() => ({
    path: directory,
    machine: machineId(),
    name: "",
  }));
  const [files, setFiles] = useState<File[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const allowed = useConnectionStore(
    (connection) =>
      connection.status === "connected" &&
      connection.features.has("file:upload:ack") &&
      !connection.capabilities?.readOnly &&
      (!connection.capabilities || connection.capabilities.files === "write"),
  );
  const open = (path = directory) => {
    if (!allowed) return;
    const target = machineId();
    const machine = useMachineStore.getState().machines.find((item) => item.id === target);
    setDestination({ path, machine: target, name: machine?.name ?? target });
    input.current?.click();
  };
  useImperativeHandle(pickerRef, () => ({ choose: open }));
  const limit = useConnectionStore((connection) => uploadLimit(connection.features));
  const limitLabel = limit === 10 * 1024 * 1024 ? "10 MiB" : "1 GiB";
  const oversized = files.some((file) => file.size > limit);

  return (
    <>
      {showButton && (
        <IconButton
          size="lg"
          icon={Upload}
          label="Upload files"
          title={`Upload to ${directory}`}
          disabled={!allowed}
          onClick={() => open()}
        />
      )}
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        aria-label="Choose files to upload"
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          setFiles(selected);
          setConfirmOpen(selected.length > 0);
          event.target.value = "";
        }}
      />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Upload ${files.length} ${files.length === 1 ? "file" : "files"}?`}
        description={
          <>
            Destination: {destination.name}
            <br />
            <span className="break-all font-mono">{destination.path}</span>
            <br />
            Existing files with matching names will be replaced after upload completes. Limit:{" "}
            {limitLabel} per file.
          </>
        }
        confirmLabel="Upload"
        confirmDisabled={oversized}
        onConfirm={() => {
          startUploads(files, destination.path, destination.machine);
          setConfirmOpen(false);
        }}
      >
        <ul className="max-h-48 overflow-auto rounded-control border border-line bg-surface-sunken px-2.5 py-1.5 font-chrome text-ui-md">
          {files.map((file, index) => (
            <li key={index} className="flex gap-2 py-1">
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <span className="shrink-0 text-text-muted">{formatFileSize(file.size)}</span>
            </li>
          ))}
        </ul>
        {oversized && (
          <p role="alert" className="text-ui-md text-signal-failed">
            Choose files no larger than {limitLabel}.
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}

export function TransferPanel() {
  const transfers = useTransferStore((state) => state.transfers);
  const [expanded, setExpanded] = useState(true);
  if (!transfers.length) return null;
  const active = transfers.filter(
    (item) => item.state === "running" || item.state === "queued",
  ).length;

  return (
    <Panel
      aria-label="File transfers"
      className="fixed right-3 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-(--z-panel) w-[min(24rem,calc(100vw-1.5rem))] md:bottom-3"
    >
      <div className="flex min-h-bar items-center gap-2 ps-3 pe-1.5">
        <button
          type="button"
          className="min-h-row flex-1 rounded-control text-left font-chrome text-ui-md font-semibold text-text-strong"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Transfers{active ? ` (${active} active)` : ""}
        </button>
        <Button variant="ghost" size="sm" onClick={clearFinishedTransfers}>
          Clear finished
        </Button>
      </div>
      {expanded && (
        <ul className="max-h-64 divide-y divide-line-subtle overflow-auto border-t border-line">
          {transfers.map((item) => {
            const busy = item.state === "running" || item.state === "queued";
            const name = item.path.split("/").pop();
            const Icon = item.direction === "upload" ? Upload : Download;
            const status =
              item.state === "done"
                ? item.direction === "download"
                  ? isDesktopShell()
                    ? "Saved"
                    : "Sent to browser"
                  : "Uploaded"
                : item.state;
            return (
              <li key={item.id} className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <Icon className="size-4 shrink-0 text-text-muted" aria-hidden />
                  <span
                    className="min-w-0 flex-1 truncate font-chrome text-ui-md"
                    title={item.path}
                  >
                    {name}
                  </span>
                  {busy && (
                    <IconButton
                      size="sm"
                      icon={X}
                      label={`Cancel ${name}`}
                      onClick={() => cancelTransfer(item.id)}
                    />
                  )}
                </div>
                <p
                  className="truncate text-ui-sm text-text-muted"
                  title={`${item.machineName}: ${item.path}`}
                >
                  {item.machineName} · <span role="status">{status}</span>
                </p>
                {busy && (
                  <>
                    <progress
                      className="mt-2 h-1.5 w-full accent-brand"
                      aria-label={`Progress for ${name}`}
                      max={item.total || undefined}
                      value={item.total ? item.bytes : undefined}
                    />
                    <p className="text-ui-sm tabular-nums text-text-muted">
                      {formatFileSize(item.bytes)}
                      {item.total ? ` / ${formatFileSize(item.total)}` : ""}
                    </p>
                  </>
                )}
                {item.state === "failed" && (
                  <p role="alert" className="mt-1 text-ui-sm text-signal-failed">
                    {item.error}
                  </p>
                )}
                {item.state === "cancelled" && item.direction === "upload" && (
                  <p className="mt-1 text-ui-sm text-text-muted">
                    Stopped. Check destination if upload was finishing.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
