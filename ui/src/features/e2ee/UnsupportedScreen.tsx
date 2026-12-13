import { useId } from "react";
import { ShieldOff } from "lucide-react";

/**
 * Shown instead of login and workspace when this browser cannot encrypt.
 * Every message is sealed in the page, and browsers offer WebCrypto only in
 * a secure context. Plain HTTP on a LAN address is not one.
 */
export function UnsupportedScreen() {
  const titleId = useId();
  const insecure = typeof isSecureContext === "boolean" && !isSecureContext;
  return (
    <section
      aria-labelledby={titleId}
      className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-4 py-10"
    >
      <ShieldOff aria-hidden className="size-7 text-signal-blocked" />
      <h1 id={titleId} className="text-xl font-semibold tracking-tight text-text-strong">
        {insecure ? "HTTPS or localhost required" : "Browser update required"}
      </h1>
      {insecure ? (
        <p className="text-sm text-text-muted">
          Open this server over HTTPS, or at{" "}
          <span className="font-mono text-text">http://localhost</span> on the same machine.
        </p>
      ) : (
        <p className="text-sm text-text-muted">
          Use a current Chrome, Edge or Firefox, or Safari 17 or later.
        </p>
      )}
    </section>
  );
}
