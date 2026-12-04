import { create } from "zustand";
import type { AgentComment } from "./commentContext";
export const empty: AgentComment[] = [];
export const useComments = create<{
  batches: Record<string, AgentComment[]>;
  lastPrompt: Record<string, string>;
}>(() => ({ batches: {}, lastPrompt: {} }));
