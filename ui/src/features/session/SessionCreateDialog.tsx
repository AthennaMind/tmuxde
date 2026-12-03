import { useState, useCallback, useEffect, useRef } from "react";
import {
  Button,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TextInput,
} from "@/shared/ui/kit";
import { getRelayClient, useRelaySubscription } from "@/features/connection/useWebsocket";
import { useSessionStore } from "./sessionStore";
import { LAST_SESSION_KEY, writeStored } from "@/features/connection/storageKeys";

interface SessionCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SessionCreateDialog({ open, onOpenChange }: SessionCreateDialogProps) {
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [command, setCommand] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const { setActiveSession } = useSessionStore();
  const waitingForSession = useRef(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Listen for session:created to auto-attach
  useRelaySubscription((msg) => {
    if (msg.type === "session:created" && waitingForSession.current) {
      waitingForSession.current = false;
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      setIsCreating(false);
      setActiveSession(msg.session.name);
      if (typeof window !== "undefined") {
        writeStored(LAST_SESSION_KEY, msg.session.name);
      }
    }
  });

  // Clear any pending reset timer on unmount
  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  const handleCreate = useCallback(() => {
    const client = getRelayClient();
    if (!client) return;

    setIsCreating(true);
    waitingForSession.current = true;

    // Auto-reset isCreating after 5s if server never responds
    resetTimerRef.current = setTimeout(() => {
      if (waitingForSession.current) {
        waitingForSession.current = false;
        setIsCreating(false);
      }
      resetTimerRef.current = null;
    }, 5000);

    client.send({
      type: "session:create",
      name: name || undefined,
      cwd: cwd || undefined,
      command: command || undefined,
    });

    setName("");
    setCwd("");
    setCommand("");
    onOpenChange(false);
  }, [name, cwd, command, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogHeader>
        <DialogTitle>Create Session</DialogTitle>
      </DialogHeader>
      <div className="space-y-4">
        <TextInput
          id="session-name"
          label="Name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="my-session"
        />
        <TextInput
          id="session-cwd"
          label="Working Directory (optional)"
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          placeholder="/home/user/project"
        />
        <TextInput
          id="session-command"
          label="Command (optional)"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder="bash"
        />
      </div>
      <DialogFooter>
        <Button onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant="primary" onClick={handleCreate} disabled={isCreating}>
          {isCreating ? "Creating..." : "Create"}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
