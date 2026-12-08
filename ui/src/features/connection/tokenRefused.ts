/**
 * The hub refused the stored sign-in token.
 *
 * A refusal is an `auth` alert or a hub confirm that failed. Neither is
 * authenticated: anyone on the path can send the alert or garble the reply.
 * So the token stays in storage. The browser stops connecting and goes to
 * the login page, which says why. Only the user replaces the token, with a
 * new one that signs in, or clears it, with sign out or Forget this device.
 * Nothing on the login page connects by itself, so a token that is really
 * wrong cannot loop.
 */

const REFUSED_KEY = "tmuxde-token-refused";
const LOGIN_PATH = "/login";

function session(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Notes the refusal for the login page and goes there. Keeps the token. */
export function noteTokenRefused(): void {
  try {
    session()?.setItem(REFUSED_KEY, "1");
  } catch {
    // Without storage the login page shows no reason. The token still stays.
  }
  // A full navigation, so every store starts empty there.
  if (typeof window !== "undefined") window.location.assign(LOGIN_PATH);
}

/** Whether the hub refused the stored token since the last sign in. */
export function tokenRefused(): boolean {
  try {
    return session()?.getItem(REFUSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Forgets the refusal once the login page showed it or a sign in worked. */
export function clearTokenRefused(): void {
  try {
    session()?.removeItem(REFUSED_KEY);
  } catch {
    // Nothing to clear.
  }
}
