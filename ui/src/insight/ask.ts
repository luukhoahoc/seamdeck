import { useCallback } from "react";
import { useHost } from "../host/context";
import { useHand } from "../kit/hand";
import { useNotify } from "../kit/overlay";
import { type InsightApi, insightApi } from "./model";

/** Get a prompt from core and hand it to the user's agent (never sent without asking, BR-X04). */
export function useAsk() {
  const host = useHost();
  const hand = useHand();
  const notify = useNotify();
  return useCallback(
    async (project: string, q: Parameters<InsightApi["flowPrompt"]>[0]) => {
      try {
        await hand((await insightApi(host, project).flowPrompt(q)).text);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), "error");
      }
    },
    [host, hand, notify],
  );
}
