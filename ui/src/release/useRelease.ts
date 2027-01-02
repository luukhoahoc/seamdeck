import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { useEffect, useMemo, useRef, useState } from "react";
import { useHost } from "../host/context";
import { useProject } from "../insight/InsightPage";
import { placeTarget } from "../today/inbox";
import { runner } from "../work/transport";
import { errText } from "../work/ui/drawer";
import { type Pair, type Repo, type Result, connectionFor, defaultPair, defaultSince, loadRelease, savePair, savedPair, sinceSec } from "./landed";

/** Comparing takes seconds; the refresh button always reads again. */
const KEEP_MS = 120_000;
/** The last answer, so moving between Release and Insight does not compare everything again. */
let cache: { question: string; n: number; result: Result; at: number } | null = null;
/** Tests start from nothing. */
export const resetRelease = () => {
  cache = null;
};

/** The checkout, the two branches and the comparison that Release and Insight both stand on. */
export function useRelease(props: { connections: Connection[]; views: View[]; params: URLSearchParams }) {
  const host = useHost();
  const [current, , recent] = useProject();
  const { params } = props;
  const wanted = params.get("repo");
  const root = wanted && recent.includes(wanted) ? wanted : current;
  const [repo, setRepo] = useState<Repo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ to: string; result: Result } | null>(null);
  const [loading, setLoading] = useState(false);
  const [n, setN] = useState(0);

  useEffect(() => {
    if (!root) return;
    let live = true;
    setRepo(null);
    setAnswer(null);
    setError(null);
    host.invoke<Repo>("release.repo", { project: root }).then(
      (r) => live && setRepo(r),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [host, root]);

  const conn = useMemo(() => (repo ? connectionFor(repo, props.connections) : null), [repo, props.connections]);
  const base = useMemo(() => (repo ? (savedPair(repo) ?? defaultPair(repo)) : null), [repo]);
  const nowSec = useMemo(() => Math.floor(Date.now() / 1000), [repo, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const to = params.get("to") ?? base?.target ?? "";
  const from = params.get("from") ?? base?.source ?? "";
  const since = params.get("since") ?? (repo ? defaultSince(repo, nowSec) : "14d");
  const target = useMemo(() => (conn && repo?.path ? placeTarget(conn, props.views, "mrs", repo.path) : null), [conn, repo, props.views]);

  // An answer stays only under the question it was given for: a refresh keeps it, a new branch does not.
  const question = JSON.stringify([root, to, from, since]);
  const result = answer?.to === question ? answer.result : null;
  const seq = useRef(0);
  useEffect(() => {
    setError(null);
    if (!root || !repo || !target || !to || !from || to === from) return setLoading(false);
    const my = ++seq.current;
    if (cache?.question === question && cache.n === n && Date.now() - cache.at < KEEP_MS) {
      setAnswer({ to: question, result: cache.result });
      return setLoading(false);
    }
    const pair: Pair = { target: to, source: from };
    setLoading(true);
    loadRelease(host, root, target, pair, sinceSec(repo, since, nowSec), runner(host))
      .then(
        (r) => {
          if (my !== seq.current) return;
          cache = { question, n, result: r, at: Date.now() };
          setAnswer({ to: question, result: r });
          savePair(repo, root, pair);
        },
        (e) => {
          if (my !== seq.current) return;
          setAnswer(null);
          setError(errText(e));
        },
      )
      .finally(() => my === seq.current && setLoading(false));
    return () => {
      ++seq.current;
    };
  }, [host, root, repo, target, to, from, since, nowSec, question, n]);

  return { root, repo, conn, target, to, from, since, result, loading, error, refresh: () => setN((x) => x + 1) };
}
