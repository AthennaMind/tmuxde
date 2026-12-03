import { useEffect, useState } from "react";
import { GitCommitHorizontal, WrapText, X } from "lucide-react";
import { cx } from "@/shared/ui/kit";
import { useRelayClient } from "@/features/connection/useWebsocket";
import { useConnectionStore } from "@/features/connection/connectionStore";
import { useMainTabsStore, type CommitTab } from "@/features/workspace/mainTabsStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { CommitDetail } from "./CommitView";
import { HeaderButton } from "@/features/workspace/PanelHeader";
import { Notice } from "@/shared/Notice";
import { useRepositoryQuery } from "./useRepositoryQuery";
import type { RepositoryClient } from "./repositoryRequest";

/** A commit and its whole patch in the desktop main area. */
export function CommitTabView({ tab, className }: { tab: CommitTab; className?: string }) {
  const client = useRelayClient();
  const status = useConnectionStore((s) => s.status);
  const closeTab = useMainTabsStore((s) => s.closeTab);
  const wrap = useSettingsStore((s) => s.wrapLines);
  const setWrap = useSettingsStore((s) => s.setWrapLines);
  const short = tab.hash.slice(0, 7);

  return (
    <section
      aria-label={`Commit ${short}`}
      // Ctrl with -, = and 0 size the code here. See fontZoom.ts.
      data-zoom-surface="code"
      // Desk distance code sizes for `text-code`. See globals.css.
      className={cx(
        "flex min-h-0 min-w-0 flex-col bg-surface-base [--code-leading:1.6] [--code-meta-size:0.75rem] [--code-size:0.8125rem]",
        className,
      )}
    >
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b ps-3 pe-1 font-chrome">
        <GitCommitHorizontal className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
        <span className="min-w-0 truncate text-ui-md font-medium" title={tab.subject}>
          {tab.subject || short}
        </span>
        {tab.subject && <span className="shrink-0 font-mono text-xs text-text-muted">{short}</span>}
        <span className="flex-1" />
        <HeaderButton label="Wrap lines" pressed={wrap} onClick={() => setWrap(!wrap)}>
          <WrapText className={cx("h-4 w-4", wrap && "text-brand")} />
        </HeaderButton>
        <HeaderButton label="Close" onClick={() => closeTab(tab.id)}>
          <X className="h-4 w-4" />
        </HeaderButton>
      </div>
      {client && status === "connected" ? (
        <CommitTabBody client={client} tab={tab} wrap={wrap} />
      ) : (
        <Notice>Connect to view this commit.</Notice>
      )}
    </section>
  );
}

function CommitTabBody({
  client,
  tab,
  wrap,
}: {
  client: RepositoryClient;
  tab: CommitTab;
  wrap: boolean;
}) {
  const [retry, setRetry] = useState(0);
  const query = useRepositoryQuery(
    client,
    {
      id: tab.paneId,
      action: "show",
      path: tab.contextPath,
      commit: tab.hash,
    },
    retry,
  );
  const result = query.result?.kind === "show" ? query.result : undefined;

  // A tab opened from a parent link learns its subject here.
  const subject = result?.commit.subject;
  useEffect(() => {
    if (subject !== undefined) useMainTabsStore.getState().nameCommit(tab.id, subject);
  }, [subject, tab.id]);

  if (query.error)
    return (
      <div className="px-4 py-6">
        <p role="alert" className="text-sm text-signal-failed">
          {query.error}
        </p>
        <button
          type="button"
          onClick={() => setRetry((n) => n + 1)}
          className="mt-3 min-h-8 rounded-md border px-3 text-ui-md hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
        >
          Try again
        </button>
      </div>
    );
  if (query.loading || !result) return <Notice>Loading commit</Notice>;
  return (
    <CommitDetail
      result={result}
      wrap={wrap}
      onOpenCommit={(hash) =>
        useMainTabsStore.getState().openCommit({
          machineId: tab.machineId,
          sessionName: tab.sessionName,
          paneId: tab.paneId,
          hash,
          subject: "",
          contextPath: tab.contextPath,
        })
      }
    />
  );
}
