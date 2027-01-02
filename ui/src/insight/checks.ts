// Where the tracker and the code disagree. Pure: facts in, findings out. Nothing is stored.
//
// Each rule was measured on a live project first. Left out because they cried wolf: unticked
// checklists (nobody ticks them) and links to issues closed long before the change existed.

import type { Landed } from "../release/verdict";
import type { Issue } from "../work/model";
import type { Mr } from "../work/review";
import type { Target } from "../work/transport";

export interface LinkedIssue {
  target: Target;
  item: Issue;
  closedAt: string | null;
}
export interface Facts {
  merged: Array<Landed & { issues: LinkedIssue[] }>;
  open: Array<{ mr: Mr; issues: LinkedIssue[]; files: string[] }>;
}

/** Worst first. `waiting` is normal work: listed, not counted. */
export const RULES = ["half", "openMr", "lag", "clash", "waiting"] as const;
export type Rule = (typeof RULES)[number];

export interface Finding {
  id: string;
  rule: Rule;
  /** The change behind the finding; for a clash, the newer request. One cause is one row. */
  mr: Mr;
  /** The issues it concerns. */
  issues: LinkedIssue[];
  /** The other requests involved. */
  also: Mr[];
  files: string[];
  /** Files beyond the ones listed in `files`. */
  moreFiles?: number;
  /** Lines missing, for a half-shipped change. */
  missing?: number;
  checked?: number;
}

/** Closing right at the merge still counts as closing after it. */
const SLACK = 10 * 60_000;
/** A merge leaves the issue as it was; people write their note within a minute of it. */
const SAME = 5_000;
/** A file this many open requests touch is a shared list, not a clash. */
const HUB = 4;
const ms = (iso: string | null | undefined) => Date.parse(iso ?? "");

/** Files people append to side by side: translations, lock files, docs, snapshots. */
export const isCode = (path: string) =>
  !/(^|\/)(locales?|translations?|i18n|lang|docs|__snapshots__)\//i.test(path) && !/(\.md|\.snap|\.lock|-lock\.(json|ya?ml))$/i.test(path);

/** Is the issue named in the request's own title? A mention elsewhere may be about other work. */
export function named(mr: Mr, key: string): boolean {
  const at = mr.title.indexOf(key);
  return at >= 0 && !/\d/.test(mr.title[at + key.length] ?? "");
}

export function findings({ merged, open }: Facts): Finding[] {
  const out: Finding[] = [];
  const isClosed = (i: LinkedIssue) => i.item.closed && !Number.isNaN(ms(i.closedAt));
  for (const x of merged) {
    // Only issues closed after this change was merged: a later change is a follow-up or a stray link.
    const issues = x.issues.filter((i) => isClosed(i) && ms(x.mergedAt) <= ms(i.closedAt) + SLACK);
    if (!issues.length) continue;
    const base = { mr: x.mr, issues, also: [] };
    if (x.group === "gap")
      out.push({ ...base, id: `half:${x.mr.url}`, rule: "half", files: (x.change?.files ?? []).map((f) => f.path), moreFiles: x.change?.more_files, missing: x.change?.missing, checked: x.change?.checked });
    else if (x.group === "absent") out.push({ ...base, id: `waiting:${x.mr.url}`, rule: "waiting", files: [] });
  }
  for (const { mr, issues: all } of open) {
    const issues = all.filter((i) => isClosed(i) && ms(mr.createdAt) < ms(i.closedAt));
    if (issues.length) out.push({ id: `openMr:${mr.url}`, rule: "openMr", mr, issues, also: [], files: [] });
  }

  // Merged, named in the title, nothing open, and the issue has not moved since.
  const stillOpen = new Set(open.flatMap((x) => x.issues.map((i) => i.item.url)));
  const waits = new Map<string, { issue: LinkedIssue; done: Facts["merged"] }>();
  for (const x of merged)
    for (const i of x.issues) {
      if (i.item.closed || stillOpen.has(i.item.url)) continue;
      const hit = waits.get(i.item.url) ?? { issue: i, done: [] };
      hit.done.push(x);
      waits.set(i.item.url, hit);
    }
  for (const [url, { issue, done }] of waits) {
    const own = done.filter((x) => named(x.mr, issue.item.key));
    const last = Math.max(...done.map((x) => ms(x.mergedAt)));
    if (own[0] && ["backlog", "todo", "progress"].includes(issue.item.status.kind) && ms(issue.item.updatedAt) <= last + SAME)
      out.push({ id: `lag:${url}`, rule: "lag", mr: own[0].mr, issues: [issue], also: own.slice(1).map((x) => x.mr), files: [] });
  }

  const touched = new Map<string, number>();
  for (const x of open) for (const f of new Set(x.files)) touched.set(f, (touched.get(f) ?? 0) + 1);
  open.forEach((a, i) => {
    for (const b of open.slice(i + 1)) {
      // One request built on the other is meant to share files.
      if (a.mr.target === b.mr.source || b.mr.target === a.mr.source) continue;
      const theirs = new Set(b.files);
      // A request stacked on another inherits its clashes: say them once, at the bottom of the stack.
      const inherited = (f: string) => open.some((x) => (x.mr.source === a.mr.target || x.mr.source === b.mr.target) && x.files.includes(f));
      const files = [...new Set(a.files)].filter((f) => theirs.has(f) && isCode(f) && (touched.get(f) ?? 0) < HUB && !inherited(f));
      if (!files.length) continue;
      const [newer, older] = a.mr.createdAt > b.mr.createdAt ? [a.mr, b.mr] : [b.mr, a.mr];
      out.push({ id: `clash:${newer.url}:${older.url}`, rule: "clash", mr: newer, issues: [], also: [older], files });
    }
  });
  const size = (f: Finding) => f.missing ?? f.files.length;
  return out.sort((a, b) => RULES.indexOf(a.rule) - RULES.indexOf(b.rule) || size(b) - size(a));
}

export const fileCount = (f: Finding) => f.files.length + (f.moreFiles ?? 0);

/** A text an agent can act on. It asks for an answer with sources, never for a change. */
export function checkBrief(list: Finding[], target: string): string {
  const what: Record<Rule, string> = {
    half: `its issues are closed, but ${target} has only part of the change`,
    openMr: "its issues are closed, but this merge request is still open",
    lag: "the change is merged, but the issue still has an early status",
    clash: "two open merge requests change the same files",
    waiting: `its issues are closed, and the change is not in ${target} yet`,
  };
  return [
    "The tracker and the code disagree in these places. For each one, say what is true now, what (if anything) is left to do, and who can do it. Cite the commit, file or comment behind every answer. Read only: do not edit, comment, commit or push.",
    "",
    ...list.flatMap((f) => [
      `- ${f.mr.key} ${f.mr.url}: ${what[f.rule]}${f.missing ? ` (${f.missing} of ${f.checked} lines missing)` : ""}`,
      ...[...f.issues.map((i) => i.item), ...f.also].map((x) => `  ${x.key} ${x.url}`),
      ...f.files.slice(0, 8).map((p) => `  - ${p}`),
      ...(fileCount(f) > 8 ? [`  - and ${fileCount(f) - 8} more files`] : []),
    ]),
  ].join("\n");
}
