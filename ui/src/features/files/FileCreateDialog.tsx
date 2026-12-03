import { useEffect, useId, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TextInput,
} from "@/shared/ui/kit";
import type { RepositoryClient } from "@/features/repository/repositoryRequest";
import { createFileEntry, newEntryPath, type CreateKind } from "./fileCreateRequest";

export interface CreateTarget {
  directory: string;
  machine: string;
  paneId: string;
  client: RepositoryClient;
  kind: CreateKind;
}

export function FileCreateDialog({
  target,
  onClose,
  onCreated,
  onReturnFocus,
}: {
  target: CreateTarget;
  onClose: () => void;
  onCreated: (path: string) => void;
  onReturnFocus?: () => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  const created = useRef(false);
  const returnFocus = useRef(document.activeElement);
  useEffect(() => () => request.current?.abort(), []);

  const create = async () => {
    if (request.current) return;
    setError(null);
    let path: string;
    try {
      path = newEntryPath(target.directory, name);
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      await createFileEntry(target.client, path, target.kind, controller.signal);
      if (!controller.signal.aborted) {
        created.current = true;
        onCreated(path);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      finalFocus={() => {
        if (created.current) return false;
        if (onReturnFocus) onReturnFocus();
        else if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus();
        return false;
      }}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <DialogHeader>
          <DialogTitle>New {target.kind}</DialogTitle>
          <DialogDescription>
            <span className="break-all">Create in {target.directory}</span>
          </DialogDescription>
        </DialogHeader>
        <TextInput
          id={id}
          label={target.kind === "file" ? "File name" : "Folder name"}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={pending}
          autoComplete="off"
          error={error}
        />
        <DialogFooter>
          <Button type="button" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={pending || !name.trim()}>
            {pending ? "Creating…" : "Create"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
