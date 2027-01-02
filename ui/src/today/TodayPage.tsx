import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { AtSign, CircleAlert, CircleCheckBig, CircleDot, GitPullRequest, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHost } from "../host/context";
import { useT } from "../i18n";
import { ago, columnMeta } from "../work/board";
import { type Ticket, columnsOf, issueClient } from "../work/issues";
import { FRESH_MS, setBadge } from "../work/load";
import { readIssue } from "../work/model";
import { type Mr, reviewClient } from "../work/review";
import { type Target, runner } from "../work/transport";
import { ItemPane } from "../work/ui/ItemPane";
import { DetailMode, errText } from "../work/ui/drawer";
import { type Inbox, loadInbox } from "./inbox";
import { LANES, type Lane, type Row, buildQueue, itemUrl } from "./queue";

/** Refresh every two minutes while the page is visible, like a saved view. */
const EVERY = 120_000;
/** Rows shown per lane before "show all". */
const FIRST = 8;
export const TODAY_BADGE = "today";

let cache: { key: string; box: Inbox; at: number } | null = null;
/** Tests start from nothing. */
export const resetToday = () => {
  cache = null;
};

/** Read every connection; the last answer stays on screen while a new one loads. */
function useInbox(connections: Connection[], views: View[]) {
  const host = useHost();
  const key = JSON.stringify([connections, views]);
  const [box, setBox] = useState<Inbox | null>(cache?.key === key ? cache.box : null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    const [conns, vs] = JSON.parse(key) as [Connection[], View[]];
    setLoading(true);
    const next = await loadInbox(conns, vs, runner(host));
    if (my !== seq.current) return;
    cache = { key, box: next, at: Date.now() };
    setBox(next);
    setLoading(false);
  }, [host, key]);
  useEffect(() => {
    if (cache?.key !== key || Date.now() - cache.at > FRESH_MS) void load();
    const h = setInterval(() => document.visibilityState === "visible" && void load(), EVERY);
    return () => {
      ++seq.current;
      clearInterval(h);
    };
  }, [load, key]);
  /** Show a change made in the drawer at once; the next read confirms it. */
  const replace = useCallback((target: Target, item: Ticket | Mr) => {
    setBox((b) => {
      if (!b) return b;
      const sources = b.sources.map((s) => {
        if (itemUrl(s.item.url) !== itemUrl(item.url)) return s;
        if (s.kind === "mr") return { ...s, item: { ...(item as Mr), key: s.item.key } };
        return { ...s, item: readIssue({ ...(item as Ticket), key: s.item.key }, target.platform, (c) => columnMeta(c).label) };
      });
      const next = { ...b, sources };
      cache = { key, box: next, at: 0 };
      return next;
    });
  }, [key]);
  return { box, loading, load, replace };
}

type Opened = { id: string; target: Target; item: { kind: "issue"; ticket: Ticket } | { kind: "mr"; mr: Mr }; tab?: "pipeline" };

/** What needs the user, most urgent first, each row with the one thing to do about it. */
export function TodayPage(props: {
  connections: Connection[];
  views: View[];
  write: boolean;
  compound: boolean;
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  lead: ReactNode;
  banner?: ReactNode;
}) {
  const t = useT();
  const host = useHost();
  const { box, loading, load, replace } = useInbox(props.connections, props.views);
  const rows = useMemo(() => (box ? buildQueue(box.sources, box.mentions, new Date()) : []), [box]);
  const byLane = useMemo(() => new Map(LANES.map((l) => [l, rows.filter((r) => r.lane === l)])), [rows]);
  const now = byLane.get("now")?.length ?? 0;
  useEffect(() => {
    if (box) setBadge(TODAY_BADGE, { count: now });
  }, [box, now]);

  // ── the open item ──
  const { params, setParams } = props;
  const openId = params.get("open");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const wanted = openId ? rows.find((r) => r.id === openId) : undefined;
  useEffect(() => {
    setOpenError(null);
    if (!openId) return setOpened(null);
    // Once open, the drawer owns the item: a merge or a close may take its row away.
    if (opened?.id === openId || !wanted) return;
    const s = wanted.source;
    if (s) {
      setOpened({ id: openId, target: s.target, item: s.kind === "issue" ? { kind: "issue", ticket: s.item } : { kind: "mr", mr: s.item }, tab: wanted.why === "ciFailed" ? "pipeline" : undefined });
      return;
    }
    const m = wanted.mention;
    if (!m) return;
    let live = true;
    setOpened(null);
    const run = runner(host);
    const read: Promise<Opened["item"]> =
      m.kind === "mr"
        ? reviewClient(m.target, run).getMr(m.id).then((mr) => ({ kind: "mr", mr }))
        : issueClient(m.target, run).get(m.id).then((ticket) => {
            if (!ticket) throw new Error(t("today.gone"));
            return { kind: "issue", ticket };
          });
    read.then(
      (item) => live && setOpened({ id: openId, target: m.target, item }),
      (e) => live && setOpenError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [openId, wanted, opened?.id, host, t]);

  const expanded = params.get("full") === "1";
  const detailMode = useMemo(() => ({ expanded, toggle: () => setParams({ full: expanded ? null : "1" }, true) }), [expanded, setParams]);
  const close = useCallback(() => setParams({ open: null, full: null }), [setParams]);
  const change = (x: Ticket | Mr) => {
    if (!opened) return;
    replace(opened.target, x);
    setOpened({ ...opened, item: opened.item.kind === "mr" ? { kind: "mr", mr: x as Mr } : { kind: "issue", ticket: x as Ticket } });
  };
  const cols = opened ? columnsOf(opened.target) : [];
  const detail = opened ? (
    <ItemPane
      key={opened.id}
      target={opened.target}
      item={opened.item}
      write={props.write}
      compound={props.compound}
      columns={cols.length ? ["Open", ...cols, "Closed"] : []}
      knownLabels={[...new Set((box?.sources ?? []).flatMap((s) => (s.target.project === opened.target.project ? s.item.labels : [])))]}
      onMove={async (x, c) => change(await issueClient(opened.target, runner(host)).move(x, c))}
      onChange={change}
      onClose={close}
      tab={opened.tab}
    />
  ) : null;

  const clean = box && !box.failed.length;
  return (
    <DetailMode.Provider value={detailMode}>
      <header className="sd-topbar">
        {props.lead}
        <div className="sd-crumbs">
          <h1>{t("today.title")}</h1>
        </div>
        <span className="sd-toolbar-gap" />
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("view.refresh")} aria-label={t("view.refresh")} disabled={loading} onClick={() => void load()}>
          <RefreshCw className={loading ? "sd-icon sd-spin" : "sd-icon"} />
        </button>
      </header>
      {props.banner}
      <div className="sd-work" data-detail={detail ? (expanded ? "full" : "side") : undefined} aria-busy={loading}>
        <div className="sd-pane">
          <div className="sd-content sd-today">
            <div className="sd-pagehead">
              <div>
                <h2 role="status">{!box ? t("today.reading") : now ? t("today.headNow", { n: now }) : clean ? t("today.headClear") : t("today.headPartial")}</h2>
                {box ? <p>{now ? t("today.subNow") : byLane.get("next")?.length ? t("today.subNext") : clean ? t("today.subClear") : t("today.subPartial")}</p> : null}
              </div>
            </div>
            {box?.failed.map((f) => (
              <div key={`${f.conn}:${f.part}`} className="sd-notice sd-notice-error sd-notice-row sd-inset" role="alert">
                <CircleAlert className="sd-icon" />
                <p>{t("today.failed", { part: t(`today.part.${f.part}`), conn: f.conn, message: f.message })}</p>
                <button type="button" className="sd-btn" disabled={loading} onClick={() => void load()}>
                  {t("common.retry")}
                </button>
              </div>
            ))}
            {openError ? (
              <div className="sd-notice sd-notice-error sd-notice-row sd-inset" role="alert">
                <p>{t("drawer.failed", { message: openError })}</p>
                <button type="button" className="sd-btn" onClick={close}>
                  {t("common.close")}
                </button>
              </div>
            ) : null}
            {!box ? <Placeholder /> : null}
            {LANES.map((lane) => (
              <LaneList key={lane} lane={lane} write={props.write} rows={byLane.get(lane) ?? []} openId={openId} onOpen={(id) => setParams({ open: id })} />
            ))}
            {clean && !rows.length ? (
              <div className="sd-state">
                <span className="sd-state-icon">
                  <CircleCheckBig className="sd-icon sd-tone-ok" />
                </span>
                <p>{t("today.nothing")}</p>
              </div>
            ) : null}
            {box?.capped.map((c) => (
              <p key={`${c.conn}:${c.part}`} className="sd-muted sd-today-note">
                {t("today.capped", { part: t(`today.part.${c.part}`), conn: c.conn })}
              </p>
            ))}
          </div>
        </div>
        {detail}
      </div>
    </DetailMode.Provider>
  );
}

function Placeholder() {
  return (
    <div className="sd-list" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="sd-row">
          <span className="sd-skeleton sd-sk-dot" />
          <span className="sd-skeleton sd-sk-line" />
        </div>
      ))}
    </div>
  );
}

/** Work that waits on others, and mentions, start folded: they are to know, not to do. */
function LaneList(props: { lane: Lane; write: boolean; rows: Row[]; openId: string | null; onOpen: (id: string) => void }) {
  const t = useT();
  const { lane, rows } = props;
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  const list = (
    <>
      <ul className="sd-today-list">
        {shown.map((r) => (
          <TodayRow key={r.id} row={r} write={props.write} current={r.id === props.openId} onOpen={() => props.onOpen(r.id)} />
        ))}
      </ul>
      {shown.length < rows.length ? (
        <button type="button" className="sd-btn sd-btn-ghost sd-today-more" onClick={() => setAll(true)}>
          {t("today.showAll", { n: rows.length })}
        </button>
      ) : null}
    </>
  );
  const head = (
    <>
      <span>{t(`today.lane.${lane}`)}</span>
      <span className="sd-nav-count">{rows.length}</span>
    </>
  );
  if (lane === "waiting" || lane === "mentions")
    return (
      <details className="sd-today-lane">
        <summary className="sd-group">{head}</summary>
        {list}
      </details>
    );
  return (
    <section className="sd-today-lane" aria-label={t(`today.lane.${lane}`)}>
      <h3 className="sd-group">{head}</h3>
      {list}
    </section>
  );
}

const TONE: Partial<Record<Row["why"], string>> = { conflict: "bad", ciFailed: "bad", overdue: "bad", rework: "warn", changes: "warn", blocked: "warn", merge: "ok" };

function TodayRow({ row, write, current, onOpen }: { row: Row; write: boolean; current: boolean; onOpen: () => void }) {
  const t = useT();
  // A read-only host cannot merge or reply: the button must not promise it.
  const act = !write && (row.do === "merge" || row.do === "reply") ? "open" : row.do;
  const Icon = row.why === "mention" ? AtSign : row.kind === "mr" ? GitPullRequest : CircleDot;
  const tone = TONE[row.why];
  const why = row.why === "dueSoon" && row.days === 0 ? t("today.why.dueToday") : t(`today.why.${row.why}`, { n: row.days ?? 0 });
  return (
    // The button is the control; a click anywhere on the row is a shortcut to it.
    <li className="sd-today-row" aria-current={current || undefined} onClick={onOpen}>
      <Icon className="sd-icon sd-muted" aria-hidden="true" />
      <div className="sd-today-main">
        <span className="sd-today-title">{row.title}</span>
        <span className="sd-today-meta">
          <span className={tone ? `sd-today-why sd-tone-${tone}` : "sd-today-why"}>{why}</span>
          <span className="sd-key">{row.key}</span>
          {row.mention ? (
            <span className="sd-ellipsis">{row.mention.by ? t("today.mentionBy", { who: row.mention.by, ago: ago(row.mention.at) }) : ago(row.mention.at)}</span>
          ) : null}
        </span>
      </div>
      <button
        type="button"
        className={row.lane === "now" ? "sd-btn sd-today-do" : "sd-btn sd-btn-ghost sd-today-do"}
        aria-label={`${t(`today.do.${act}`)}: ${row.key} ${row.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
      >
        {t(`today.do.${act}`)}
      </button>
    </li>
  );
}
