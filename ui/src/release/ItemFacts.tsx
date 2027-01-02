import { CircleAlert, CircleCheck, CircleDot, GitMerge, GitPullRequest, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useHost } from "../host/context";
import { useT } from "../i18n";
import { type Ticket, gitlabReq } from "../work/issues";
import { graphql } from "../work/reactions";
import type { Mr } from "../work/review";
import { taskItems } from "../work/tasks";
import { type Run, type Target, parseJson, runner } from "../work/transport";
import { errText } from "../work/ui/drawer";
import { type Saved, checkCommits, landedSha, savedFor } from "./landed";
import { type Change, groupOf } from "./verdict";

type Raw = Record<string, any>; // tracker JSON
export type FactItem = { kind: "issue"; ticket: Ticket } | { kind: "mr"; mr: Mr };

interface Link {
  kind: "issue" | "mr";
  key: string;
  title: string;
  url: string;
  state: "opened" | "merged" | "closed";
  draft: boolean;
  /** Branch it goes into, and the commit that carried it there. */
  into: string;
  sha: string | null;
  /** Project path: a change is compared in the checkout chosen for its own project. */
  project: string;
}

const LIMIT = 100;
const SHOWN = 6;
/** What is still open decides first; an abandoned request decides nothing. */
const ORDER = { opened: 0, merged: 1, closed: 2 } as const;

const pathOf = (full: unknown) => String(full ?? "").split(/[#!]/)[0] ?? "";

/** What the tracker itself links to this item: merge requests of an issue, issues a merge request closes. */
async function links(t: Target, item: FactItem, run: Run): Promise<Link[]> {
  if (t.platform === "gitlab") {
    const id = item.kind === "issue" ? item.ticket.id : item.mr.id;
    const [pid, iid] = id.includes(":") ? id.split(":") : [encodeURIComponent(t.project), id];
    const path = item.kind === "issue" ? `projects/${pid}/issues/${iid}/related_merge_requests` : `projects/${pid}/merge_requests/${iid}/closes_issues`;
    const rows = parseJson<Raw[]>(await run(gitlabReq(t, "GET", `${path}?per_page=${LIMIT}`)));
    return rows.map((r) => ({
      kind: item.kind === "issue" ? "mr" : "issue",
      key: String(r.references?.full ?? r.iid).split("/").pop() ?? "",
      title: r.title ?? "",
      url: r.web_url ?? "",
      state: r.state === "merged" ? "merged" : r.state === "closed" ? "closed" : "opened",
      draft: !!r.draft,
      into: r.target_branch ?? "",
      sha: landedSha(r),
      project: pathOf(r.references?.full),
    }));
  }
  if (t.platform !== "github") return [];
  const [owner, name] = t.project.split("/");
  const at = `repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)})`;
  const node = "number title state url repository { nameWithOwner }";
  const q =
    item.kind === "issue"
      ? `query { ${at} { issue(number: ${Number(item.ticket.id)}) { links: closedByPullRequestsReferences(first: ${LIMIT}, includeClosedPrs: true) { nodes { ${node} isDraft baseRefName mergeCommit { oid } } } } } }`
      : `query { ${at} { pullRequest(number: ${Number(item.mr.id)}) { links: closingIssuesReferences(first: ${LIMIT}) { nodes { ${node} } } } } }`;
  const r = parseJson<Raw>(await run(graphql(t, q))).data?.repository;
  return (((r?.issue ?? r?.pullRequest)?.links?.nodes ?? []) as Raw[]).map((x) => ({
    kind: item.kind === "issue" ? "mr" : "issue",
    key: `${String(x.repository?.nameWithOwner ?? "").split("/").pop()}#${x.number}`,
    title: x.title ?? "",
    url: x.url ?? "",
    state: x.state === "MERGED" ? "merged" : x.state === "CLOSED" ? "closed" : "opened",
    draft: !!x.isDraft,
    into: x.baseRefName ?? "",
    sha: x.mergeCommit?.oid ?? null,
    project: x.repository?.nameWithOwner ?? "",
  }));
}

/**
 * Is it really finished? The linked work with its state, open checklist lines, and whether each
 * merged change is in the release last checked on the Release page. Every line leads to its source.
 */
export function ItemFacts({ target, item }: { target: Target; item: FactItem }) {
  const t = useT();
  const host = useHost();
  const [found, setFound] = useState<Link[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shipped, setShipped] = useState<Map<string, Change> | null>(null);
  const [n, setN] = useState(0);
  const id = item.kind === "issue" ? item.ticket.id : item.mr.id;
  const [all, setAll] = useState(false);

  useEffect(() => {
    let live = true;
    setFound(null);
    setError(null);
    setAll(false);
    links(target, item, runner(host)).then(
      (r) => live && setFound(r.sort((x, y) => ORDER[x.state] - ORDER[y.state])),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [target, item.kind, id, host, n]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each merged change that a Release page comparison covers, with that comparison.
  const own = item.kind === "mr" && item.mr.state === "merged" ? landedSha(item.mr.raw) : null;
  const into = item.kind === "mr" ? item.mr.target : "";
  const places = useMemo(() => {
    const out = new Map<string, Saved>();
    const add = (sha: string | null, project: string, branch: string) => {
      const saved = sha ? savedFor(target, project) : undefined;
      if (sha && saved && saved.source === branch) out.set(sha, saved);
    };
    add(own, target.project, into);
    for (const l of found ?? []) if (l.state === "merged") add(l.sha, l.project, l.into);
    return out;
  }, [own, into, found, target]);
  useEffect(() => {
    setShipped(null);
    if (!places.size) return;
    let live = true;
    const byRoot = new Map<string, { saved: Saved; shas: string[] }>();
    for (const [sha, saved] of places) byRoot.set(saved.root, { saved, shas: [...(byRoot.get(saved.root)?.shas ?? []), sha] });
    // A failed comparison leaves its changes out of the map: shown as "could not check", never as shipped.
    Promise.all([...byRoot.values()].map(({ saved, shas }) => checkCommits(host, saved.root, saved, shas).then((r) => r.changes, () => []))).then(
      (r) => live && setShipped(new Map(r.flat().map((c) => [c.commit, c]))),
    );
    return () => {
      live = false;
    };
  }, [host, places]);

  const tasks = taskItems(item.kind === "issue" ? item.ticket.body : item.mr.body);
  const left = tasks.filter((x) => !x.checked).length;
  const shipText = (sha: string | null) => {
    const saved = sha ? places.get(sha) : undefined;
    if (!saved || !shipped || !sha) return null;
    const c = shipped.get(sha);
    const g = groupOf(c);
    return <span className={g === "gap" ? "sd-tone-bad" : g === "in" ? "sd-tone-ok" : undefined}>{t(`facts.ship.${g}`, { target: saved.target, missing: c?.missing ?? 0, checked: c?.checked ?? 0 })}</span>;
  };
  const ownShip = shipText(own);
  if (!error && !found?.length && !left && !ownShip && item.kind === "mr") return null;
  const shown = all ? found : found?.slice(0, SHOWN);

  return (
    <section className="sd-section sd-facts" aria-label={t("facts.title")}>
      <div className="sd-section-head">
        <span>{t("facts.title")}</span>
      </div>
      {error ? (
        <div className="sd-notice sd-notice-error sd-notice-row" role="alert">
          <p>{t("facts.failed", { message: error })}</p>
          <button type="button" className="sd-btn" onClick={() => setN((x) => x + 1)}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}
      <ul>
        {ownShip ? (
          <li>
            <GitMerge className="sd-icon sd-tone-merged" aria-hidden="true" />
            <div>{ownShip}</div>
          </li>
        ) : null}
        {left ? (
          <li>
            <CircleAlert className="sd-icon sd-tone-warn" aria-hidden="true" />
            <div>{t("facts.tasks", { left, n: tasks.length })}</div>
          </li>
        ) : null}
        {!found && !error ? (
          <li className="sd-muted" role="status">
            <LoaderCircle className="sd-icon sd-spin" aria-hidden="true" />
            <div>{t("facts.reading")}</div>
          </li>
        ) : null}
        {shown?.map((l) => {
          const Icon = l.kind === "issue" ? (l.state === "opened" ? CircleDot : CircleCheck) : l.state === "merged" ? GitMerge : GitPullRequest;
          return (
            <li key={l.url}>
              <Icon className={l.state === "merged" ? "sd-icon sd-tone-merged" : "sd-icon sd-muted"} aria-hidden="true" />
              <div>
                <button type="button" className="sd-linkbtn" onClick={() => host.openUrl(l.url, true)}>
                  <span className="sd-key">{l.key}</span> {l.title}
                </button>
                <span className="sd-today-meta">
                  <span>{t(l.draft && l.state === "opened" ? "facts.state.draft" : `facts.state.${l.state}`, { into: l.into })}</span>
                  {shipText(l.sha)}
                </span>
              </div>
            </li>
          );
        })}
        {found && !found.length && item.kind === "issue" && target.platform !== "linear" ? <li className="sd-muted">{t("facts.noMr")}</li> : null}
      </ul>
      {found && shown && found.length > shown.length ? (
        <button type="button" className="sd-btn sd-facts-all" onClick={() => setAll(true)}>
          {t("today.showAll", { n: found.length })}
        </button>
      ) : null}
      {(found?.length ?? 0) >= LIMIT ? <p className="sd-muted">{t("facts.capped", { n: LIMIT })}</p> : null}
      {!places.size && found?.some((l) => l.state === "merged") ? (
        <a className="sd-facts-more" href="#/release">
          {t("facts.toRelease")}
        </a>
      ) : null}
    </section>
  );
}
