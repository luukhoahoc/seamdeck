import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { CircleAlert, CircleCheckBig, CircleHelp, MessageSquarePlus, PackageSearch, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useHost } from "../host/context";
import { useT } from "../i18n";
import { useHand } from "../kit/hand";
import { type Result, isOldFetch } from "../release/landed";
import { useRelease } from "../release/useRelease";
import { ago, columnMeta } from "../work/board";
import { type Ticket, columnsOf, issueClient } from "../work/issues";
import { readIssue } from "../work/model";
import type { Mr } from "../work/review";
import { type Target, runner } from "../work/transport";
import { ItemPane } from "../work/ui/ItemPane";
import { State } from "../work/ui/WorkView";
import { DetailMode, errText } from "../work/ui/drawer";
import { type Finding, RULES, type Rule, checkBrief, fileCount, findings } from "./checks";
import { type Checked, loadChecks } from "./loadChecks";

const FIRST = 8;
const TONE: Record<Rule, string> = { half: "bad", openMr: "warn", lag: "warn", clash: "warn", waiting: "" };

/** The facts last read, beside the comparison they belong to: coming back to the page is instant. */
let last: { of: Result; checked: Checked } | null = null;
/** Only a stale issue status is fixed on the issue; everything else is decided on the change. */
const subject = (f: Finding) => (f.rule === "lag" ? f.issues[0] : undefined);

type Opened = { id: string; target: Target; item: { kind: "issue"; ticket: Ticket } | { kind: "mr"; mr: Mr } };

/** Where the tracker and the code disagree, read at this moment. Every row leads to its source. */
export function ChecksPage(props: {
  connections: Connection[];
  views: View[];
  write: boolean;
  compound: boolean;
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  lead: ReactNode;
}) {
  const t = useT();
  const host = useHost();
  const hand = useHand();
  const { params, setParams, connections, views } = props;
  const rel = useRelease({ connections, views, params });
  const { conn, target, result } = rel;
  const [data, setData] = useState(last);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    if (!conn || !target || !result || last?.of === result) return;
    let live = true;
    loadChecks(conn, views, target, result.items, runner(host)).then(
      (checked) => {
        if (!live) return;
        // A read that failed in part is shown, and read again next time.
        last = checked.failed ? null : { of: result, checked };
        setData({ of: result, checked });
      },
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [host, conn, views, target, result]);
  // Facts stay only beside the comparison they were read for.
  const checked = data && data.of === result ? data.checked : null;
  const list = useMemo(() => (checked ? findings(checked) : []), [checked]);
  const problems = list.filter((f) => f.rule !== "waiting");
  const unsure = result?.items.filter((x) => x.group === "unsure").length ?? 0;
  const fetched = result?.report.fetched_at ?? null;
  const old = isOldFetch(fetched);
  const whole = !!checked && !old && !checked.failed && !checked.capped && checked.issuesRead && !result?.capped && !unsure;

  const openId = params.get("open");
  const [opened, setOpened] = useState<Opened | null>(null);
  const wanted = openId ? list.find((f) => f.id === openId) : undefined;
  useEffect(() => {
    if (!openId) return setOpened(null);
    if (opened?.id === openId || !wanted || !target) return;
    const issue = subject(wanted);
    setOpened({ id: openId, ...(issue ? { target: issue.target, item: { kind: "issue", ticket: issue.item } } : { target, item: { kind: "mr", mr: wanted.mr } }) });
  }, [openId, wanted, opened?.id, target]);
  const expanded = params.get("full") === "1";
  const detailMode = useMemo(() => ({ expanded, toggle: () => setParams({ full: expanded ? null : "1" }, true) }), [expanded, setParams]);
  const close = useCallback(() => setParams({ open: null, full: null }), [setParams]);
  const change = (x: Ticket | Mr) =>
    setOpened(
      (o) =>
        o && {
          ...o,
          item: o.item.kind === "mr" ? { kind: "mr", mr: x as Mr } : { kind: "issue", ticket: readIssue({ ...(x as Ticket), key: o.item.ticket.key }, o.target.platform, (c) => columnMeta(c).label) },
        },
    );
  const cols = opened ? columnsOf(opened.target) : [];

  const failure = rel.error ?? error;
  const branch = result?.report.target.name ?? rel.to;
  let body: ReactNode;
  if (!rel.root || (rel.repo && !conn))
    body = (
      <State icon={<PackageSearch className="sd-icon" />} title={t(rel.root ? "rel.noConn" : "chk.noFolder")} text={t(rel.root ? "chk.noConnBody" : "chk.noFolderBody")}>
        <button type="button" className="sd-btn sd-btn-primary" onClick={() => setParams({ pick: "1" })}>
          {t("rel.otherFolder")}
        </button>
      </State>
    );
  else if (failure)
    body = (
      <div className="sd-notice sd-notice-error sd-notice-row sd-inset" role="alert">
        <CircleAlert className="sd-icon" />
        <p>{t("chk.failed", { message: failure })}</p>
        <button type="button" className="sd-btn" onClick={rel.refresh}>
          {t("common.retry")}
        </button>
      </div>
    );
  else if (rel.repo && (!rel.to || !rel.from || rel.to === rel.from))
    body = (
      <State icon={<PackageSearch className="sd-icon" />} title={t("rel.pickTwo")}>
        <a className="sd-btn sd-btn-primary" href="#/release">
          {t("chk.chooseBranches")}
        </a>
      </State>
    );
  else if (!checked || !result)
    body = (
      <div className="sd-pagehead">
        <div>
          <h2 role="status">{t("chk.reading")}</h2>
          <p>{t(result ? "chk.readingIssues" : "chk.readingCode", { target: branch })}</p>
        </div>
      </div>
    );
  else {
    const Icon = problems.length ? CircleAlert : whole ? CircleCheckBig : CircleHelp;
    body = (
      <>
        <div className="sd-rel-verdict" role="status">
          <Icon className={`sd-icon sd-tone-${problems.length ? "bad" : whole ? "ok" : "warn"}`} aria-hidden="true" />
          <div>
            <h2>{problems.length ? t("chk.head", { n: problems.length }) : t(whole ? "chk.clear" : "chk.partial")}</h2>
            <p>{t(problems.length ? (problems[0]?.rule === "half" ? "chk.sub" : "chk.subOther") : whole ? "chk.subClear" : "chk.subPartial")}</p>
            <p className="sd-muted">
              {t("chk.basis", { merged: checked.merged.length, open: checked.open.length, target: branch })}
              {checked.issuesRead ? "" : ` ${t("chk.noIssues")}`}
              {checked.capped || result.capped ? ` ${t("chk.capped")}` : ""}
              {unsure ? ` ${t("chk.unsure", { n: unsure })}` : ""}
              {old ? ` ${fetched == null ? t("rel.neverFetched") : t("rel.fetched", { ago: ago(new Date(fetched * 1000).toISOString()) })} ${t("rel.fetchHint")}` : ""}
            </p>
          </div>
          {problems.length ? (
            <button type="button" className="sd-btn" onClick={() => void hand(checkBrief(problems, branch))}>
              <MessageSquarePlus className="sd-icon" />
              {t("chk.ask")}
            </button>
          ) : null}
        </div>
        {checked.failed ? (
          <div className="sd-notice sd-notice-error sd-notice-row sd-inset" role="alert">
            <CircleAlert className="sd-icon" />
            <p>{t("chk.someFailed", { n: checked.failed, message: checked.reason })}</p>
            <button type="button" className="sd-btn" disabled={rel.loading} onClick={rel.refresh}>
              {t("common.retry")}
            </button>
          </div>
        ) : null}
        {RULES.map((r) => (
          <RuleList key={r} rule={r} rows={list.filter((f) => f.rule === r)} branch={branch} openId={openId} onOpen={(id) => setParams({ open: id })} />
        ))}
      </>
    );
  }

  const busy = rel.loading || (!!result && !checked && !error);
  return (
    <DetailMode.Provider value={detailMode}>
      <header className="sd-topbar">
        {props.lead}
        <div className="sd-crumbs">
          <h1>{t("chk.title")}</h1>
        </div>
        <span className="sd-toolbar-gap" />
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("view.refresh")} aria-label={t("view.refresh")} disabled={busy || !target} onClick={rel.refresh}>
          <RefreshCw className={busy ? "sd-icon sd-spin" : "sd-icon"} />
        </button>
      </header>
      <div className="sd-work" data-detail={opened ? (expanded ? "full" : "side") : undefined} aria-busy={busy}>
        <div className="sd-pane">
          <div className="sd-content sd-today">{body}</div>
        </div>
        {opened ? (
          <ItemPane
            key={opened.id}
            target={opened.target}
            item={opened.item}
            write={props.write}
            compound={props.compound}
            columns={cols.length ? ["Open", ...cols, "Closed"] : []}
            knownLabels={opened.item.kind === "mr" ? opened.item.mr.labels : opened.item.ticket.labels}
            onMove={async (x, c) => change(await issueClient(opened.target, runner(host)).move(x, c))}
            onChange={change}
            onClose={close}
          />
        ) : null}
      </div>
    </DetailMode.Provider>
  );
}

function RuleList(props: { rule: Rule; rows: Finding[]; branch: string; openId: string | null; onOpen: (id: string) => void }) {
  const t = useT();
  const { rule, rows, branch } = props;
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <details className="sd-today-lane" open={rule !== "waiting"}>
      <summary className="sd-group">
        <span>{t(`chk.rule.${rule}`, { target: branch })}</span>
        <span className="sd-nav-count">{rows.length}</span>
      </summary>
      <p className="sd-muted sd-today-note">{t(`chk.todo.${rule}`, { target: branch })}</p>
      <ul className="sd-today-list">
        {shown.map((f) => (
          <FindingRow key={f.id} f={f} current={f.id === props.openId} onOpen={() => props.onOpen(f.id)} />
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

function FindingRow({ f, current, onOpen }: { f: Finding; current: boolean; onOpen: () => void }) {
  const t = useT();
  const host = useHost();
  const issue = subject(f)?.item;
  const key = issue?.key ?? f.mr.key;
  const title = issue?.title ?? f.mr.title;
  const sources = issue ? [f.mr, ...f.also] : [...f.issues.map((i) => i.item), ...f.also];
  const why =
    f.rule === "half"
      ? t("rel.why.missing", { missing: f.missing ?? 0, checked: f.checked ?? 0 })
      : f.rule === "lag"
        ? t("chk.why.lag", { status: issue?.status.name ?? "" })
        : f.rule === "clash"
          ? t("chk.why.clash", { n: f.files.length })
          : "";
  const act = t(issue ? "chk.openIssue" : "chk.openMr");
  return (
    <li className="sd-today-row sd-rel-row" aria-current={current || undefined}>
      <div className="sd-today-main">
        <span className="sd-today-title">{title}</span>
        <span className="sd-today-meta">
          {why ? <span className={`sd-today-why${TONE[f.rule] ? ` sd-tone-${TONE[f.rule]}` : ""}`}>{why}</span> : null}
          <span className="sd-key">{key}</span>
          {sources.map((x) => (
            <button key={x.url} type="button" className="sd-linkbtn" title={x.title} onClick={() => host.openUrl(x.url, true)}>
              {x.key}
            </button>
          ))}
        </span>
        {f.files.length ? (
          <details className="sd-rel-files">
            <summary>{t("chk.files", { n: fileCount(f) })}</summary>
            <ul>
              {f.files.slice(0, 20).map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
            {fileCount(f) > 20 ? <p className="sd-muted">{t("rel.moreFiles", { n: fileCount(f) - Math.min(f.files.length, 20) })}</p> : null}
          </details>
        ) : null}
      </div>
      <button type="button" className={f.rule === "half" ? "sd-btn sd-today-do" : "sd-btn sd-btn-ghost sd-today-do"} aria-label={`${act}: ${key} ${title}`} onClick={onOpen}>
        {act}
      </button>
    </li>
  );
}
