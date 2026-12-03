import { useId, useState } from "react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TextInput,
} from "@/shared/ui/kit";
import type { useFileMoves } from "./useFileMoves";

export function FileMoveDialog({ moves }: { moves: ReturnType<typeof useFileMoves> }) {
  const id = useId();
  const [directory, setDirectory] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && !moves.moving && moves.setSelection(null)}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!moves.selection) return;
          setError(null);
          void moves
            .move(moves.selection.path, directory)
            .catch((cause: Error) => setError(cause.message));
        }}
      >
        <DialogHeader>
          <DialogTitle>Move to folder</DialogTitle>
          <DialogDescription>
            <span className="break-all">{moves.selection?.path}</span>
          </DialogDescription>
        </DialogHeader>
        <TextInput
          id={id}
          label="Destination folder"
          value={directory}
          onChange={(event) => setDirectory(event.target.value)}
          placeholder="/path/to/folder"
          disabled={moves.moving}
          error={error}
        />
        <DialogFooter>
          <Button type="button" disabled={moves.moving} onClick={() => moves.setSelection(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={!directory || moves.moving || !moves.allowed}
          >
            {moves.moving ? "Moving…" : "Move"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
