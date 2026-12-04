import { Outlet } from "react-router";
import { EntryHeader } from "./EntryHeader";

/** Chrome for the pages you reach before you are connected to anything. */
export function EntryLayout() {
  return (
    <div className="flex min-h-[var(--app-height)] flex-col bg-surface-base">
      <EntryHeader />
      <main className="flex flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  );
}
