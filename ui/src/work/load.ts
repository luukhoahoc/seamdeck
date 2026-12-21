// Loading a view's items, and a small store the sidebar reads its counts from.

import { useSyncExternalStore } from "react";
import type { HostPort } from "../host/port";
import { type IssueClient, type Ticket, issueClient } from "./issues";
import { type Mr, type Pipeline, reviewClient } from "./review";
import { type ListCacheMode, type Run, type Target, runner } from "./transport";

export type Loaded =
  | { kind: "issues"; items: Ticket[]; columns: string[]; move: IssueClient["move"] }
  | { kind: "mrs"; items: Mr[] }
  | { kind: "pipelines"; items: Pipeline[] };

/** Group pipelines are refused before any request (BR-W04). */
export const needsOneProject = (t: Target) => t.kind === "pipelines" && t.scope === "group";

async function loadItems(t: Target, run: Run, runList: Run): Promise<Loaded> {
  if (t.kind === "issues") {
    // Linear's workflow state IDs are private to the client that fetched this list.
    // Keep its move operation, but do not cache the subsequent reads or writes.
    let listing = true;
    const c = issueClient(t, (req) => (listing ? runList : run)(req));
    try {
      const items = await c.list();
      return { kind: "issues", items, columns: c.columns(), move: c.move };
    } finally {
      listing = false;
    }
  }
  const r = reviewClient(t, runList);
  if (t.kind === "mrs") return { kind: "mrs", items: await r.mrs() };
  return { kind: "pipelines", items: await r.pipelines() };
}

/** Publish a usable list first, then revalidate once if any of its RPC replies was stale. */
export async function loadList(
  t: Target,
  host: HostPort,
  mode: ListCacheMode,
  isCurrent: () => boolean,
  publish?: (list: CachedList) => void,
) {
  const run = runner(host);
  for (let cache = mode; isCurrent(); cache = "refresh") {
    const previous = lists.get(t.id);
    let stale = false;
    const data = await loadItems(t, run, runner(host, cache, () => { stale = true; }));
    if (!isCurrent() || lists.get(t.id) !== previous) return;
    const list = rememberList(t, data, stale);
    publish?.(list);
    if (cache === "refresh" || !stale) return;
  }
}

/** What the sidebar shows next to a view: open issues, open MRs, or the last pipeline's status. */
export interface Badge {
  count?: number;
  status?: string;
  tone?: string;
}

export function badgeOf(d: Loaded): Badge {
  if (d.kind === "issues") return { count: d.items.filter((x) => x.state !== "closed").length };
  if (d.kind === "mrs") return { count: d.items.length };
  const last = d.items[0];
  return last ? { status: last.status, tone: last.tone } : {};
}

const badges = new Map<string, Badge>();
const subs = new Set<() => void>();
let version = 0;
export function setBadge(viewId: string, b: Badge) {
  badges.set(viewId, b);
  version++;
  for (const f of subs) f();
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export function useBadge(viewId: string): Badge | undefined {
  useSyncExternalStore(subscribe, () => version);
  return badges.get(viewId);
}

/**
 * The last list of each view, so going back to a view shows it at once and refreshes behind it
 * (stale-while-revalidate). Keyed by the resolved target: an edited view never shows old rows.
 */
export interface CachedList {
  data: Loaded;
  /** A stale core reply or local edit must revalidate even on a quick revisit. */
  at: number | null;
}
const lists = new Map<string, CachedList & { key: string }>();
/** Younger than this, a revisit does not refetch at once; the regular poll still runs. */
export const FRESH_MS = 30_000;
export function cachedList(t: Target): CachedList | undefined {
  const c = lists.get(t.id);
  return c && c.key === JSON.stringify(t) ? c : undefined;
}
function rememberList(t: Target, data: Loaded, stale: boolean): CachedList {
  const c = { key: JSON.stringify(t), data, at: stale ? null : Date.now() };
  lists.set(t.id, c);
  setBadge(t.id, badgeOf(data));
  return c;
}
/** Keep the changed row visible, but let the next fetch recompute the list and its filters. */
export function replaceListItem(t: Target, item: Loaded["items"][number]): CachedList | undefined {
  const c = cachedList(t);
  if (!c) return;
  const data = {
    ...c.data,
    items: c.data.items.map((x) => (x.id === item.id ? item : x)),
  } as Loaded;
  return rememberList(t, data, true);
}

/** Tests start from nothing. */
export function resetWorkCache() {
  lists.clear();
  badges.clear();
  version++;
}
