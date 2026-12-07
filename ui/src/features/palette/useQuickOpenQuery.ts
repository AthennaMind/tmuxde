import { useEffect, useRef, useState } from "react";
import type { RepoResult } from "@/protocol";
import {
  repositoryRequest,
  type RepositoryClient,
  type RepositoryQuery,
} from "@/features/repository/repositoryRequest";
import { replaceRequest } from "./replaceRequest";

type Result = Exclude<RepoResult, { kind: "error" }>;

/** Key every response so old results disappear before effects run. */
export function useQuickOpenQuery(
  client: RepositoryClient | null,
  query: RepositoryQuery | null,
  refresh: number,
  delay = 0,
) {
  const key = JSON.stringify([query, refresh]);
  const [state, setState] = useState<{
    key: string;
    client: RepositoryClient;
    result?: Result;
    error?: string;
  }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [client]);
  useEffect(() => {
    const [request] = JSON.parse(key) as [RepositoryQuery | null, number];
    if (!client || !request) return;
    let stale = false;
    const timer = setTimeout(() => {
      // Send the latest query at once. The machine cancels the older scan
      // of this connection, and its answer is dropped here.
      const { signal, result } = replaceRequest(active, (abort) =>
        repositoryRequest(client, request, abort),
      );
      result
        .then((answer) => {
          if (!stale && !signal.aborted) setState({ key, client, result: answer });
        })
        .catch((error: unknown) => {
          if (!stale && !signal.aborted)
            setState({
              key,
              client,
              error: error instanceof Error ? error.message : "Could not find files. Try again.",
            });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      stale = true;
    };
  }, [client, key, delay]);
  const current = state?.key === key && state.client === client ? state : undefined;
  return {
    result: current?.result,
    error: current?.error,
    loading: !!client && !!query && !current,
  };
}
