import type { View } from "@schema/View";
import { Flag, Folder, GitBranch, SlidersHorizontal, Tag, Eye, User, Zap, Columns3, List, GanttChart, Lock } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MessageKey, useT } from "../../i18n";
import { FilterMenu, MenuItem, MenuTitle, Popover, SortMenu, Tabs } from "../../kit/overlay";
import { Avatar, PriorityIcon } from "../../kit/visual";
import type { Zoom } from "../gantt";
import type { Ticket } from "../issues";
import {
  ISSUE_GROUPS,
  ISSUE_SORT,
  type Issue,
  type IssueGroupBy,
  type IssueSort,
  MR_GROUPS,
  MR_SORT,
  type MrGroupBy,
  type MrSort,
  type MrView,
  PIPE_BUCKETS,
  PIPE_SORT,
  PRIORITY_KEYS,
  type PipeBucket,
  type PipeSort,
  type SortDef,
  type SortDir,
  groupIssues,
  issueTie,
  mrTie,
  pipeTie,
  readSort,
  sortBy,
  sortPatch,
  labelScopes,
  labelText,
  matchQuery,
  pipeBucket,
  pipeTitle,
  pretty,
  splitLabel,
  statusKind,
  tally,
} from "../model";
import type { TopicSummary } from "../../insight/overview";
import type { Pipeline } from "../review";
import { IssueBoard, IssueList, IssueTimeline, MrList, PipelineList, groupMrs, sourceText } from "./layouts";

/** "None" in a multi-select (unassigned, no milestone). */
export const NONE = "~none";

export interface Params {
  get(k: string): string | null;
}
export type SetParams = (patch: Record<string, string | null>, replace?: boolean) => void;

/** Lists in the URL: comma-separated, commas inside a value escaped. */
export const readList = (p: Params, k: string): string[] =>
  (p.get(k) ?? "")
    .split(",")
    .filter(Boolean)
    .map((s) => s.replace(/%2C/g, ",").replace(/%25/g, "%"));
export const writeList = (v: string[]): string | null => (v.length ? v.map((s) => s.replace(/%/g, "%25").replace(/,/g, "%2C")).join(",") : null);

// ── Keyboard ──────────────────────────────────────────────────────────────

/** j/k or ↑/↓ move a cursor, Enter opens, "/" focuses search, Esc closes. Ignored while typing or in a dialog. */
export function useListKeys(o: { ids: string[]; onOpen: (id: string) => void; onEscape: () => void; searchRef: RefObject<HTMLInputElement | null> }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const st = useRef(o);
  st.current = o;
  const cur = useRef(cursor);
  cur.current = cursor;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const root = document.querySelector(".sd-app");
      if (!root || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector("dialog[open], .sd-pop")) return;
      const tgt = e.target as Element | null;
      if (tgt && tgt !== document.body && !root.contains(tgt)) return; // a host's own composer keeps its keys
      const typing = tgt instanceof HTMLElement && (tgt.matches("input, textarea, select") || tgt.isContentEditable);
      if (typing) {
        if (e.key === "Escape" && tgt === st.current.searchRef.current) (tgt as HTMLElement).blur();
        return;
      }
      const s = st.current;
      const move = (d: number) => {
        if (!s.ids.length) return;
        const at = cur.current ? s.ids.indexOf(cur.current) : -1;
        const i = Math.max(0, Math.min(s.ids.length - 1, at === -1 ? (d > 0 ? 0 : s.ids.length - 1) : at + d));
        const id = s.ids[i] ?? null;
        setCursor(id);
        if (id) requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: "nearest" }));
      };
      if (e.key === "j" || e.key === "ArrowDown") move(1);
      else if (e.key === "k" || e.key === "ArrowUp") move(-1);
      else if (e.key === "Enter" && cur.current && !(tgt instanceof HTMLButtonElement)) s.onOpen(cur.current);
      else if (e.key === "/") s.searchRef.current?.focus();
      else if (e.key === "Escape") s.onEscape();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return cursor;
}

function useCollapsed(reset: string) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => setCollapsed([]), [reset]);
  const toggle = useCallback((k: string) => setCollapsed((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k])), []);
  return [collapsed, toggle] as const;
}

/** A board column as people read it: "STATUS - CANCELLED" → "Cancelled". */
const columnName = (c: string): string => {
  const { scope, value } = splitLabel(c);
  return scope ? sentence(value) : c;
};
const SMALL = new Set(["on", "in", "to", "of", "for", "and", "the", "by", "at", "or"]);
/** "READY FOR QC" → "Ready for QC": short all-caps words that are not English glue stay acronyms. */
const sentence = (s: string): string => {
  if (s !== s.toUpperCase()) return s;
  return s
    .split(/\s+/)
    .map((w, i) => {
      const low = w.toLowerCase();
      if (w.length <= 3 && !SMALL.has(low) && /\p{L}/u.test(w)) return w;
      return i === 0 ? low.charAt(0).toUpperCase() + low.slice(1) : low;
    })
    .join(" ");
};

export interface ViewProps {
  view: View;
  params: Params;
  setParams: SetParams;
  query: string;
  openId: string | null;
  onOpen: (id: string) => void;
  onEscape: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Toolbar end slot: count, refresh, layout. */
  children?: ReactNode;
}

function Toolbar({ children }: { children: ReactNode }) {
  return <div className="sd-toolbar">{children}</div>;
}

function Empty(props: { title: string; text: string; onClear?: () => void }) {
  const t = useT();
  return (
    <div className="sd-state">
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {props.onClear ? (
        <button type="button" className="sd-btn" onClick={props.onClear}>
          {t("filter.clear")}
        </button>
      ) : null}
    </div>
  );
}

/** The Sort chip of a view: the field and direction live in the URL (`sort`, `dir`), defaults left out. */
function SortChip<K extends string, T>(props: { defs: Record<K, SortDef<T>>; fallback: K; sort: K; dir: SortDir; setParams: SetParams }) {
  const t = useT();
  const { defs, fallback, sort, dir } = props;
  const kind = defs[sort].kind;
  const dirs: SortDir[] = defs[sort].dir === "asc" ? ["asc", "desc"] : ["desc", "asc"];
  return (
    <SortMenu
      title={t("sort.by")}
      dirTitle={t("sort.direction")}
      options={(Object.keys(defs) as K[]).map((k) => ({ value: k, label: t(`display.sort.${k}` as MessageKey) }))}
      value={sort}
      dir={dir}
      dirOptions={dirs.map((d) => ({ value: d, label: t(`sort.dir.${kind}.${d}` as MessageKey) }))}
      active={sort !== fallback || dir !== defs[sort].dir}
      onChange={(k, d) => props.setParams(sortPatch(defs, fallback, k, d ?? defs[k].dir), true)}
    />
  );
}

// ── Issues ────────────────────────────────────────────────────────────────

type Layout = "board" | "list" | "timeline";
type State = "open" | "closed" | "all";
const ZOOMS: Zoom[] = ["week", "month", "quarter"];
const LAYOUTS: Array<[Layout, typeof List]> = [
  ["list", List],
  ["board", Columns3],
  ["timeline", GanttChart],
];

export function IssuesView(
  props: ViewProps & {
    items: Issue[];
    columns: string[];
    write: boolean;
    busy: Set<string>;
    todayTick: number;
    showRepo: boolean;
    onMove: (it: Ticket, column: string) => void;
    proof?: (it: Issue) => TopicSummary | null;
    hostName: string;
  },
) {
  const t = useT();
  const { params, setParams } = props;
  const layout: Layout = (["board", "list", "timeline"] as const).find((l) => l === params.get("layout")) ?? "board";
  const state: State = (["open", "closed", "all"] as const).find((s) => s === params.get("state")) ?? (layout === "list" ? "open" : "all");
  const { sort, dir } = readSort<IssueSort, Issue>(ISSUE_SORT, "updated", params.get("sort"), params.get("dir"));
  const rawGroup = params.get("group") ?? "status";
  const zoom: Zoom = ZOOMS.find((z) => z === params.get("zoom")) ?? "month";
  const f = {
    assignees: readList(params, "a"),
    labels: readList(params, "l"),
    priorities: readList(params, "p"),
    milestones: readList(params, "m"),
    projects: readList(params, "r"),
  };

  const counts = useMemo(() => ({ open: props.items.filter((i) => !i.closed).length, closed: props.items.filter((i) => i.closed).length, all: props.items.length }), [props.items]);
  const scoped = useMemo(() => props.items.filter((i) => state === "all" || (state === "closed") === i.closed), [props.items, state]);
  const facets = useMemo(() => {
    const people = new Map<string, string>();
    for (const it of scoped) for (const p of it.people) people.set(p.username, p.name || p.username);
    return {
      assignees: tally(scoped, (it) => (it.people.length ? it.people.map((p) => p.username) : [NONE])).map(([u, n]) => ({
        value: u,
        label: u === NONE ? t("group.unassigned") : (people.get(u) ?? u),
        count: n,
        icon: u === NONE ? <User className="sd-icon sd-muted" /> : <Avatar name={people.get(u) ?? u} />,
      })),
      labels: tally(scoped, (it) => it.tags).map(([l, n]) => ({ value: l, label: labelText(l), count: n })),
      priorities: tally(scoped, (it) => [String(it.priority)])
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([p, n]) => ({ value: p, label: t(PRIORITY_KEYS[Number(p) as 0]), count: n, icon: <PriorityIcon level={Number(p) as 0} /> })),
      milestones: tally(scoped, (it) => [it.milestone?.title ?? NONE]).map(([m, n]) => ({ value: m, label: m === NONE ? t("group.noMilestone") : m, count: n })),
      projects: tally(scoped, (it) => (it.repo ? [it.repo] : [])).map(([r, n]) => ({ value: r, label: r, count: n })),
      scopes: labelScopes(scoped),
    };
  }, [scoped, t]);

  const shown = useMemo(
    () =>
      sortBy(
        scoped.filter(
          (it) =>
            (!f.assignees.length || (it.people.length ? it.people.some((p) => f.assignees.includes(p.username)) : f.assignees.includes(NONE))) &&
            (!f.labels.length || f.labels.every((l) => it.labels.includes(l))) &&
            (!f.priorities.length || f.priorities.includes(String(it.priority))) &&
            (!f.milestones.length || f.milestones.includes(it.milestone?.title ?? NONE)) &&
            (!f.projects.length || f.projects.includes(it.repo)) &&
            matchQuery(props.query, it.title, it.key, it.repo, it.status.name, it.labels.join(" "), it.people.map((p) => `${p.username} ${p.name}`).join(" ")),
        ),
        ISSUE_SORT[sort],
        dir,
        issueTie,
      ),
    [scoped, f.assignees.join(), f.labels.join(), f.priorities.join(), f.milestones.join(), f.projects.join(), props.query, sort, dir], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const validGroup = (ISSUE_GROUPS as readonly string[]).includes(rawGroup) || (rawGroup.startsWith("label:") && facets.scopes.includes(rawGroup.slice(6)));
  const group = (validGroup ? rawGroup : "status") as IssueGroupBy;
  const by: IssueGroupBy = layout === "board" && group === "none" ? "status" : group;
  const groups = useMemo(() => {
    const g = groupIssues(shown, by, props.columns);
    // A status board keeps every column, empty ones too, so a card has somewhere to go.
    if (layout !== "board" || by !== "status") return g;
    const cols = props.columns.filter((c) => state === "all" || (state === "closed") === (c === "Closed"));
    const known = new Map(g.map((x) => [x.key, x]));
    const out = cols.map((c) => known.get(c) ?? { key: c, name: columnName(c), kind: c === "Closed" ? ("done" as const) : c === "Open" ? ("todo" as const) : statusKind(columnName(c)), items: [] });
    for (const x of g) if (!cols.includes(x.key)) out.push(x);
    return out.map((x) => ({ ...x, kind: x.kind ?? x.items[0]?.status.kind ?? "todo", name: cols.includes(x.key) ? columnName(x.key) : (x.items[0]?.status.name ?? x.name) }));
  }, [shown, by, props.columns, layout, state]);

  const [collapsed, toggle] = useCollapsed(`${props.view.id}:${by}`);
  const ids = useMemo(() => (layout === "list" ? groups.filter((g) => !collapsed.includes(g.key)) : groups).flatMap((g) => g.items.map((i) => i.id)), [groups, collapsed, layout]);
  const cursor = useListKeys({ ids, onOpen: props.onOpen, onEscape: props.onEscape, searchRef: props.searchRef });
  const nFilters = f.assignees.length + f.labels.length + f.priorities.length + f.milestones.length + f.projects.length;
  const clear = () => setParams({ a: null, l: null, p: null, m: null, r: null });
  const groupLabel = (g: string) => (g.startsWith("label:") ? pretty(g.slice(6)) : t(`display.group.${g as "status"}`));
  const fm = { findPlaceholder: t("filter.find"), emptyText: t("filter.none"), clearLabel: t("filter.clearOne") };

  return (
    <>
      <Toolbar>
        <Tabs
          label={t("filter.state")}
          value={state}
          onChange={(s) => setParams({ state: s === (layout === "list" ? "open" : "all") ? null : s }, true)}
          options={[
            { value: "open", label: t("filter.open"), count: counts.open },
            { value: "closed", label: t("filter.closedTab"), count: counts.closed },
            { value: "all", label: t("filter.all"), count: counts.all },
          ]}
        />
        <span className="sd-toolbar-sep" />
        <FilterMenu {...fm} icon={<User className="sd-icon" />} label={t("filter.assignee")} options={facets.assignees} selected={f.assignees} onChange={(v) => setParams({ a: writeList(v) }, true)} />
        <FilterMenu {...fm} icon={<Tag className="sd-icon" />} label={t("filter.label")} options={facets.labels} selected={f.labels} onChange={(v) => setParams({ l: writeList(v) }, true)} />
        {facets.priorities.length > 1 || f.priorities.length ? (
          <FilterMenu {...fm} icon={<Zap className="sd-icon" />} label={t("filter.priority")} options={facets.priorities} selected={f.priorities} onChange={(v) => setParams({ p: writeList(v) }, true)} />
        ) : null}
        {facets.milestones.some((m) => m.value !== NONE) || f.milestones.length ? (
          <FilterMenu {...fm} icon={<Flag className="sd-icon" />} label={t("filter.milestone")} options={facets.milestones} selected={f.milestones} onChange={(v) => setParams({ m: writeList(v) }, true)} />
        ) : null}
        {facets.projects.length > 1 || f.projects.length ? (
          <FilterMenu {...fm} icon={<Folder className="sd-icon" />} label={t("filter.project")} options={facets.projects} selected={f.projects} onChange={(v) => setParams({ r: writeList(v) }, true)} />
        ) : null}
        {nFilters ? (
          <button type="button" className="sd-linkbtn" onClick={clear}>
            {t("filter.clear")}
          </button>
        ) : null}
        <span className="sd-toolbar-gap" />
        {shown.length !== scoped.length ? <span className="sd-muted sd-num">{t("filter.nOfM", { n: shown.length, m: scoped.length })}</span> : null}
        <SortChip defs={ISSUE_SORT} fallback="updated" sort={sort} dir={dir} setParams={setParams} />
        <div className="sd-seg sd-layout-seg" role="group" aria-label={t("layout.label")}>
          {LAYOUTS.map(([l, Icon]) => (
            <button key={l} type="button" aria-label={t(`layout.${l}`)} aria-pressed={layout === l} title={t(`layout.${l}`)} onClick={() => setParams({ layout: l === "board" ? null : l, state: state === (l === "list" ? "open" : "all") ? null : state }, true)}>
              <Icon className="sd-icon" />
              <span className="sd-hide-narrow">{t(`layout.${l}`)}</span>
            </button>
          ))}
        </div>
        {layout === "timeline" ? (
          <Tabs label={t("layout.timeline")} value={zoom} onChange={(z) => setParams({ zoom: z === "month" ? null : z }, true)} options={ZOOMS.map((z) => ({ value: z, label: t(`tl.zoom.${z}`) }))} />
        ) : null}
        <Popover
          align="end"
          button={({ open, toggle: tg }) => (
            <button type="button" className="sd-chip" aria-expanded={open} onClick={tg}>
              <SlidersHorizontal className="sd-icon" />
              <span className="sd-chip-text">{t("display.label")}</span>
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuTitle>{t("display.groupBy")}</MenuTitle>
              {[...ISSUE_GROUPS.slice(0, 5), ...facets.scopes.slice(0, 6).map((s) => `label:${s}`), "none"].map((g) => (
                <MenuItem key={g} checked={group === g} onClick={() => (setParams({ group: g === "status" ? null : g }, true), close())}>
                  {groupLabel(g)}
                </MenuItem>
              ))}
            </>
          )}
        </Popover>
        {props.children}
      </Toolbar>
      <div className="sd-content">
        {!shown.length && !(layout === "board" && !nFilters && !props.query) ? (
          <Empty
            title={nFilters || props.query ? t("filter.empty") : state === "open" ? t("list.empty.open") : t("list.empty.issues")}
            text={nFilters || props.query ? t("filter.emptyHint") : t("list.emptyHint")}
            onClear={nFilters ? clear : undefined}
          />
        ) : layout === "board" ? (
          <>
            {!props.write && by === "status" ? (
              <div className="sd-inset">
                <div className="sd-banner sd-banner-info">
                  <Lock className="sd-icon" />
                  <p>{t("board.readOnly", { host: props.hostName })}</p>
                  <a className="sd-linkbtn" href="#/settings/hosts">
                    {t("home.cta")}
                  </a>
                </div>
              </div>
            ) : null}
            <IssueBoard groups={groups} by={by} write={props.write} openId={props.openId} busy={props.busy} showRepo={props.showRepo} onOpen={props.onOpen} onMove={props.onMove} proof={props.proof} />
          </>
        ) : layout === "timeline" ? (
          <IssueTimeline groups={groups} by={by} zoom={zoom} todayTick={props.todayTick} openId={props.openId} onOpen={props.onOpen} />
        ) : (
          <IssueList groups={groups} by={by} collapsed={collapsed} onToggle={toggle} openId={props.openId} cursor={cursor} onOpen={props.onOpen} showRepo={props.showRepo} proof={props.proof} />
        )}
      </div>
    </>
  );
}

// ── Merge requests ────────────────────────────────────────────────────────

export function MrsView(props: ViewProps & { items: MrView[]; proof?: (m: MrView) => TopicSummary | null }) {
  const t = useT();
  const { params, setParams, items } = props;
  const group: MrGroupBy = MR_GROUPS.find((g) => g === params.get("group")) ?? "status";
  const drafts = params.get("drafts") !== "0";
  const { sort, dir } = readSort<MrSort, MrView>(MR_SORT, "updated", params.get("sort"), params.get("dir"));
  const f = { authors: readList(params, "a"), reviewers: readList(params, "rv"), labels: readList(params, "l"), targets: readList(params, "tg") };
  const facets = useMemo(() => {
    const people = new Map<string, string>();
    for (const m of items) for (const p of [m.authorP, ...m.reviewerPs]) if (p) people.set(p.username, p.name || p.username);
    const who = ([u, n]: [string, number]) => ({ value: u, label: people.get(u) ?? u, count: n, icon: <Avatar name={people.get(u) ?? u} /> });
    return {
      authors: tally(items, (m) => [m.author]).map(who),
      reviewers: tally(items, (m) => m.reviewers).map(who),
      labels: tally(items, (m) => m.tags).map(([l, n]) => ({ value: l, label: labelText(l), count: n })),
      targets: tally(items, (m) => [m.target]).map(([b, n]) => ({ value: b, label: b, count: n })),
      drafts: items.filter((m) => m.draft).length,
      repos: new Set(items.map((m) => m.repo)).size,
    };
  }, [items]);
  const shown = useMemo(
    () =>
      sortBy(
        items.filter(
          (m) =>
            (drafts || !m.draft) &&
            (!f.authors.length || f.authors.includes(m.author)) &&
            (!f.reviewers.length || m.reviewers.some((r) => f.reviewers.includes(r))) &&
            (!f.labels.length || f.labels.every((l) => m.labels.includes(l))) &&
            (!f.targets.length || f.targets.includes(m.target)) &&
            matchQuery(props.query, m.title, m.key, m.source, m.target, m.author, m.authorP?.name, m.labels.join(" ")),
        ),
        MR_SORT[sort],
        dir,
        mrTie,
      ),
    [items, drafts, f.authors.join(), f.reviewers.join(), f.labels.join(), f.targets.join(), props.query, sort, dir], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const groups = useMemo(() => groupMrs(shown, group, t), [shown, group, t]);
  const [collapsed, toggle] = useCollapsed(`${props.view.id}:${group}`);
  const ids = useMemo(() => groups.filter((g) => !collapsed.includes(g.key)).flatMap((g) => g.items.map((m) => m.id)), [groups, collapsed]);
  const cursor = useListKeys({ ids, onOpen: props.onOpen, onEscape: props.onEscape, searchRef: props.searchRef });
  const nFilters = f.authors.length + f.reviewers.length + f.labels.length + f.targets.length + (drafts ? 0 : 1);
  const clear = () => setParams({ a: null, rv: null, l: null, tg: null, drafts: null });
  const fm = { findPlaceholder: t("filter.find"), emptyText: t("filter.none"), clearLabel: t("filter.clearOne") };
  return (
    <>
      <Toolbar>
        <FilterMenu {...fm} icon={<User className="sd-icon" />} label={t("filter.author")} options={facets.authors} selected={f.authors} onChange={(v) => setParams({ a: writeList(v) }, true)} />
        {facets.reviewers.length || f.reviewers.length ? (
          <FilterMenu {...fm} icon={<Eye className="sd-icon" />} label={t("filter.reviewer")} options={facets.reviewers} selected={f.reviewers} onChange={(v) => setParams({ rv: writeList(v) }, true)} />
        ) : null}
        {facets.labels.length || f.labels.length ? (
          <FilterMenu {...fm} icon={<Tag className="sd-icon" />} label={t("filter.label")} options={facets.labels} selected={f.labels} onChange={(v) => setParams({ l: writeList(v) }, true)} />
        ) : null}
        {facets.targets.length > 1 || f.targets.length ? (
          <FilterMenu {...fm} icon={<GitBranch className="sd-icon" />} label={t("filter.target")} options={facets.targets} selected={f.targets} onChange={(v) => setParams({ tg: writeList(v) }, true)} />
        ) : null}
        {facets.drafts > 0 ? (
          <button type="button" className={drafts ? "sd-chip" : "sd-chip sd-chip-on"} aria-pressed={!drafts} onClick={() => setParams({ drafts: drafts ? "0" : null }, true)}>
            <span className="sd-chip-text">{drafts ? t("filter.hideDrafts", { n: facets.drafts }) : t("filter.draftsHidden")}</span>
          </button>
        ) : null}
        {nFilters ? (
          <button type="button" className="sd-linkbtn" onClick={clear}>
            {t("filter.clear")}
          </button>
        ) : null}
        <span className="sd-toolbar-gap" />
        {shown.length !== items.length ? <span className="sd-muted sd-num">{t("filter.nOfM", { n: shown.length, m: items.length })}</span> : null}
        <SortChip defs={MR_SORT} fallback="updated" sort={sort} dir={dir} setParams={setParams} />
        <Popover
          align="end"
          button={({ open, toggle: tg }) => (
            <button type="button" className="sd-chip" aria-expanded={open} onClick={tg}>
              <SlidersHorizontal className="sd-icon" />
              <span className="sd-chip-text">{t("display.label")}</span>
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuTitle>{t("display.groupBy")}</MenuTitle>
              {MR_GROUPS.map((g) => (
                <MenuItem key={g} checked={group === g} onClick={() => (setParams({ group: g === "status" ? null : g }, true), close())}>
                  {t(`display.mrGroup.${g}`)}
                </MenuItem>
              ))}
            </>
          )}
        </Popover>
        {props.children}
      </Toolbar>
      <div className="sd-content">
        {!shown.length ? (
          <Empty title={nFilters || props.query ? t("filter.empty") : t("list.empty.mrs")} text={nFilters || props.query ? t("filter.emptyHint") : t("list.emptyHint.mrs")} onClear={nFilters ? clear : undefined} />
        ) : (
          <MrList groups={groups} by={group} collapsed={collapsed} onToggle={toggle} openId={props.openId} cursor={cursor} onOpen={props.onOpen} showRepo={facets.repos > 1} proof={props.proof} />
        )}
      </div>
    </>
  );
}

// ── Pipelines ─────────────────────────────────────────────────────────────

export function PipelinesView(props: ViewProps & { items: Pipeline[] }) {
  const t = useT();
  const { params, setParams, items } = props;
  const bucket: PipeBucket = PIPE_BUCKETS.find((b) => b === params.get("b")) ?? "all";
  const { sort, dir } = readSort<PipeSort, Pipeline>(PIPE_SORT, "created", params.get("sort"), params.get("dir"));
  const f = { refs: readList(params, "ref"), sources: readList(params, "src") };
  const counts = useMemo(() => {
    const c: Record<PipeBucket, number> = { all: items.length, running: 0, failed: 0, success: 0, other: 0 };
    for (const x of items) c[pipeBucket(x.status)]++;
    return c;
  }, [items]);
  const facets = useMemo(
    () => ({
      refs: tally(items, (x) => [x.ref]).map(([v, n]) => ({ value: v, label: v, count: n })),
      sources: tally(items, (x) => (x.source ? [x.source] : [])).map(([v, n]) => ({ value: v, label: sourceText(t, v), count: n })),
    }),
    [items, t],
  );
  const shown = useMemo(
    () =>
      sortBy(
        items.filter(
          (x) =>
            (bucket === "all" || pipeBucket(x.status) === bucket) &&
            (!f.refs.length || f.refs.includes(x.ref)) &&
            (!f.sources.length || f.sources.includes(x.source)) &&
            matchQuery(props.query, x.key, x.ref, x.sha, x.status, x.source, pipeTitle(x), x.user),
        ),
        PIPE_SORT[sort],
        dir,
        pipeTie,
      ),
    [items, bucket, f.refs.join(), f.sources.join(), props.query, sort, dir], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ids = useMemo(() => shown.map((x) => x.id), [shown]);
  const cursor = useListKeys({ ids, onOpen: props.onOpen, onEscape: props.onEscape, searchRef: props.searchRef });
  const nFilters = f.refs.length + f.sources.length + (bucket === "all" ? 0 : 1);
  const clear = () => setParams({ ref: null, src: null, b: null });
  const fm = { findPlaceholder: t("filter.find"), emptyText: t("filter.none"), clearLabel: t("filter.clearOne") };
  return (
    <>
      <Toolbar>
        <Tabs label={t("drawer.status")} value={bucket} onChange={(b) => setParams({ b: b === "all" ? null : b }, true)} options={PIPE_BUCKETS.map((b) => ({ value: b, label: t(`pipe.bucket.${b}`), count: counts[b] }))} />
        <span className="sd-toolbar-sep" />
        <FilterMenu {...fm} icon={<GitBranch className="sd-icon" />} label={t("filter.ref")} options={facets.refs} selected={f.refs} onChange={(v) => setParams({ ref: writeList(v) }, true)} />
        {facets.sources.length > 1 || f.sources.length ? (
          <FilterMenu {...fm} icon={<Zap className="sd-icon" />} label={t("filter.trigger")} options={facets.sources} selected={f.sources} onChange={(v) => setParams({ src: writeList(v) }, true)} />
        ) : null}
        {nFilters ? (
          <button type="button" className="sd-linkbtn" onClick={clear}>
            {t("filter.clear")}
          </button>
        ) : null}
        <span className="sd-toolbar-gap" />
        {shown.length !== items.length ? <span className="sd-muted sd-num">{t("filter.nOfM", { n: shown.length, m: items.length })}</span> : null}
        <SortChip defs={PIPE_SORT} fallback="created" sort={sort} dir={dir} setParams={setParams} />
        {props.children}
      </Toolbar>
      <div className="sd-content">
        {!shown.length ? (
          <Empty title={nFilters || props.query ? t("filter.empty") : t("list.empty.pipelines")} text={nFilters || props.query ? t("filter.emptyHint") : t("list.emptyHint.pipelines")} onClear={nFilters ? clear : undefined} />
        ) : (
          <PipelineList items={shown} openId={props.openId} cursor={cursor} onOpen={props.onOpen} />
        )}
      </div>
    </>
  );
}
