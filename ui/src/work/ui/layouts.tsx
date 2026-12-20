import {
  ArrowRight,
  Calendar,
  CheckSquare,
  ChevronRight,
  Flag,
  Folder,
  GitBranch,
  Lock,
  MessageSquare,
  RefreshCw,
  User,
} from "lucide-react";
import { ProofChip } from "../../insight/ProofChip";
import type { TopicSummary } from "../../insight/overview";
import {
  type KeyboardEvent,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type MessageKey, type Translate, useT, uiLocale } from "../../i18n";
import {
  Avatars,
  Label,
  LabelDot,
  MrGlyph,
  PipeGlyph,
  PriorityIcon,
  StatusIcon,
} from "../../kit/visual";
import { ago } from "../board";
import {
  DAY_PX,
  type Zoom,
  bounds,
  spanOf,
  startOfDay,
  ticks,
  xOf,
} from "../gantt";
import {
  type Issue,
  type IssueGroup,
  type IssueGroupBy,
  type MrGroupBy,
  type MrView,
  PRIORITY_KEYS,
  fmtDuration,
  labelText,
  pipeTitle,
  pretty,
  splitLabel,
} from "../model";
import type { Pipeline, Tone } from "../review";
import { fullDate, statusText } from "./drawer";

const MAX_LABELS = 2;
const names = (it: Issue) => it.people.map((p) => p.name || p.username);

export const groupName = (t: Translate, g: IssueGroup): string =>
  g.level != null
    ? t(PRIORITY_KEYS[g.level])
    : g.nameKey
      ? t(g.nameKey, { scope: g.name.toLowerCase() })
      : g.name;

function Due({ date, closed }: { date: string | null; closed: boolean }) {
  const t = useT();
  if (!date || closed) return null;
  const d = new Date(date.length === 10 ? `${date}T00:00:00` : date);
  const late = d.getTime() < startOfDay(new Date()).getTime();
  return (
    <span
      className={late ? "sd-due sd-due-late" : "sd-due"}
      title={
        late
          ? `${t("drawer.overdue")} · ${d.toLocaleDateString(uiLocale())}`
          : d.toLocaleDateString(uiLocale())
      }
    >
      <Calendar className="sd-icon" />
      {d.toLocaleDateString(uiLocale(), { day: "numeric", month: "short" })}
    </span>
  );
}

export function GroupGlyph({ g, by }: { g: IssueGroup; by: IssueGroupBy }) {
  if (by === "status") return <StatusIcon kind={g.kind ?? "todo"} />;
  if (by === "priority") return <PriorityIcon level={g.level ?? 4} />;
  if (by === "assignee")
    return g.person ? (
      <Avatars names={[g.person.name || g.person.username]} />
    ) : (
      <User className="sd-icon sd-muted" />
    );
  if (by === "milestone") return <Flag className="sd-icon sd-muted" />;
  if (by.startsWith("label:") && g.label) return <LabelDot name={g.label} />;
  return <Folder className="sd-icon sd-muted" />;
}

function GroupHead(props: {
  open: boolean;
  onToggle: () => void;
  glyph: React.ReactNode;
  name: string;
  count: number;
}) {
  return (
    <button
      type="button"
      className="sd-group"
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <ChevronRight
        className="sd-icon sd-icon-xs sd-caret"
        data-open={props.open}
      />
      {props.glyph}
      <span className="sd-group-name">{props.name}</span>
      <span className="sd-nav-count">{props.count}</span>
    </button>
  );
}

// ── List ──────────────────────────────────────────────────────────────────

/** Optional columns a list needs: one nobody fills is left out, so the rest line up. */
const listCols = (items: Issue[]) => ({
  tasks: items.some((i) => i.tasks),
  due: items.some((i) => i.due && !i.closed),
  comments:
    items.filter((i) => i.comments > 0).length >=
    Math.max(1, items.length * 0.15),
  milestone: items.some((i) => i.milestone),
  people: items.some((i) => i.people.length),
});
type Cols = ReturnType<typeof listCols>;

const IssueRow = memo(function IssueRow(props: {
  it: Issue;
  active: boolean;
  cursor: boolean;
  onOpen: (id: string) => void;
  showRepo: boolean;
  cols: Cols;
  proof: TopicSummary | null;
}) {
  const t = useT();
  const { it, cols } = props;
  return (
    <button
      type="button"
      data-row={it.id}
      data-cursor={props.cursor || undefined}
      className="sd-row sd-irow"
      aria-current={props.active || undefined}
      data-closed={it.closed || undefined}
      onClick={() => props.onOpen(it.id)}
    >
      <PriorityIcon level={it.priority} title={t(PRIORITY_KEYS[it.priority])} />
      <span className="sd-key">
        {props.showRepo ? it.key : it.number != null ? `#${it.number}` : it.key}
      </span>
      <StatusIcon kind={it.status.kind} title={it.status.name} />
      <span className="sd-row-title">
        {it.confidential ? (
          <Lock
            className="sd-icon sd-icon-xs sd-muted"
            aria-label={t("issue.confidential")}
          />
        ) : null}
        <span className="sd-ellipsis">{it.title}</span>
        <span className="sd-labels sd-hide-narrow">
          {it.tags.slice(0, MAX_LABELS).map((l) => (
            <Label key={l} name={l} text={labelText(l)} />
          ))}
          {it.tags.length > MAX_LABELS ? (
            <span className="sd-more">+{it.tags.length - MAX_LABELS}</span>
          ) : null}
        </span>
      </span>
      <span className="sd-row-side">
        {props.proof ? <ProofChip s={props.proof} /> : null}
        {cols.milestone ? (
          <span
            className="sd-cell sd-cell-ms sd-hide-narrow"
            title={it.milestone?.title}
          >
            {it.milestone ? (
              <>
                <Flag className="sd-icon sd-icon-xs" />
                <span className="sd-ellipsis">{it.milestone.title}</span>
              </>
            ) : null}
          </span>
        ) : null}
        {cols.tasks ? (
          <span
            className="sd-cell sd-num sd-hide-narrow"
            title={
              it.tasks
                ? t("issue.tasks", {
                    done: it.tasks.done,
                    count: it.tasks.count,
                  })
                : undefined
            }
          >
            {it.tasks ? (
              <>
                <CheckSquare className="sd-icon sd-icon-xs" />
                {it.tasks.done}/{it.tasks.count}
              </>
            ) : null}
          </span>
        ) : null}
        {cols.comments ? (
          <span className="sd-cell sd-num sd-cell-sm">
            {it.comments > 0 ? (
              <>
                <MessageSquare className="sd-icon sd-icon-xs" />
                {it.comments}
              </>
            ) : null}
          </span>
        ) : null}
        {cols.due ? (
          <span className="sd-cell sd-cell-due">
            <Due date={it.due} closed={it.closed} />
          </span>
        ) : null}
        {cols.people ? (
          <span className="sd-cell sd-slot-people">
            <Avatars names={names(it)} max={2} />
          </span>
        ) : null}
        <span
          className="sd-cell sd-slot-people sd-hide-narrow"
          title={t("meta.by", { name: it.authorP?.name || it.author })}
        >
          <Avatars names={[it.authorP?.name || it.author]} max={1} />
        </span>
        <time
          className="sd-cell sd-num sd-muted sd-cell-time"
          title={t("meta.updatedAt", { when: fullDate(it.updatedAt) })}
        >
          {ago(it.updatedAt)}
        </time>
      </span>
    </button>
  );
});

export function IssueList(props: {
  groups: IssueGroup[];
  by: IssueGroupBy;
  collapsed: string[];
  onToggle: (key: string) => void;
  openId: string | null;
  cursor: string | null;
  onOpen: (id: string) => void;
  showRepo: boolean;
  proof?: (it: Issue) => TopicSummary | null;
}) {
  const t = useT();
  const cols = useMemo(
    () => listCols(props.groups.flatMap((g) => g.items)),
    [props.groups],
  );
  return (
    <div className="sd-list" role="list" aria-label={t("view.kind.issues")}>
      {props.groups.map((g) => {
        const shut = props.collapsed.includes(g.key);
        return (
          <section key={g.key} aria-label={groupName(t, g)}>
            {props.by !== "none" ? (
              <GroupHead
                open={!shut}
                onToggle={() => props.onToggle(g.key)}
                glyph={<GroupGlyph g={g} by={props.by} />}
                name={groupName(t, g)}
                count={g.items.length}
              />
            ) : null}
            {shut
              ? null
              : g.items.map((it) => (
                  <IssueRow
                    key={`${g.key}:${it.id}`}
                    it={it}
                    active={props.openId === it.id}
                    cursor={props.cursor === it.id}
                    onOpen={props.onOpen}
                    showRepo={props.showRepo && props.by !== "project"}
                    cols={cols}
                    proof={props.proof?.(it) ?? null}
                  />
                ))}
          </section>
        );
      })}
    </div>
  );
}

// ── Board ─────────────────────────────────────────────────────────────────

const CARD_PAGE = 50;
/** A card shows two labels at most (wireframes): the board is about flow, the drawer has the rest. */
const CARD_LABELS = 2;
/** On a card the colour names the scope, so the text is the value: "Platform: WEB" → "WEB". */
const cardLabel = (l: string) => {
  const { scope, value } = splitLabel(l);
  return scope ? pretty(value) : l;
};

/** "group/very-long-project#97" → a short repo name that truncates, then "#97" that never does. */
function CardKey({ it, showRepo }: { it: Issue; showRepo: boolean }) {
  const n = it.number != null ? `#${it.number}` : null;
  if (!n)
    return (
      <span className="sd-key" title={it.key}>
        {it.key}
      </span>
    );
  const repo = showRepo
    ? it.key.slice(0, it.key.lastIndexOf("#")).split("/").pop()
    : "";
  return (
    <span className="sd-key" title={it.key}>
      {repo ? <span className="sd-key-repo">{repo}</span> : null}
      <span className="sd-key-n">{n}</span>
    </span>
  );
}

/**
 * Groups as columns. Grouped by status with write on, a card drags to another column, or moves
 * with Alt+← / Alt+→ when focused. Read-only, or any other grouping: no drag, no move (AC-W02).
 */
export function IssueBoard(props: {
  groups: IssueGroup[];
  by: IssueGroupBy;
  write: boolean;
  openId: string | null;
  busy: Set<string>;
  showRepo: boolean;
  onOpen: (id: string) => void;
  onMove: (it: Issue, column: string) => void;
  proof?: (it: Issue) => TopicSummary | null;
}) {
  const t = useT();
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const movable = props.write && props.by === "status";
  const cols = props.groups.map((g) => g.key);
  const [limit, setLimit] = useState<Record<string, number>>({});
  const proof = (it: Issue) => {
    const s = props.proof?.(it);
    return s ? <ProofChip s={s} /> : null;
  };

  const onKey = (e: KeyboardEvent, it: Issue) => {
    if (
      !movable ||
      !e.altKey ||
      (e.key !== "ArrowLeft" && e.key !== "ArrowRight")
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    const to =
      cols[cols.indexOf(it.status.key) + (e.key === "ArrowLeft" ? -1 : 1)];
    if (to) props.onMove(it, to);
  };

  return (
    <div className="sd-board">
      {props.groups.map((g) => {
        const shown = g.items.slice(0, limit[g.key] ?? CARD_PAGE);
        return (
          <section
            key={g.key}
            // An empty column folds to a strip (Linear-style) and opens again while a card is dragged.
            className={
              g.items.length === 0 && drag === null
                ? "sd-col sd-col-slim"
                : "sd-col"
            }
            aria-label={groupName(t, g)}
            data-drop={over === g.key && drag !== null}
            onDragOver={(e) => {
              if (!movable || drag === null) return;
              e.preventDefault();
              setOver(g.key);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node))
                setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const it = props.groups
                .flatMap((x) => x.items)
                .find((y) => y.id === drag);
              setDrag(null);
              setOver(null);
              if (it && it.status.key !== g.key) props.onMove(it, g.key);
            }}
          >
            <header className="sd-col-head">
              <GroupGlyph g={g} by={props.by} />
              <span className="sd-group-name">{groupName(t, g)}</span>
              <span className="sd-nav-count">{g.items.length}</span>
            </header>
            <div className="sd-col-list">
              {g.items.length === 0 && !(drag !== null && over === g.key) ? (
                <div className="sd-col-empty">{t("board.empty")}</div>
              ) : null}
              {drag !== null && over === g.key ? (
                <div className="sd-col-empty sd-col-drop">
                  {t("board.dropTo", { column: groupName(t, g) })}
                </div>
              ) : null}
              {shown.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  data-row={it.id}
                  className="sd-tcard"
                  aria-current={props.openId === it.id || undefined}
                  data-dragging={drag === it.id}
                  data-busy={props.busy.has(it.id)}
                  draggable={movable}
                  title={movable ? t("board.dragHint") : undefined}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", it.key);
                    setDrag(it.id);
                  }}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  onKeyDown={(e) => onKey(e, it)}
                  onClick={() => props.onOpen(it.id)}
                >
                  <span className="sd-tcard-top">
                    {props.by !== "status" ? (
                      <StatusIcon
                        kind={it.status.kind}
                        title={it.status.name}
                      />
                    ) : null}
                    {it.priority < 4 ? (
                      <PriorityIcon
                        level={it.priority}
                        title={t(PRIORITY_KEYS[it.priority])}
                      />
                    ) : null}
                    <CardKey it={it} showRepo={props.showRepo} />
                    {proof(it)}
                    {props.busy.has(it.id) ? (
                      <RefreshCw
                        className="sd-icon sd-icon-xs sd-spin"
                        aria-label={t("board.saving")}
                      />
                    ) : null}
                  </span>
                  <span className="sd-tcard-title">{it.title}</span>
                  {it.tags.length ||
                  (it.due && !it.closed) ||
                  it.people.length ? (
                    <span className="sd-tcard-foot">
                      <span className="sd-labels">
                        {it.tags.slice(0, CARD_LABELS).map((l) => (
                          <Label key={l} name={l} text={cardLabel(l)} />
                        ))}
                        {it.tags.length > CARD_LABELS ? (
                          <span
                            className="sd-more"
                            title={it.tags
                              .slice(CARD_LABELS)
                              .map(labelText)
                              .join(", ")}
                          >
                            +{it.tags.length - CARD_LABELS}
                          </span>
                        ) : null}
                      </span>
                      <Due date={it.due} closed={it.closed} />
                      <Avatars names={names(it)} max={2} />
                    </span>
                  ) : null}
                </button>
              ))}
              {g.items.length > shown.length ? (
                <button
                  type="button"
                  className="sd-btn sd-btn-ghost sd-more-btn"
                  onClick={() =>
                    setLimit((l) => ({
                      ...l,
                      [g.key]: shown.length + CARD_PAGE,
                    }))
                  }
                >
                  {t("board.showMore", {
                    n: Math.min(CARD_PAGE, g.items.length - shown.length),
                  })}
                </button>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ── Timeline ──────────────────────────────────────────────────────────────

/** Gantt by group: a due date anchors a bar; otherwise creation → closure, ≥ 3 days (BR-W08). */
export function IssueTimeline(props: {
  groups: IssueGroup[];
  by: IssueGroupBy;
  zoom: Zoom;
  todayTick: number;
  openId: string | null;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () => props.groups.flatMap((g) => g.items),
    [props.groups],
  );
  const spans = useMemo(
    () =>
      new Map(
        all.map((x) => [
          x.id,
          spanOf({ ...x, dueDate: x.due ?? x.milestone?.due ?? x.dueDate }),
        ]),
      ),
    [all],
  );
  const { min, max: tight } = useMemo(
    () => bounds([...spans.values()]),
    [spans],
  );
  // The chart fills the pane: a short range gets more calendar, not an empty strip.
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const pane = scroller.current?.closest(".sd-content");
    const names = scroller.current?.firstElementChild;
    if (!pane || !(names instanceof HTMLElement)) return;
    const measure = () => setRoom(pane.clientWidth - names.offsetWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    return () => ro.disconnect();
  }, []);
  const max = useMemo(() => {
    const need =
      room -
      ((tight.getTime() - min.getTime()) / 86400000) * DAY_PX[props.zoom];
    return need > 0
      ? new Date(
          tight.getTime() + Math.ceil(need / DAY_PX[props.zoom]) * 86400000,
        )
      : tight;
  }, [tight, min, room, props.zoom]);
  const width = Math.ceil(
    ((max.getTime() - min.getTime()) / 86400000) * DAY_PX[props.zoom],
  );
  const grid = useMemo(
    () => ticks(min, max, props.zoom),
    [min, max, props.zoom],
  );
  const today = xOf(new Date(), min, props.zoom);
  const now = startOfDay(new Date());

  useEffect(() => {
    const el = scroller.current?.closest(".sd-content");
    if (el) el.scrollLeft = Math.max(0, today - el.clientWidth / 3 + 280);
  }, [props.todayTick, props.zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  const fmt = (d: Date, major: boolean) =>
    props.zoom === "quarter"
      ? major
        ? `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`
        : d.toLocaleDateString(uiLocale(), { month: "short" })
      : props.zoom === "month"
        ? d.toLocaleDateString(
            uiLocale(),
            major ? { month: "short", year: "numeric" } : { month: "short" },
          )
        : major
          ? d.toLocaleDateString(uiLocale(), {
              month: "short",
              ...(d.getMonth() === 0 ? { year: "numeric" } : {}),
            })
          : String(d.getDate());

  const grouped = props.by !== "none";
  return (
    <div className="sd-tl" ref={scroller}>
      <div className="sd-tl-names">
        <div className="sd-tl-head">{t("tl.issue")}</div>
        {props.groups.map((g) => (
          <div key={g.key}>
            {grouped ? (
              <div className="sd-tl-grouprow">
                <GroupGlyph g={g} by={props.by} />
                <span className="sd-ellipsis">{groupName(t, g)}</span>
                <span className="sd-nav-count">{g.items.length}</span>
              </div>
            ) : null}
            {g.items.map((x) => (
              <button
                key={x.id}
                type="button"
                data-row={x.id}
                className="sd-tl-name"
                aria-current={props.openId === x.id || undefined}
                onClick={() => props.onOpen(x.id)}
              >
                <CardKey it={x} showRepo />
                <span className="sd-ellipsis">{x.title}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="sd-tl-canvas" style={{ width }}>
        <div className="sd-tl-head sd-tl-scale">
          {grid.map((g) => (
            <span
              key={g.date.getTime()}
              className={
                g.major
                  ? "sd-tl-tick-label sd-tl-tick-major"
                  : "sd-tl-tick-label"
              }
              style={{ left: g.x }}
            >
              {fmt(g.date, g.major)}
            </span>
          ))}
          <span className="sd-tl-now" style={{ left: today }}>
            {t("tl.today")}
          </span>
        </div>
        <div className="sd-tl-body">
          {grid.map((g) => (
            <div
              key={g.date.getTime()}
              className={
                g.major ? "sd-tl-tick sd-tl-tick-strong" : "sd-tl-tick"
              }
              style={{ left: g.x }}
            />
          ))}
          <div className="sd-tl-today" style={{ left: today }} />
          {props.groups.map((g) => (
            <div key={g.key}>
              {grouped ? <div className="sd-tl-row sd-tl-row-group" /> : null}
              {g.items.map((x) => {
                const s = spans.get(x.id);
                if (!s) return null;
                const left = xOf(s.start, min, props.zoom);
                const w = Math.max(xOf(s.end, min, props.zoom) - left, 6);
                const late = !x.closed && s.hasDue && s.end < now;
                const inside = w >= 120;
                // The title goes beside the bar, on the side with more room, and never past the chart.
                const right = width - (left + w) - 10;
                const flip = right < 160 && left > right;
                const room = flip ? left - 12 : right;
                return (
                  <div key={x.id} className="sd-tl-row">
                    <button
                      type="button"
                      className={`sd-tl-bar sd-kind-${x.status.kind}`}
                      data-late={late || undefined}
                      data-nodue={!s.hasDue || undefined}
                      style={{ left, width: w }}
                      title={`${x.key} ${x.title}\n${s.start.toLocaleDateString(uiLocale())} → ${s.end.toLocaleDateString(uiLocale())}${late ? ` · ${t("drawer.overdue")}` : ""}`}
                      aria-label={`${x.key} ${x.title}`}
                      onClick={() => props.onOpen(x.id)}
                    >
                      {inside ? <span>{x.title}</span> : null}
                    </button>
                    {inside || room < 48 ? null : (
                      <span
                        className={flip ? "sd-tl-out sd-tl-out-l" : "sd-tl-out"}
                        style={
                          flip
                            ? { right: width - left + 6, maxWidth: room }
                            : { left: left + w + 6, maxWidth: room }
                        }
                      >
                        {x.title}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Merge requests ────────────────────────────────────────────────────────

export interface MrGroup {
  key: string;
  name: string;
  tone?: Tone | "idle";
  person?: string;
  items: MrView[];
}

const TONE_ORDER: Record<string, number> = { ok: 0, warn: 1, bad: 2, idle: 3 };
export function groupMrs(
  items: MrView[],
  by: MrGroupBy,
  t: Translate,
): MrGroup[] {
  const g = new Map<string, MrGroup>();
  const add = (
    key: string,
    meta: Omit<MrGroup, "key" | "items">,
    m: MrView,
  ) => {
    let x = g.get(key);
    if (!x) g.set(key, (x = { key, ...meta, items: [] }));
    x.items.push(m);
  };
  for (const m of items) {
    if (by === "status") {
      const k = m.draft ? "draft" : m.status;
      add(
        k,
        {
          name: m.draft ? t("mr.draft") : statusText(t, "mr.status", m.status),
          tone: m.draft ? "idle" : m.tone,
        },
        m,
      );
    } else if (by === "author")
      add(
        m.author,
        {
          name: m.authorP?.name || m.author,
          person: m.authorP?.name || m.author,
        },
        m,
      );
    else if (by === "target") add(m.target, { name: m.target }, m);
    else if (by === "project")
      add(m.repo, { name: m.repo || t("group.noProject") }, m);
    else add("all", { name: t("group.all") }, m);
  }
  const out = [...g.values()];
  if (by === "status")
    out.sort(
      (a, b) =>
        Number(a.key === "draft") - Number(b.key === "draft") ||
        (TONE_ORDER[a.tone ?? "idle"] ?? 3) -
          (TONE_ORDER[b.tone ?? "idle"] ?? 3) ||
        a.name.localeCompare(b.name),
    );
  else
    out.sort(
      (a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name),
    );
  return out;
}

const MrRow = memo(function MrRow(props: {
  m: MrView;
  active: boolean;
  cursor: boolean;
  onOpen: (id: string) => void;
  showStatus: boolean;
  showRepo: boolean;
  proof: TopicSummary | null;
}) {
  const t = useT();
  const { m } = props;
  return (
    <button
      type="button"
      data-row={m.id}
      data-cursor={props.cursor || undefined}
      className="sd-row sd-irow sd-mrow"
      aria-current={props.active || undefined}
      data-closed={m.state === "merged" || m.state === "closed" || undefined}
      onClick={() => props.onOpen(m.id)}
    >
      <span aria-hidden="true" />
      <span className="sd-key">
        {props.showRepo || m.number == null
          ? m.key
          : `${m.key.includes("#") ? "#" : "!"}${m.number}`}
      </span>
      <MrGlyph state={m.state} draft={m.draft} tone={m.tone} />
      <span className="sd-row-title">
        {m.draft ? <span className="sd-tag">{t("mr.draft")}</span> : null}
        <span className="sd-ellipsis" title={m.title}>
          {m.draft
            ? m.title.replace(/^\s*(\[draft\]|draft:|wip:)\s*/i, "")
            : m.title}
        </span>
        <span
          className="sd-branch sd-hide-narrow"
          title={`${m.source} → ${m.target}`}
        >
          {m.source}
        </span>
      </span>
      <span className="sd-row-side">
        {props.proof ? <ProofChip s={props.proof} /> : null}
        {props.showStatus ? (
          <span className={`sd-pill sd-tone-${m.tone} sd-hide-narrow`}>
            {statusText(t, "mr.status", m.status)}
          </span>
        ) : null}
        <span className="sd-cell sd-num sd-cell-sm sd-hide-narrow">
          {m.comments > 0 ? (
            <>
              <MessageSquare className="sd-icon sd-icon-xs" />
              {m.comments}
            </>
          ) : null}
        </span>
        <span
          className="sd-cell sd-slot-icon"
          title={
            m.pipeline
              ? statusText(t, "pipe.status", m.pipeline.status)
              : undefined
          }
        >
          {m.pipeline ? (
            <PipeGlyph status={m.pipeline.status} tone={m.pipeline.tone} />
          ) : null}
        </span>
        <span
          className="sd-cell sd-slot-people"
          title={t("meta.by", { name: m.authorP?.name || m.author })}
        >
          <Avatars names={[m.authorP?.name || m.author]} />
        </span>
        <time
          className="sd-cell sd-num sd-muted sd-cell-time"
          title={t("meta.updatedAt", { when: fullDate(m.updatedAt) })}
        >
          {ago(m.updatedAt)}
        </time>
      </span>
    </button>
  );
});

export function MrList(props: {
  groups: MrGroup[];
  by: MrGroupBy;
  collapsed: string[];
  onToggle: (key: string) => void;
  openId: string | null;
  cursor: string | null;
  onOpen: (id: string) => void;
  showRepo: boolean;
  proof?: (m: MrView) => TopicSummary | null;
}) {
  const t = useT();
  return (
    <div className="sd-list" role="list" aria-label={t("view.kind.mrs")}>
      {props.groups.map((g) => {
        const shut = props.collapsed.includes(g.key);
        return (
          <section key={g.key} aria-label={g.name}>
            {props.by !== "none" ? (
              <GroupHead
                open={!shut}
                onToggle={() => props.onToggle(g.key)}
                name={g.name}
                count={g.items.length}
                glyph={
                  props.by === "status" ? (
                    <span className={`sd-dot sd-dot-${g.tone ?? "idle"}`} />
                  ) : props.by === "author" ? (
                    <Avatars names={[g.person ?? g.key]} />
                  ) : props.by === "target" ? (
                    <GitBranch className="sd-icon sd-muted" />
                  ) : (
                    <Folder className="sd-icon sd-muted" />
                  )
                }
              />
            ) : null}
            {shut
              ? null
              : g.items.map((m) => (
                  <MrRow
                    key={m.id}
                    m={m}
                    active={props.openId === m.id}
                    cursor={props.cursor === m.id}
                    onOpen={props.onOpen}
                    showStatus={props.by !== "status"}
                    showRepo={props.showRepo}
                    proof={props.proof?.(m) ?? null}
                  />
                ))}
          </section>
        );
      })}
    </div>
  );
}

// ── Pipelines ─────────────────────────────────────────────────────────────

export const sourceKey = (s: string): MessageKey | null =>
  (
    ({
      push: "pipe.src.push",
      merge_request_event: "pipe.src.mr",
      schedule: "pipe.src.schedule",
      web: "pipe.src.web",
      api: "pipe.src.api",
      trigger: "pipe.src.trigger",
      parent_pipeline: "pipe.src.parent",
    }) as Record<string, MessageKey>
  )[s] ?? null;
export const sourceText = (t: Translate, s: string) => {
  const k = sourceKey(s);
  return k ? t(k) : s.replace(/_/g, " ");
};

export function PipelineList(props: {
  items: Pipeline[];
  openId: string | null;
  cursor: string | null;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  return (
    <div className="sd-list" role="list" aria-label={t("view.kind.pipelines")}>
      {props.items.map((p) => {
        const isMr = p.ref.startsWith("!");
        const name = pipeTitle(p);
        const dur = p.raw?.duration as number | undefined;
        return (
          <button
            key={p.id}
            type="button"
            data-row={p.id}
            data-cursor={props.cursor === p.id || undefined}
            className="sd-row"
            aria-current={props.openId === p.id || undefined}
            onClick={() => props.onOpen(p.id)}
          >
            <PipeGlyph status={p.status} tone={p.tone} />
            <span className="sd-row-main">
              <span className="sd-row-title">
                <span className="sd-ellipsis">
                  {name || (isMr ? t("pipe.forMr", { key: p.ref }) : p.ref)}
                </span>
                <span className="sd-key">{p.key}</span>
              </span>
              <span className="sd-row-meta">
                {name ? (
                  <>
                    <span className="sd-branch">{p.ref}</span>
                    <span className="sd-sep">·</span>
                  </>
                ) : null}
                <span className="sd-mono">{p.sha}</span>
                {p.source ? (
                  <>
                    <span className="sd-sep">·</span>
                    <span>{sourceText(t, p.source)}</span>
                  </>
                ) : null}
                {p.user ? (
                  <>
                    <span className="sd-sep">·</span>
                    <span>{t("meta.by", { name: p.user })}</span>
                  </>
                ) : null}
              </span>
            </span>
            <span className="sd-row-side">
              {dur != null ? (
                <span className="sd-num sd-muted sd-hide-narrow">
                  {fmtDuration(dur)}
                </span>
              ) : null}
              <span className={`sd-pill sd-tone-${p.tone}`}>
                {statusText(t, "pipe.status", p.status)}
              </span>
              <time
                className="sd-num sd-muted sd-hide-narrow"
                title={fullDate(p.updatedAt)}
              >
                {ago(p.updatedAt)}
              </time>
            </span>
          </button>
        );
      })}
    </div>
  );
}
