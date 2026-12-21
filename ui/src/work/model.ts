// Pure display model for Work, ported from codex-work-plugin's core (readIssue, groupIssues, ...).
// No React: the views read these shapes, the tests drive them directly.

import type { Ticket } from "./issues";
import type { Mr, Pipeline } from "./review";

type Raw = Record<string, any>; // tracker JSON

// ── Words ────────────────────────────────────────────────────────────────
const SMALL = new Set(["for", "of", "the", "and", "in", "on", "to", "a"]);
/** "IN REVIEW" → "In Review"; mixed case and short words stay as written. */
export function pretty(s: string): string {
  if (s !== s.toUpperCase() || s.length <= 3) return s;
  return s
    .split(/(\s+)/)
    .map((w, i) => {
      if (!/\p{L}/u.test(w)) return w;
      const low = w.toLowerCase();
      if (i && SMALL.has(low)) return low;
      if (w.length <= 3) return w;
      return low[0]?.toUpperCase() + low.slice(1);
    })
    .join("");
}

/** A scoped label in its two parts: "STATUS - IN REVIEW", "status::in review". */
export function splitLabel(name: string): { scope: string; value: string } {
  const m = /^(.+?)(?:\s*::\s*|\s+-\s+)(.+)$/.exec(name);
  return m ? { scope: (m[1] ?? "").trim(), value: (m[2] ?? "").trim() } : { scope: "", value: name };
}
const isScope = (name: string, re: RegExp) => re.test(splitLabel(name).scope);
const RE_STATUS = /^(status|state|workflow)$/i;
const RE_PRIORITY = /^(priority|prio)$/i;
export const labelText = (l: string) => {
  const { scope, value } = splitLabel(l);
  return scope ? `${pretty(scope)}: ${pretty(value)}` : l;
};

// ── Status and priority ───────────────────────────────────────────────────
export type StatusKind = "backlog" | "todo" | "progress" | "rework" | "review" | "blocked" | "paused" | "done" | "cancelled";
export const KIND_ORDER: StatusKind[] = ["review", "progress", "rework", "blocked", "paused", "todo", "backlog", "done", "cancelled"];

/** What a status name means, so it gets the right glyph and place. */
export function statusKind(name: string): StatusKind {
  const s = name.toLowerCase();
  if (/cancel|won.?t|duplicate|invalid|reject/.test(s)) return "cancelled";
  if (/block|stuck|fail/.test(s)) return "blocked";
  if (/hold|pause|wait/.test(s)) return "paused";
  if (/rework|reopen|changes/.test(s)) return "rework";
  if (/review|qc|qa|test|uat|verif|accept/.test(s)) return "review";
  if (/progress|doing|develop|active|wip|started/.test(s)) return "progress";
  if (/done|closed|complete|resolv|merged|releas|shipped/.test(s)) return "done";
  if (/backlog|intake|triage|icebox|analysis/.test(s)) return "backlog";
  return "todo";
}
const LINEAR_KIND: Record<string, StatusKind> = {
  backlog: "backlog",
  unstarted: "todo",
  started: "progress",
  completed: "done",
  canceled: "cancelled",
  triage: "backlog",
};

/** 0 urgent … 3 low, 4 none. */
export type Priority = 0 | 1 | 2 | 3 | 4;
export const PRIORITY_KEYS = ["prio.urgent", "prio.high", "prio.medium", "prio.low", "prio.none"] as const;
export function priorityOf(labels: string[], raw: Raw): Priority {
  if (typeof raw.priority === "number") return (raw.priority === 0 ? 4 : Math.min(3, raw.priority - 1)) as Priority; // Linear: 1 urgent … 4 low
  const l = labels.find((x) => isScope(x, RE_PRIORITY));
  if (!l) return 4;
  const v = splitLabel(l).value.toLowerCase();
  const p = /^p?(\d)$/.exec(v);
  if (p) return Math.min(3, Number(p[1])) as Priority;
  return /urgent|critical|blocker/.test(v) ? 0 : /high/.test(v) ? 1 : /med|normal/.test(v) ? 2 : /low/.test(v) ? 3 : 4;
}

// ── People ────────────────────────────────────────────────────────────────
export interface Person {
  username: string;
  name: string;
}
export const person = (u: Raw | null | undefined): Person | null =>
  u ? { username: u.username ?? u.login ?? u.name ?? "", name: u.name ?? u.displayName ?? u.username ?? u.login ?? "" } : null;

// ── Issue ─────────────────────────────────────────────────────────────────
export interface Issue extends Ticket {
  closed: boolean;
  status: { key: string; name: string; kind: StatusKind; label: string | null };
  priority: Priority;
  people: Person[];
  authorP: Person | null;
  due: string | null;
  start: string | null;
  milestone: { title: string; due: string | null } | null;
  /** Project name in group views, else "". */
  repo: string;
  number: number | null;
  comments: number;
  tasks: { count: number; done: number } | null;
  mrCount: number;
  weight: number | null;
  confidential: boolean;
  /** Labels minus the status and priority ones: what a row shows as chips. */
  tags: string[];
  timeSpent: string | null;
  timeEstimate: string | null;
}

/** Read a Ticket for display. `status` is the tracker's own (a status label, a Linear state) or the board column. */
export function readIssue(t: Ticket, platform: string, columnLabel: (col: string) => string): Issue {
  const raw: Raw = t.raw ?? {};
  const closed = t.state === "closed";
  const statusLabel = t.labels.find((l) => isScope(l, RE_STATUS)) ?? null;
  let name: string;
  let kind: StatusKind;
  let key: string;
  if (platform === "linear") {
    name = t.stateName || "Open";
    kind = LINEAR_KIND[raw.state?.type] ?? statusKind(name);
    key = name;
  } else if (!closed && t.column && t.column !== "Open") {
    name = columnLabel(t.column);
    kind = statusKind(name);
    key = t.column;
  } else if (statusLabel && !closed) {
    name = pretty(splitLabel(statusLabel).value);
    kind = statusKind(name);
    key = statusLabel;
  } else {
    name = closed ? "Closed" : "Open";
    kind = closed ? "done" : "todo";
    key = closed ? "Closed" : "Open";
  }
  const ms = raw.milestone;
  const tasks = raw.task_completion_status?.count
    ? { count: raw.task_completion_status.count as number, done: raw.task_completion_status.completed_count as number }
    : null;
  const people = ((raw.assignees as Raw[] | undefined) ?? (raw.assignee ? [raw.assignee] : [])).map(person).filter((p): p is Person => !!p);
  return {
    ...t,
    closed,
    status: { key, name, kind, label: statusLabel },
    priority: priorityOf(t.labels, raw),
    people: people.length ? people : t.assignees.map((a) => ({ username: a, name: a })),
    authorP: person(raw.author ?? raw.user ?? raw.creator) ?? (t.author ? { username: t.author, name: t.author } : null),
    due: raw.due_date ?? raw.dueDate ?? null,
    start: raw.start_date ?? null,
    milestone: ms ? { title: ms.title, due: ms.due_date ?? ms.due_on ?? null } : null,
    repo: t.key.includes("#") ? t.key.split("#")[0] ?? "" : "",
    number: raw.iid ?? raw.number ?? null,
    comments: raw.user_notes_count ?? raw.comments ?? 0,
    tasks,
    mrCount: raw.merge_requests_count ?? 0,
    weight: raw.weight ?? null,
    confidential: !!raw.confidential,
    tags: t.labels.filter((l) => l !== statusLabel && !isScope(l, RE_PRIORITY) && l !== t.column),
    timeSpent: raw.time_stats?.human_total_time_spent ?? null,
    timeEstimate: raw.time_stats?.human_time_estimate ?? null,
  };
}

// ── Grouping, sorting, filtering ─────────────────────────────────────────
export type IssueGroupBy = "status" | "priority" | "assignee" | "milestone" | "project" | "none" | `label:${string}`;
export const ISSUE_GROUPS = ["status", "priority", "assignee", "milestone", "project", "none"] as const;
export type SortDir = "asc" | "desc";
/** Picks the words for the direction ("Newest first" / "A → Z"): the catalog has `sort.dir.<kind>.<dir>`. */
export type SortKind = "date" | "soon" | "text" | "count" | "prio" | "time" | "size";
export interface SortDef<T> {
  /** What the list is ordered by; null = no value, which goes last in either direction. */
  key: (x: T) => string | number | null;
  /** The direction a fresh pick starts in: newest first, A → Z, most first. */
  dir: SortDir;
  kind: SortKind;
}

const order = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });

/** A sorted copy. Items with no value for the key stay at the end whatever the direction; `tie` orders equal ones. */
export function sortBy<T>(items: readonly T[], def: SortDef<T>, dir: SortDir, tie?: (a: T, b: T) => number): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const x = def.key(a);
    const y = def.key(b);
    if (x == null || y == null) return x == null && y == null ? (tie?.(a, b) ?? 0) : x == null ? 1 : -1;
    return sign * order(x, y) || (tie?.(a, b) ?? 0);
  });
}

/** `?sort=` and `?dir=` → a valid pair; anything unknown falls back to the view's own order. */
export function readSort<K extends string, T>(defs: Record<K, SortDef<T>>, fallback: K, rawSort: string | null, rawDir: string | null): { sort: K; dir: SortDir } {
  const sort = (Object.keys(defs) as K[]).find((k) => k === rawSort) ?? fallback;
  const dir: SortDir = rawDir === "asc" || rawDir === "desc" ? rawDir : defs[sort].dir;
  return { sort, dir };
}
/** The URL patch for a pick: the defaults are left out so a plain link stays plain. */
export function sortPatch<K extends string, T>(defs: Record<K, SortDef<T>>, fallback: K, sort: K, dir: SortDir): { sort: string | null; dir: string | null } {
  return { sort: sort === fallback ? null : sort, dir: dir === defs[sort].dir ? null : dir };
}

export type IssueSort = "updated" | "created" | "priority" | "due" | "title" | "comments";
export const ISSUE_SORT: Record<IssueSort, SortDef<Issue>> = {
  updated: { key: (i) => i.updatedAt, dir: "desc", kind: "date" },
  created: { key: (i) => i.createdAt, dir: "desc", kind: "date" },
  priority: { key: (i) => (i.priority === 4 ? null : i.priority), dir: "asc", kind: "prio" },
  due: { key: (i) => i.due, dir: "asc", kind: "soon" },
  title: { key: (i) => i.title, dir: "asc", kind: "text" },
  comments: { key: (i) => i.comments, dir: "desc", kind: "count" },
};
export const issueTie = (a: Issue, b: Issue) => b.updatedAt.localeCompare(a.updatedAt);

/** Label scopes shared by at least two issues ("Team", "Stage"): extra group-by choices. */
export function labelScopes(items: Issue[]): string[] {
  const n = new Map<string, number>();
  for (const it of items) for (const s of new Set(it.tags.map((l) => splitLabel(l).scope).filter(Boolean))) n.set(s, (n.get(s) ?? 0) + 1);
  return [...n.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([s]) => s);
}

export interface IssueGroup {
  key: string;
  /** Display name; `nameKey` instead when it is a catalog word ("Unassigned"). */
  name: string;
  nameKey?: "group.unassigned" | "group.noProject" | "group.noMilestone" | "group.noScope" | "group.all";
  kind?: StatusKind;
  level?: Priority;
  person?: Person;
  label?: string | null;
  items: Issue[];
}

/** Issues → groups in display order. `order`: the board's column order (status grouping). */
export function groupIssues(items: Issue[], by: IssueGroupBy, order: string[] = []): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  const add = (key: string, meta: Omit<IssueGroup, "key" | "items">, it: Issue) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, ...meta, items: [] }));
    g.items.push(it);
  };
  for (const it of items) {
    if (by === "status") add(it.status.key, { name: it.status.name, kind: it.status.kind, label: it.status.label }, it);
    else if (by === "priority") add(String(it.priority), { name: "", level: it.priority }, it);
    else if (by === "assignee") {
      if (it.people.length) for (const p of it.people) add(p.username, { name: p.name || p.username, person: p }, it);
      else add("", { name: "", nameKey: "group.unassigned" }, it);
    } else if (by === "project") add(it.repo, it.repo ? { name: it.repo } : { name: "", nameKey: "group.noProject" }, it);
    else if (by === "milestone")
      add(it.milestone?.title ?? "", it.milestone ? { name: it.milestone.title } : { name: "", nameKey: "group.noMilestone" }, it);
    else if (by.startsWith("label:")) {
      const scope = by.slice(6);
      const hit = it.tags.filter((l) => splitLabel(l).scope === scope);
      if (hit.length) for (const l of hit) add(l, { name: pretty(splitLabel(l).value), label: l }, it);
      else add("", { name: pretty(scope), nameKey: "group.noScope" }, it);
    } else add("all", { name: "", nameKey: "group.all" }, it);
  }
  const out = [...groups.values()];
  if (by === "status") {
    const pos = (k: string) => {
      const i = order.indexOf(k);
      return i === -1 ? 999 : i;
    };
    out.sort(
      (a, b) =>
        (order.length ? pos(a.key) - pos(b.key) : 0) ||
        KIND_ORDER.indexOf(a.kind ?? "todo") - KIND_ORDER.indexOf(b.kind ?? "todo") ||
        a.name.localeCompare(b.name),
    );
  } else if (by === "priority") out.sort((a, b) => (a.level ?? 4) - (b.level ?? 4));
  else if (by !== "none")
    out.sort((a, b) => Number(a.key === "") - Number(b.key === "") || b.items.length - a.items.length || a.name.localeCompare(b.name));
  return out;
}

/** Every word of the query appears in one of the fields. */
export function matchQuery(q: string, ...fields: Array<string | null | undefined>): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** value → count, most first. */
export function tally<T>(items: T[], keys: (x: T) => string[]): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const it of items) for (const k of keys(it)) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ── Merge requests ───────────────────────────────────────────────────────
export interface MrView extends Mr {
  authorP: Person | null;
  reviewerPs: Person[];
  repo: string;
  number: number | null;
  comments: number;
  milestone: string | null;
  changes: string | null;
  tags: string[];
}
export function readMr(m: Mr): MrView {
  const raw: Raw = m.raw ?? {};
  return {
    ...m,
    authorP: person(raw.author) ?? { username: m.author, name: m.author },
    reviewerPs: ((raw.reviewers as Raw[] | undefined) ?? []).map(person).filter((p): p is Person => !!p),
    repo: String(raw.references?.full ?? "").split(/[!#]/)[0]?.split("/").pop() ?? "",
    number: raw.iid ?? null,
    comments: raw.user_notes_count ?? 0,
    milestone: raw.milestone?.title ?? null,
    changes: raw.changes_count ?? null,
    tags: m.labels.filter((l) => !isScope(l, RE_STATUS)),
  };
}
/** GitLab sends the size as "12" or "1000+". */
const changeCount = (m: MrView) => {
  const n = Number.parseInt(String(m.changes ?? ""), 10);
  return Number.isFinite(n) ? n : null;
};
export type MrSort = "updated" | "created" | "title" | "comments" | "size";
export const MR_SORT: Record<MrSort, SortDef<MrView>> = {
  updated: { key: (m) => m.updatedAt, dir: "desc", kind: "date" },
  created: { key: (m) => m.createdAt, dir: "desc", kind: "date" },
  title: { key: (m) => m.title, dir: "asc", kind: "text" },
  comments: { key: (m) => m.comments, dir: "desc", kind: "count" },
  size: { key: changeCount, dir: "desc", kind: "size" },
};
export const mrTie = (a: MrView, b: MrView) => b.updatedAt.localeCompare(a.updatedAt);
export type MrGroupBy = "status" | "author" | "target" | "project" | "none";
export const MR_GROUPS: MrGroupBy[] = ["status", "author", "target", "project", "none"];

// ── Pipelines ────────────────────────────────────────────────────────────
export type PipeBucket = "all" | "running" | "failed" | "success" | "other";
export const PIPE_BUCKETS: PipeBucket[] = ["all", "running", "failed", "success", "other"];
export const pipeBucket = (s: string): PipeBucket =>
  s === "success" ? "success" : s === "failed" ? "failed" : /^(running|pending|created|preparing|waiting_for_resource|scheduled)$/.test(s) ? "running" : "other";
export const pipeTitle = (p: Pipeline) => (p.raw?.name as string | undefined) ?? "";
export type PipeSort = "created" | "updated" | "duration" | "ref";
export const PIPE_SORT: Record<PipeSort, SortDef<Pipeline>> = {
  created: { key: (p) => p.createdAt, dir: "desc", kind: "date" },
  updated: { key: (p) => p.updatedAt, dir: "desc", kind: "date" },
  duration: { key: (p) => (typeof p.raw?.duration === "number" ? p.raw.duration : null), dir: "desc", kind: "time" },
  ref: { key: (p) => p.ref, dir: "asc", kind: "text" },
};
export const pipeTie = (a: Pipeline, b: Pipeline) => b.createdAt.localeCompare(a.createdAt);

// ── Diff and logs ────────────────────────────────────────────────────────
export interface DiffRow {
  t: "hunk" | "add" | "del" | "ctx";
  a?: number;
  b?: number;
  text: string;
}
/** A unified diff → rows with their old / new line numbers. */
export function parseDiff(text: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let a = 0;
  let b = 0;
  for (const line of text.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) {
      a = Number(h[1]);
      b = Number(h[2]);
      rows.push({ t: "hunk", text: line });
      continue;
    }
    if (line.startsWith("\\")) continue;
    if (line.startsWith("+")) rows.push({ t: "add", b: b++, text: line.slice(1) });
    else if (line.startsWith("-")) rows.push({ t: "del", a: a++, text: line.slice(1) });
    else if (line !== "" || rows.length) rows.push({ t: "ctx", a: a++, b: b++, text: line.slice(1) });
  }
  while (rows.length && rows[rows.length - 1]?.t === "ctx" && rows[rows.length - 1]?.text === "") rows.pop();
  return rows;
}

/** A job trace as plain lines: no colour codes, no section markers, no runner timestamps, no token values. */
export function stripLog(text: string): string {
  const raw = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what we strip
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/section_(start|end):\d+:[\w.-]+(\[[^\]]*\])?\r?/g, "")
    .replace(/\r\n?/g, "\n");
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    const m = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \d{2}[OE]([+ ]?)(.*)$/.exec(line);
    const body = (m ? (m[2] ?? "") : line).replace(/\b(token|password|secret|authorization)=\S+/gi, "$1=[hidden]");
    if (m && m[1] === "+" && out.length) out[out.length - 1] += body;
    else if (body.trim() || (out.length && out[out.length - 1] !== "")) out.push(body.trimEnd());
  }
  return out.join("\n");
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec == null) return "";
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Where a view lives in the tracker's own UI. */
export function trackerUrl(v: { platform: string; host: string; project: string; scope: string; kind: string }): string | null {
  if (v.platform === "gitlab" && v.project) {
    const page = v.kind === "issues" ? "issues" : v.kind === "mrs" ? "merge_requests" : "pipelines";
    return `https://${v.host || "gitlab.com"}/${v.scope === "group" ? "groups/" : ""}${v.project}/-/${page}`;
  }
  if (v.platform === "github" && v.project) return `https://github.com/${v.project}/${v.kind === "mrs" ? "pulls" : v.kind === "pipelines" ? "actions" : "issues"}`;
  if (v.platform === "linear") return "https://linear.app/";
  return null;
}
