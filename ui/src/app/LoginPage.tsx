import { useState, useRef, useCallback, useEffect } from "react";
import { useNavigate } from "react-router";
import { Button, Callout, TextInput, toast } from "@/shared/ui/kit";
import { RelayClient, type StopReason } from "@/features/connection/wsClient";
import { resolveRelayWsUrl } from "@/features/connection/relayUrl";
import { TOKEN_KEY, readSelfHostedToken, writeStored } from "@/features/connection/storageKeys";
import { clearTokenRefused, tokenRefused } from "@/features/connection/tokenRefused";
import { isSealSupported } from "@/features/e2ee/machineTrust";
import { UnsupportedScreen } from "@/features/e2ee/UnsupportedScreen";

/** The token of a `#token=<64 hex>` sign-in link, if the page was opened with one. */
function linkToken(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("token")?.trim() || null;
}

/** What a failed sign-in says, by the reason the socket stopped. */
function stopText(reason: StopReason): string {
  switch (reason) {
    case "auth":
      return "Authentication failed";
    case "busy":
      return "Server is busy. Try again shortly.";
    case "unsupported":
      return "This browser cannot connect securely here. Use HTTPS or localhost.";
    case "version":
      return "The server runs a newer version. Reload the page.";
    default:
      return "Failed to connect to relay server";
  }
}

/** Connect to the server with its token, where this browser can encrypt. */
export function LoginPage() {
  return isSealSupported() ? <LoginForm /> : <UnsupportedScreen />;
}

function LoginForm() {
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  // A sign-in link connects at mount, so the page starts busy.
  const [isLoading, setIsLoading] = useState(() => linkToken() !== null);
  // The hub refused the saved token. It stays saved, see tokenRefused.ts.
  const [refused] = useState(tokenRefused);
  const [hasSaved] = useState(() => readSelfHostedToken() !== null);
  const clientRef = useRef<RelayClient | null>(null);

  // Shown once. A reload of this page starts clean.
  useEffect(() => clearTokenRefused(), []);

  // Validate a token by attempting a WebSocket connection, then redirect on
  // success. Shared by the manual paste form and fragment-based auto-login.
  // Callers mark the page busy. A failed attempt clears it, and a good one
  // leaves the page. Only a token that signed in replaces the saved one.
  const connectWithToken = useCallback(
    (trimmedToken: string) => {
      const timeoutId = setTimeout(() => {
        clientRef.current?.disconnect();
        clientRef.current = null;
        setIsLoading(false);
        toast.error(
          "No relay answered on this origin. Check that your local Docker stack is running.",
        );
      }, 5000);

      // The hub socket carries channel H only. Its handshake proves the
      // token without sending it.
      const client = new RelayClient({
        url: resolveRelayWsUrl("hub"),
        token: trimmedToken,
        machineId: "hub",
        reconnect: false,
        onMessage: (msg) => {
          if (msg.type === "auth:success") {
            clearTimeout(timeoutId);
            writeStored(TOKEN_KEY, trimmedToken);
            clearTokenRefused();
            // Clear ref BEFORE disconnect to prevent the status handler
            // from treating this intentional disconnect as a failure
            clientRef.current = null;
            client.disconnect();
            navigate("/");
          }
        },
        onStop: (reason) => {
          // Runs before the status handler below, which then finds no ref.
          if (!clientRef.current) return;
          clearTimeout(timeoutId);
          clientRef.current = null;
          setIsLoading(false);
          toast.error(stopText(reason));
        },
        onStatusChange: (status) => {
          if (status === "disconnected" && clientRef.current) {
            clearTimeout(timeoutId);
            clientRef.current = null;
            setIsLoading(false);
            toast.error("Failed to connect to relay server");
          }
        },
      });

      clientRef.current = client;
      client.connect();
    },
    [navigate],
  );

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!token.trim()) {
      toast.error("Please enter a token");
      return;
    }
    setIsLoading(true);
    connectWithToken(token.trim());
  }

  // Auto-login from a `#token=<64 hex>` link. The fragment is never sent to
  // the server and is stripped from the URL before anything else happens, so
  // a second run of this effect finds nothing to do. Without it, the manual
  // paste form below is the fallback.
  useEffect(() => {
    const hashToken = linkToken();
    if (!hashToken) return;

    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    connectWithToken(hashToken);
  }, [connectWithToken]);

  return (
    <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-10">
      <div className="space-y-1 text-center">
        <h1 className="text-xl font-semibold tracking-tight">Connect with a token</h1>
        <p className="text-sm text-text-muted">Use AUTH_TOKEN configured on your server.</p>
      </div>

      {refused && (
        <Callout tone="danger">
          <p>The server refused the saved sign-in token. Enter the token again.</p>
          {hasSaved && (
            <p className="mt-1 text-text-muted">
              If the token should still work, something on the network may have interfered.{" "}
              <Button variant="ghost" size="sm" onClick={() => navigate("/")}>
                Try the saved token again
              </Button>
            </p>
          )}
        </Callout>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        <TextInput
          id="token"
          label="Relay token"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="64 hex characters"
          autoComplete="off"
          autoFocus
        />
        <Button
          variant="primary"
          size="lg"
          fullWidth
          type="submit"
          disabled={isLoading}
          aria-busy={isLoading}
        >
          {isLoading ? "Connecting…" : "Connect"}
        </Button>
      </form>
    </div>
  );
}
