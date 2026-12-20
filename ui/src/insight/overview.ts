import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HostPort } from "../host/port";
import { type Counts, type ReadResult, type TopicFile, actorName, count, insightApi, live, shown, signature } from "./model";

/**
 * One line per topic for the sidebar and the Topics list: how far it is proven and what needs a
 * person (failing, older than the code, blocked). Kept per project in one store, so the sidebar
 * and the pages share a read and the stale lookup runs only when a file changed.
 */
export interface TopicSummary {
  dir: string;
  file: string;
  id: string;
  refs: string[];
  counts: Counts;
  fail: number;
  /** null: git could not tell (no repo, unknown commit). */
  recheck: number | null;
  blockers: number;
  last: { who: string; at: string; agent: boolean } | null;
  attention: boolean;
}
export interface Overview {
  root: string;
  topics: TopicSummary[];
  errors: ReadResult["errors"];
}

/** Who wrote the topic last, from the newest check or decision it records. */
export function lastWrite(t: TopicFile["insight"]): TopicSummary["last"] {
  const marks = [
    ...t.checks.filter((c) => c.checked_at && c.by).map((c) => ({ at: c.checked_at as string, by: c.by })),
    ...t.decisions.map((d) => ({ at: d.at, by: d.by })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const m = marks[0];
  return m?.by ? { who: actorName(m.by), at: m.at, agent: m.by.kind === "agent" } : null;
}

/** Worst first: failing, then older than the code, then blocked; a topic with nothing to do sinks. */
const rank = (s: TopicSummary) => (s.fail ? 0 : s.recheck ? 1 : s.blockers ? 2 : 3);

const store = new Map<string, { sig: string; value: Overview }>();
const pending = new Map<string, Promise<void>>();
const subs = new Set<() => void>();
let revision = 0;
const emit = () => {
  revision++;
  for (const f of subs) f();
};

/** Read (or take the page's read) and rebuild the summary when something changed. */
export function refreshOverview(host: HostPort, project: string, read?: ReadResult): Promise<void> {
  const run = async () => {
    const api = insightApi(host, project);
    const res = read ?? (await api.read());
    const sig = signature(res);
    if (store.get(project)?.sig === sig) return;
    const stale = await Promise.all(res.topics.map((t) => api.stale(t.insight.topic).catch(() => null)));
    const topics = res.topics.map((t, i): TopicSummary => {
      const checks = live(t.insight);
      const rows = stale[i]?.checks ?? null;
      const recheck = rows ? rows.filter((r) => r.stale === true).length : null;
      const fail = checks.filter((c) => shown(c) === "fail").length;
      const blockers = t.insight.open_items.filter((o) => o.status === "open" && o.kind === "blocker").length;
      return {
        dir: t.dir,
        file: t.file,
        id: t.insight.topic,
        refs: t.insight.refs,
        counts: count(checks),
        fail,
        recheck,
        blockers,
        last: lastWrite(t.insight),
        attention: fail > 0 || (recheck ?? 0) > 0 || blockers > 0,
      };
    });
    topics.sort((a, b) => rank(a) - rank(b));
    store.set(project, { sig, value: { root: res.root, topics, errors: res.errors } });
    emit();
  };
  // A page read always wins; a background refresh joins the one in flight.
  if (read) return run();
  const p = pending.get(project) ?? run().finally(() => pending.delete(project));
  pending.set(project, p);
  return p;
}

const SIDEBAR_POLL = 30_000;

/** The summary of one project; loads it once and refreshes it slowly while the tab is visible. */
export function useOverview(host: HostPort, project: string | null): Overview | null {
  const value = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => (project ? (store.get(project)?.value ?? null) : null),
  );
  useEffect(() => {
    if (!project) return;
    const go = () => void refreshOverview(host, project).catch(() => undefined);
    if (!store.has(project)) go();
    const h = setInterval(() => document.visibilityState === "visible" && go(), SIDEBAR_POLL);
    return () => clearInterval(h);
  }, [host, project]);
  return value;
}

/** A sequential refresh queue for the combined list, not a timer per project. */
export function useProjectQueue(host: HostPort, paths: string[]) {
  const version = useSyncExternalStore((notify) => {
    subs.add(notify);
    return () => { subs.delete(notify); };
  }, () => revision);
  const [failed, setFailed] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (paths.length < 2) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const errors: string[] = [];
      for (const path of paths) {
        if (disposed) return;
        try { await refreshOverview(host, path); }
        catch { errors.push(path); }
      }
      if (disposed) return;
      setFailed(errors);
      timer = setTimeout(refresh, SIDEBAR_POLL);
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [host, paths, retry]);
  const result = useMemo(() => {
    const topics = paths.flatMap((project) => {
      const value = store.get(project)?.value;
      return value?.topics.map((topic) => ({ ...topic, project, root: value.root })) ?? [];
    });
    const errors = paths.flatMap((project) => store.get(project)?.value.errors.map((error) => ({
      ...error, file: `${project}/${error.file}`,
    })) ?? []);
    return { topics: topics.sort((a, b) => rank(a) - rank(b)), errors,
      loading: paths.some((p) => !store.has(p) && !failed.includes(p)), failed };
  }, [version, paths, failed]);
  return { ...result, reload: () => setRetry((n) => n + 1) };
}

export function useQueueCounts(paths: string[]) {
  useSyncExternalStore((notify) => {
    subs.add(notify);
    return () => { subs.delete(notify); };
  }, () => revision);
  if (paths.some((path) => !store.has(path))) return null;
  return paths.flatMap((path) => store.get(path)?.value.topics ?? []);
}

/** Tests start from an empty store. */
export const resetOverview = () => {
  store.clear();
  pending.clear();
};
