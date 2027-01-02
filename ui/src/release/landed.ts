// Merged changes of a project, and how much of each is in the branch that ships. Reads only.

import type { Connection } from "@schema/Connection";
import type { HostPort } from "../host/port";
import { githubReq, gitlabReq } from "../work/issues";
import { parseMr } from "../work/review";
import { parsePr } from "../work/reviewGithub";
import { type Run, type Target, parseJson } from "../work/transport";
import { type Landed, type Report, groupOf } from "./verdict";

type Raw = Record<string, any>; // tracker JSON
const PAGE = 100;
const PAGES = 2;

/** `release.repo`: the tracker project behind a checkout, and the names to compare. */
export interface Repo {
  host: string | null;
  path: string | null;
  branches: string[];
  tags: Array<{ name: string; at: number }>;
  fetched_at: number | null;
}

const PUBLIC = { gitlab: "gitlab.com", github: "github.com", linear: "" } as const;
export function connectionFor(repo: Repo, connections: Connection[]): Connection | null {
  return connections.find((c) => c.platform !== "linear" && !!repo.path && (c.host || PUBLIC[c.platform]).replace(/^api\./, "").toLowerCase() === repo.host) ?? null;
}

export interface Pair {
  target: string;
  source: string;
}
const first = (names: string[], all: string[]) => names.find((n) => all.includes(n));

/** What ships and where work lands: main against develop, or the last tag against main. */
export function defaultPair(repo: Repo): Pair | null {
  const trunk = first(["main", "master"], repo.branches);
  const work = first(["develop", "dev", "development"], repo.branches);
  if (trunk && work) return { target: trunk, source: work };
  if (trunk && repo.tags[0]) return { target: repo.tags[0].name, source: trunk };
  return null;
}

const DAY = 86_400;
/**
 * Two weeks back, or to the last tag when that is older. Never less: a change dropped by the
 * previous release was merged before its tag, and starting at the tag would hide it.
 */
export function defaultSince(repo: Repo, nowSec: number): string {
  const last = repo.tags[0];
  return last && nowSec - last.at > 14 * DAY ? last.name : "14d";
}
export function sinceSec(repo: Repo, since: string, nowSec: number): number {
  const days = /^(\d+)d$/.exec(since);
  return days ? nowSec - Number(days[1]) * DAY : (repo.tags.find((t) => t.name === since)?.at ?? nowSec - 14 * DAY);
}

// ── The pair chosen on the Release page, so an item's drawer can answer "did it ship?" ──
const KEY = "seamdeck.release";
export interface Saved extends Pair {
  root: string;
}
const place = (host: string | null, path: string | null) => `${host}/${path}`.toLowerCase();
function readSaved(): Record<string, Saved> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Saved>) : {};
  } catch {
    return {};
  }
}
export const savedPair = (repo: Repo): Saved | undefined => readSaved()[place(repo.host, repo.path)];
/** By the project the change lives in, which is often not the project of the issue that asked for it. */
export const savedFor = (t: Target, project: string): Saved | undefined => (t.platform === "linear" ? undefined : readSaved()[place((t.host || PUBLIC[t.platform]).replace(/^api\./, ""), project)]);
export function savePair(repo: Repo, root: string, pair: Pair) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readSaved(), [place(repo.host, repo.path)]: { root, ...pair } }));
  } catch {
    // a frame without storage asks again next time
  }
}

/** The commit that carries a merged change. A fast-forward of several commits has none. */
export const landedSha = (raw: Raw | undefined): string | null => raw?.merge_commit_sha ?? raw?.squash_commit_sha ?? null;

/** Changes merged into `pair.source` since a moment, newest first. Merges back from the release are not work. */
async function merged(t: Target, pair: Pair, since: number, run: Run): Promise<{ items: Landed[]; capped: boolean }> {
  const items: Landed[] = [];
  const iso = new Date(since * 1000).toISOString();
  const enc = encodeURIComponent;
  for (let page = 1; page <= PAGES; page++) {
    const rows = parseJson<Raw[]>(
      await run(
        t.platform === "github"
          ? githubReq(t, "GET", `repos/${t.project}/pulls?state=closed&base=${enc(pair.source)}&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`)
          : gitlabReq(t, "GET", `projects/${enc(t.project)}/merge_requests?state=merged&target_branch=${enc(pair.source)}&updated_after=${enc(iso)}&order_by=updated_at&per_page=${PAGE}&page=${page}`),
      ),
    );
    for (const it of rows) {
      if (!it.merged_at || Date.parse(it.merged_at) < since * 1000) continue;
      const mr = t.platform === "github" ? parsePr(t.project, it) : parseMr(it);
      if (mr.source === pair.target) continue;
      items.push({ mr, mergedAt: it.merged_at, sha: landedSha(it), group: "unsure" });
    }
    const last = rows.at(-1)?.updated_at;
    if (rows.length < PAGE || (last && Date.parse(last) < since * 1000)) return { items: byDate(items), capped: false };
  }
  return { items: byDate(items), capped: true };
}
const byDate = (items: Landed[]) => items.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));

const byPick = (items: Landed[]) => items.sort((a, b) => Number(b.change?.picked ?? false) - Number(a.change?.picked ?? false));

export const checkCommits = (host: HostPort, root: string, pair: Pair, commits: string[]) =>
  host.invoke<Report>("release.check", { project: root, target: pair.target, source: pair.source, commits });

export interface Result {
  report: Report;
  items: Landed[];
  capped: boolean;
}
export async function loadRelease(host: HostPort, root: string, t: Target, pair: Pair, since: number, run: Run): Promise<Result> {
  const { items, capped } = await merged(t, pair, since, run);
  const report = await checkCommits(host, root, pair, [...new Set(items.flatMap((x) => x.sha ?? []))]);
  const by = new Map(report.changes.map((c) => [c.commit, c]));
  return {
    report,
    capped,
    // Changes the release names come first in each group: those were promised.
    items: byPick(items.map((x) => {
      const change = x.sha ? by.get(x.sha) : undefined;
      return { ...x, change, group: groupOf(change) };
    })),
  };
}

/** A checkout older than this may not know the latest merges. */
const OLD_FETCH = 3600;
/** Is the local copy of the branches too old to speak for the tracker? */
export const isOldFetch = (at: number | null) => at == null || Date.now() / 1000 - at > OLD_FETCH;
