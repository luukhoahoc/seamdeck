import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { CircleAlert, CircleCheckBig, CircleHelp, FolderOpen, GitCompareArrows, MessageSquarePlus, PackageSearch, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useHost } from "../host/context";
import { useT, uiLocale } from "../i18n";
import { PickProject } from "../core/project";
import { useHand } from "../kit/hand";
import { SelectField } from "../kit/kit";
import { ago } from "../work/board";
import type { Ticket } from "../work/issues";
import type { Mr } from "../work/review";
import { ItemPane } from "../work/ui/ItemPane";
import { State } from "../work/ui/WorkView";
import { DetailMode } from "../work/ui/drawer";
import { type Result, isOldFetch } from "./landed";
import { useRelease } from "./useRelease";
import { GROUPS, type Group, type Landed, brief, verdictOf } from "./verdict";

const SINCE_DAYS = ["7d", "14d", "30d"] as const;
const FIRST = 12;

/**
 * Did finished work reach the branch that ships? Compares the content of every change merged into
 * the working branch with the release branch. It reports facts and never says "deploy".
 */
export function ReleasePage(props: {
  connections: Connection[];
  views: View[];
  write: boolean;
  compound: boolean;
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  onAddConnection: () => void;
  lead: ReactNode;
}) {
  const t = useT();
  const host = useHost();
  const { params, setParams } = props;
  const { root, repo, conn, target, to, from, since, result, loading, error, refresh } = useRelease(props);
  const picking = params.get("pick") === "1" || !root;

  const openId = params.get("open");
  const [opened, setOpened] = useState<Mr | null>(null);
  const hit = openId ? result?.items.find((x) => x.mr.id === openId)?.mr : undefined;
  useEffect(() => {
    if (!openId) setOpened(null);
    else if (hit) setOpened((o) => (o?.id === hit.id ? o : hit));
  }, [openId, hit]);
  const expanded = params.get("full") === "1";
  const detailMode = useMemo(() => ({ expanded, toggle: () => setParams({ full: expanded ? null : "1" }, true) }), [expanded, setParams]);
  const close = useCallback(() => setParams({ open: null, full: null }), [setParams]);
  const openMr = useCallback((id: string) => setParams({ open: id }), [setParams]);

  const names = useMemo(() => [...new Set([to, from, ...(repo?.branches ?? [])])].filter(Boolean), [repo, to, from]);
  const tags = (repo?.tags ?? []).slice(0, 30).map((x) => x.name);
  const opt = (v: string) => ({ value: v, label: v });
  const reset = { open: null, full: null };

  let body: ReactNode;
  if (picking) body = <PickProject onDone={(path) => setParams({ pick: null, repo: path ?? null })} />;
  else if (!repo)
    body = error ? (
      <State icon={<CircleAlert className="sd-icon sd-tone-bad" />} title={t("rel.repoFailed")} text={error}>
        <button type="button" className="sd-btn sd-btn-primary" onClick={() => setParams({ pick: "1" })}>
          {t("rel.otherFolder")}
        </button>
      </State>
    ) : (
      <State icon={<PackageSearch className="sd-icon" />} title={t("common.loading")} />
    );
  else if (!conn || !target)
    body = (
      <State icon={<PackageSearch className="sd-icon" />} title={t("rel.noConn")} text={repo.path ? t("rel.noConnBody", { place: `${repo.host}/${repo.path}` }) : t("rel.noRemote")}>
        <button type="button" className="sd-btn sd-btn-primary" onClick={() => (repo.path ? props.onAddConnection() : setParams({ pick: "1" }))}>
          {repo.path ? t("conn.add") : t("rel.otherFolder")}
        </button>
      </State>
    );
  else
    body = (
      <div className="sd-content sd-today">
        <div className="sd-rel-scope">
          <SelectField label={t("rel.target")} value={to} options={[{ value: "", label: t("rel.choose") }, ...[...names, ...tags.filter((x) => !names.includes(x))].map(opt)]} onChange={(v) => setParams({ to: v || null, ...reset })} />
          <SelectField label={t("rel.source")} value={from} options={[{ value: "", label: t("rel.choose") }, ...names.map(opt)]} onChange={(v) => setParams({ from: v || null, ...reset })} />
          <SelectField
            label={t("rel.since")}
            value={since}
            options={[...tags.map((x) => ({ value: x, label: t("rel.sinceTag", { tag: x }) })), ...SINCE_DAYS.map((d) => ({ value: d as string, label: t("rel.sinceDays", { n: Number.parseInt(d, 10) }) }))]}
            onChange={(v) => setParams({ since: v, ...reset })}
          />
        </div>
        {!to || !from || to === from ? <p className="sd-muted sd-today-note">{t("rel.pickTwo")}</p> : null}
        {error ? (
          <div className="sd-notice sd-notice-error sd-notice-row sd-inset" role="alert">
            <p>{t("rel.failed", { message: error })}</p>
            <button type="button" className="sd-btn" onClick={refresh}>
              {t("common.retry")}
            </button>
          </div>
        ) : null}
        {loading && !result ? (
          <p className="sd-muted sd-today-note" role="status">
            {t("rel.comparing", { target: to })}
          </p>
        ) : null}
        {result ? <Answer result={result} onOpen={openMr} openId={openId} /> : null}
      </div>
    );

  return (
    <DetailMode.Provider value={detailMode}>
      <header className="sd-topbar">
        {props.lead}
        <div className="sd-crumbs">
          <h1>{t("rel.title")}</h1>
        </div>
        <span className="sd-toolbar-gap" />
        {root && host.capabilities.projectPicker && !picking ? (
          <button type="button" className="sd-btn sd-btn-ghost" title={root} onClick={() => setParams({ pick: "1", ...reset })}>
            <FolderOpen className="sd-icon" />
            <span className="sd-ellipsis sd-rel-folder">{root.split(/[\\/]/).pop()}</span>
          </button>
        ) : null}
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("view.refresh")} aria-label={t("view.refresh")} disabled={loading || !target} onClick={refresh}>
          <RefreshCw className={loading ? "sd-icon sd-spin" : "sd-icon"} />
        </button>
      </header>
      <div className="sd-work" data-detail={opened && target ? (expanded ? "full" : "side") : undefined} aria-busy={loading}>
        <div className="sd-pane">{body}</div>
        {opened && target ? (
          <ItemPane
            key={opened.id}
            target={target}
            item={{ kind: "mr", mr: opened }}
            write={props.write}
            compound={props.compound}
            columns={[]}
            knownLabels={opened.labels}
            onChange={(x: Ticket | Mr) => setOpened(x as Mr)}
            onClose={close}
          />
        ) : null}
      </div>
    </DetailMode.Provider>
  );
}

const ICON = { gap: CircleAlert, unsure: CircleHelp, absent: GitCompareArrows, complete: CircleCheckBig, docs: CircleHelp, empty: CircleHelp } as const;
const TONE = { gap: "bad", unsure: "warn", absent: "idle", complete: "ok", docs: "idle", empty: "idle" } as const;

function Answer({ result, onOpen, openId }: { result: Result; onOpen: (id: string) => void; openId: string | null }) {
  const t = useT();
  const hand = useHand();
  const { report, items, capped } = result;
  const verdict = verdictOf(items, capped);
  const by = useMemo(() => new Map(GROUPS.map((g) => [g, items.filter((x) => x.group === g)])), [items]);
  const count = (g: Group) => by.get(g)?.length ?? 0;
  const gaps = by.get("gap") ?? [];
  const compared = items.length - count("docs");
  // Nothing unknown, only a list cut short: "0 unknown" would say nothing is wrong.
  const wording = verdict === "unsure" && !count("unsure") ? "cut" : verdict;
  const Icon = ICON[verdict];
  const fetched = report.fetched_at;
  const old = isOldFetch(fetched);
  return (
    <>
      <div className="sd-rel-verdict" role="status">
        <Icon className={`sd-icon sd-tone-${TONE[verdict]}`} aria-hidden="true" />
        <div>
          <h2>{t(`rel.verdict.${wording}`, { n: verdict === "gap" ? count("gap") : wording === "unsure" ? count("unsure") : verdict === "absent" ? count("absent") : compared, target: report.target.name })}</h2>
          <p>{t(`rel.next.${wording}`, { target: report.target.name, source: report.source.name })}</p>
          <p className="sd-muted">
            {t("rel.basis", { n: compared, target: report.target.name, sha: report.target.sha.slice(0, 9) })}{" "}
            {fetched == null ? t("rel.neverFetched") : t("rel.fetched", { ago: ago(new Date(fetched * 1000).toISOString()) })}
            {old ? ` ${t("rel.fetchHint")}` : ""}
            {capped ? ` ${t("rel.capped")}` : ""}
          </p>
        </div>
        {gaps.length ? (
          <button type="button" className="sd-btn sd-btn-primary" onClick={() => void hand(brief(report, gaps))}>
            <MessageSquarePlus className="sd-icon" />
            {t("rel.ask")}
          </button>
        ) : null}
      </div>
      {GROUPS.map((g) => (
        <GroupList key={g} group={g} rows={by.get(g) ?? []} openId={openId} onOpen={onOpen} target={report.target.name} />
      ))}
    </>
  );
}

function GroupList(props: { group: Group; rows: Landed[]; openId: string | null; onOpen: (id: string) => void; target: string }) {
  const t = useT();
  const { group, rows } = props;
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  const problem = group === "gap" || group === "unsure";
  return (
    <details className="sd-today-lane" open={problem}>
      <summary className="sd-group">
        <span>{t(`rel.group.${group}`, { target: props.target })}</span>
        <span className="sd-nav-count">{rows.length}</span>
      </summary>
      <p className="sd-muted sd-today-note">{t(`rel.about.${group}`, { target: props.target })}</p>
      <ul className="sd-today-list">
        {shown.map((x) => (
          <LandedRow key={x.mr.id} x={x} current={x.mr.id === props.openId} onOpen={() => props.onOpen(x.mr.id)} />
        ))}
      </ul>
      {shown.length < rows.length ? (
        <button type="button" className="sd-btn sd-btn-ghost sd-today-more" onClick={() => setAll(true)}>
          {t("today.showAll", { n: rows.length })}
        </button>
      ) : null}
    </details>
  );
}

function LandedRow({ x, current, onOpen }: { x: Landed; current: boolean; onOpen: () => void }) {
  const t = useT();
  const c = x.change;
  const why =
    x.group === "unsure"
      ? t(c?.status === "unknown" ? "rel.why.unknown" : c ? "rel.why.unclear" : "rel.why.noCommit")
      : c?.status === "skipped"
        ? t("rel.why.skipped")
        : c && x.group === "gap"
          ? t(c.reverted ? "rel.why.reverted" : c.picked ? "rel.why.promised" : "rel.why.stray", { missing: c.missing, checked: c.checked, there: c.checked - c.missing })
          : c?.missing
            ? t("rel.why.missing", { missing: c.missing, checked: c.checked })
            : "";
  return (
    <li className="sd-today-row sd-rel-row" aria-current={current || undefined}>
      <div className="sd-today-main">
        <span className="sd-today-title">{x.mr.title}</span>
        <span className="sd-today-meta">
          {why ? <span className={x.group === "gap" ? "sd-today-why sd-tone-bad" : "sd-today-why"}>{why}</span> : null}
          <span className="sd-key">{x.mr.key}</span>
          <span>{x.mr.author}</span>
          <span>{new Date(x.mergedAt).toLocaleDateString(uiLocale(), { day: "numeric", month: "short" })}</span>
        </span>
        {c?.files.length ? (
          <details className="sd-rel-files">
            <summary>{t("rel.files", { n: c.files.length + c.more_files })}</summary>
            <ul>
              {c.files.map((f) => (
                <li key={f.path}>
                  <code>{f.path}</code> <span className="sd-num">{`${f.missing}/${f.checked}`}</span>
                </li>
              ))}
            </ul>
            {c.more_files ? <p className="sd-muted">{t("rel.moreFiles", { n: c.more_files })}</p> : null}
          </details>
        ) : null}
      </div>
      <button type="button" className={x.group === "gap" ? "sd-btn sd-today-do" : "sd-btn sd-btn-ghost sd-today-do"} aria-label={`${t("rel.open")}: ${x.mr.key} ${x.mr.title}`} onClick={onOpen}>
        {t("rel.open")}
      </button>
    </li>
  );
}
