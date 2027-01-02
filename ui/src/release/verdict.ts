// What a comparison means for the person who ships. Pure.

import type { Mr } from "../work/review";

/** `release.check`'s answer for one commit (crates/core/src/release.rs). */
export interface Change {
  commit: string;
  status: "in" | "partial" | "absent" | "skipped" | "unclear" | "unknown";
  ancestor: boolean;
  /** It was in the release's history, and a later commit there undid it. */
  reverted: boolean;
  /** The release's own history names this change: someone meant to ship it. */
  picked: boolean;
  checked: number;
  missing: number;
  files: Array<{ path: string; checked: number; missing: number }>;
  more_files: number;
}
export interface Report {
  target: { name: string; sha: string };
  source: { name: string; sha: string };
  fetched_at: number | null;
  changes: Change[];
}

export type Group = "gap" | "unsure" | "absent" | "small" | "in" | "docs";
/** Problems first. */
export const GROUPS: Group[] = ["gap", "unsure", "absent", "small", "in", "docs"];

/**
 * Measured on 167 merged changes and one hand-made release. Of the 26 changes it names, 25 missed
 * 15 percent of their lines at most (conflicts resolved by hand) and one had a whole file left out.
 * Most changes kept for the next release shared next to nothing. Between the two, a change is half there.
 */
export const GAP = 0.2;
export const ABSENT = 0.9;

export function groupOf(c: Change | undefined): Group {
  if (!c) return "unsure"; // merged without a commit to compare
  switch (c.status) {
    case "partial":
    case "absent": {
      const share = c.missing / c.checked;
      // Someone took it out on purpose: however little is gone, it is not a conflict resolved by hand.
      if (c.reverted) return "gap";
      if (share < GAP) return "small";
      // Named in the release and mostly not there is the worst case, not the normal one.
      return c.picked || share < ABSENT ? "gap" : "absent";
    }
    case "in":
      return "in";
    case "skipped":
      return "docs"; // tests and docs are not compared: say that, not "in"
    default:
      return "unsure";
  }
}

export interface Landed {
  mr: Mr;
  mergedAt: string;
  sha: string | null;
  change?: Change;
  group: Group;
}

export type Verdict = "gap" | "unsure" | "absent" | "complete" | "docs" | "empty";

/** The one thing to say about the whole list. Anything unchecked rules out "complete". */
export function verdictOf(items: Landed[], capped: boolean): Verdict {
  const has = (g: Group) => items.some((x) => x.group === g);
  if (has("gap")) return "gap";
  if (has("unsure") || capped) return "unsure";
  if (has("absent")) return "absent";
  if (!items.length) return "empty";
  return items.every((x) => x.group === "docs") ? "docs" : "complete";
}

/** A text an agent can act on: what is missing, where, and what not to do. */
export function brief(report: Report, items: Landed[]): string {
  const lines = items.flatMap((x) => [
    `- ${x.mr.key} ${x.mr.title} (${x.sha?.slice(0, 9) ?? "no commit"}): ${x.change?.missing ?? "?"} of ${x.change?.checked ?? "?"} lines missing, ${x.change?.reverted ? "reverted in the release history" : x.change?.picked ? "named in the release history" : "not named in the release history"}`,
    ...(x.change?.files ?? []).slice(0, 8).map((f) => `  - ${f.path}: ${f.missing}/${f.checked}`),
  ]);
  return [
    `These changes were merged into ${report.source.name} but only part of each is in ${report.target.name} (${report.target.sha.slice(0, 9)}).`,
    "For each one, compare the two branches and say whether the missing part was left out on purpose, replaced by other code, or lost. Cite the commit or file behind every answer. Read only: do not edit, commit or push.",
    "",
    ...lines,
  ].join("\n");
}
