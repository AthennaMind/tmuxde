import { createBrowserRouter } from "react-router";
import { EntryLayout } from "./EntryLayout";
import { LoginPage } from "./LoginPage";
import { NotFound } from "./NotFound";
import { RootError } from "./RootError";
import { RootLayout } from "./RootLayout";
import { SessionPage } from "./SessionPage";
import { TerminalLayout } from "./TerminalLayout";
import { TerminalPage } from "./TerminalPage";

// Client only. The server answers index.html for every app path, and these
// routes pick the page. /start, /pair and /j are not here. The server
// redirects them to /login.
export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <RootError />,
    children: [
      {
        element: <EntryLayout />,
        children: [{ path: "/login", element: <LoginPage /> }],
      },
      {
        element: <TerminalLayout />,
        children: [
          { index: true, element: <TerminalPage /> },
          { path: "/s/:sessionId", element: <SessionPage /> },
          { path: "/m/:machineId", element: <TerminalPage /> },
          { path: "/m/:machineId/s/:sessionId", element: <SessionPage /> },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);
