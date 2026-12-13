import { useEffect } from "react";
import { useRouteError } from "react-router";

/**
 * The last boundary: a throw in the root layout or in a route without its own
 * boundary.
 *
 * It renders in place of the root layout, so it cannot use anything that
 * layout provides. That rules out `ThemeProvider` and every kit
 * component that depends on it. The styling is inline and deliberately plain,
 * so the worst case is a legible sentence and a working button.
 *
 * Colors read the theme variables, which the pre paint script and the
 * stylesheet set without React, so the screen follows the theme and the
 * light scheme. Each fallback is the tmuxde Dark value of its token, for a
 * page whose stylesheet did not load. Text, border and button are the
 * token values, a small step from the older literal colors (#f4f6f2,
 * #3d443c, #171917). The background is unchanged.
 */
export function RootError() {
  const error = useRouteError();

  useEffect(() => {
    console.error("root route error", error);
  }, [error]);

  return (
    <div
      style={{
        margin: 0,
        minHeight: "var(--app-height, 100dvh)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "0.75rem",
        padding: "2rem 1rem",
        textAlign: "center",
        fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif",
        background: "var(--surface-base, #0a0b0a)",
        color: "var(--text-strong, #f4f2ec)",
      }}
    >
      <h1 style={{ fontSize: "1.25rem", fontWeight: 600, margin: 0 }}>TmuxDE failed to start</h1>
      <p
        style={{
          margin: 0,
          maxWidth: "28rem",
          fontSize: "0.875rem",
          opacity: 0.75,
        }}
      >
        Nothing on your machines was affected. This is the browser app, and reloading it is safe.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          marginTop: "0.5rem",
          minHeight: "44px",
          padding: "0 1.25rem",
          borderRadius: "0.5rem",
          border: "1px solid var(--line-strong, #333333)",
          background: "var(--surface-panel, #101210)",
          color: "inherit",
          font: "inherit",
          cursor: "pointer",
        }}
      >
        Reload
      </button>
    </div>
  );
}
