// What needs the user, in the order it needs them. Pure: tracker items in, ranked rows out.

import type { Issue } from "../work/model";
import type { Mr } from "../work/review";
import type { Target } from "../work/transport";

export type Lane = "now" | "next" | "waiting" | "mentions";
export const LANES: Lane[] = ["now", "next", "waiting", "mentions"];

/** Why a row is here. Each reason has one action; the text lives in i18n under `today.why.*`. */
export type Why =
  | "review"
  | "conflict"
  | "ciFailed"
  | "changes"
  | "rework"
  | "overdue"
  | "merge"
  | "dueSoon"
  | "doing"
  | "start"
  | "draft"
  | "waitReview"
  | "waitCi"
  | "waitQa"
  | "blocked"
  | "paused"
  | "backlog"
  | "mention";

/** What the row's button does, as a verb the user reads (`today.do.*`). */
export type Do = "review" | "resolve" | "log" | "reply" | "fix" | "merge" | "start" | "continue" | "open";

const RULES: Record<Why, { lane: Lane; rank: number; do: Do }> = {
  review: { lane: "now", rank: 10, do: "review" }, // someone else is waiting
  conflict: { lane: "now", rank: 20, do: "resolve" },
  ciFailed: { lane: "now", rank: 21, do: "log" },
  changes: { lane: "now", rank: 22, do: "reply" },
  rework: { lane: "now", rank: 30, do: "fix" },
  overdue: { lane: "now", rank: 31, do: "continue" },
  merge: { lane: "now", rank: 40, do: "merge" },
  dueSoon: { lane: "next", rank: 50, do: "continue" },
  doing: { lane: "next", rank: 51, do: "continue" },
  start: { lane: "next", rank: 52, do: "start" },
  draft: { lane: "next", rank: 53, do: "continue" },
  blocked: { lane: "waiting", rank: 60, do: "open" },
  waitCi: { lane: "waiting", rank: 61, do: "open" },
  waitReview: { lane: "waiting", rank: 62, do: "open" },
  waitQa: { lane: "waiting", rank: 63, do: "open" },
  paused: { lane: "waiting", rank: 64, do: "open" },
  backlog: { lane: "waiting", rank: 65, do: "open" },
  mention: { lane: "mentions", rank: 70, do: "reply" },
};

export interface Mention {
  /** URL of the item, without the comment anchor. */
  item: string;
  /** URL of the comment itself. */
  url: string;
  by: string;
  text: string;
  at: string;
  key: string;
  title: string;
  kind: "issue" | "mr";
  open: boolean;
  /** Where to read the item from, and its id there. */
  target: Target;
  id: string;
}

export type Source =
  | { kind: "issue"; target: Target; item: Issue }
  | { kind: "mr"; target: Target; item: Mr; mine: boolean };

export interface Row {
  /** The item's URL: one row per item, whatever list it came from. */
  id: string;
  lane: Lane;
  why: Why;
  do: Do;
  /** Whole days: how late an overdue item is, how soon a due one is, how old a draft is. */
  days: number | null;
  kind: "issue" | "mr";
  key: string;
  title: string;
  url: string;
  at: string;
  /** Unread mentions of the user on this item. */
  mentions: number;
  mention: Mention | null;
  source: Source | null;
}

/** Older mentions are history: they stay in the tracker's own list. */
export const MENTION_DAYS = 14;
const SOON_DAYS = 3;
const DAY = 86_400_000;

/** Calendar days from today to a `YYYY-MM-DD` date, in the user's own time zone. */
export function daysUntil(date: string, now: Date): number {
  const [y = 0, m = 1, d = 1] = date.slice(0, 10).split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / DAY);
}
const daysSince = (iso: string, now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY));

export const itemUrl = (url: string) => url.split("#")[0]!.replace("/-/work_items/", "/-/issues/");

function whyMr(m: Mr, mine: boolean, now: Date): [Why, number | null] {
  if (!mine) return ["review", null];
  // A draft is the author's own unfinished work: its conflicts or red pipeline are not news.
  if (m.draft) return ["draft", daysSince(m.updatedAt, now)];
  if (m.conflicts || m.status === "conflict") return ["conflict", null];
  if (m.pipeline?.tone === "bad" || m.status === "ci_must_pass") return ["ciFailed", null];
  if (m.status === "discussions_not_resolved" || m.status === "requested_changes") return ["changes", null];
  if (m.status === "need_rebase") return ["conflict", null];
  if (m.status === "mergeable") return ["merge", null];
  if (m.pipeline?.tone === "warn" || m.status === "ci_still_running") return ["waitCi", null];
  return ["waitReview", null];
}

function whyIssue(x: Issue, now: Date): [Why, number | null] {
  const due = x.due ? daysUntil(x.due, now) : null;
  switch (x.status.kind) {
    case "rework":
      return ["rework", due];
    // Someone else has the next move, late or not.
    case "review":
      return ["waitQa", due];
    case "blocked":
      return ["blocked", due];
    case "paused":
      return ["paused", due];
  }
  if (due != null && due < 0) return ["overdue", -due];
  if (due != null && due <= SOON_DAYS) return ["dueSoon", due];
  if (x.status.kind === "progress") return ["doing", due];
  if (x.status.kind === "backlog") return ["backlog", due];
  return ["start", due];
}

/** One row per item, ranked. A mention of an item already listed adds to that row. */
export function buildQueue(sources: Source[], mentions: Mention[], now: Date): Row[] {
  const rows = new Map<string, Row>();
  for (const s of sources) {
    const open = s.kind === "issue" ? !s.item.closed && s.item.status.kind !== "done" && s.item.status.kind !== "cancelled" : s.item.state === "opened";
    // A draft sent for review is not ready to be read yet.
    if (!open || (s.kind === "mr" && !s.mine && s.item.draft)) continue;
    const [why, days] = s.kind === "issue" ? whyIssue(s.item, now) : whyMr(s.item, s.mine, now);
    const id = itemUrl(s.item.url);
    const row: Row = {
      id, why, days, ...pick(why), kind: s.kind, key: s.item.key, title: s.item.title, url: s.item.url, at: s.item.updatedAt, mentions: 0, mention: null, source: s,
    };
    const had = rows.get(id);
    if (!had || RULES[why].rank < RULES[had.why].rank) rows.set(id, row);
  }
  for (const m of [...mentions].sort((a, b) => b.at.localeCompare(a.at))) {
    if (!m.open || daysSince(m.at, now) > MENTION_DAYS) continue;
    const id = itemUrl(m.item);
    const had = rows.get(id);
    if (had) {
      had.mentions++;
      had.mention ??= m;
    } else {
      rows.set(id, { id, why: "mention", days: null, ...pick("mention"), kind: m.kind, key: m.key, title: m.title, url: m.item, at: m.at, mentions: 1, mention: m, source: null });
    }
  }
  return [...rows.values()].sort(order);
}

const pick = (why: Why) => ({ lane: RULES[why].lane, do: RULES[why].do });
const prio = (r: Row) => (r.source?.kind === "issue" ? r.source.item.priority : 4);
const due = (r: Row) => (r.source?.kind === "issue" ? (r.source.item.due ?? "9999") : "9999");

function order(a: Row, b: Row): number {
  return (
    RULES[a.why].rank - RULES[b.why].rank ||
    (a.why === "overdue" || a.why === "dueSoon" ? due(a).localeCompare(due(b)) : 0) ||
    prio(a) - prio(b) ||
    due(a).localeCompare(due(b)) ||
    b.at.localeCompare(a.at) ||
    a.id.localeCompare(b.id)
  );
}
