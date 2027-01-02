// Reads what the checks compare: the issues behind each request, and the files of the open ones.

import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import type { Landed } from "../release/verdict";
import { placeTarget, pool } from "../today/inbox";
import { columnMeta } from "../work/board";
import { githubReq, gitlabReq, parseTicket } from "../work/issues";
import { readIssue } from "../work/model";
import { type Mr, parseMr, reviewClient } from "../work/review";
import { parsePr } from "../work/reviewGithub";
import { type Run, type Target, parseJson } from "../work/transport";
import type { Facts, LinkedIssue } from "./checks";

type Raw = Record<string, any>; // tracker JSON
/** Open requests whose files are read. Merged ones are all read: Release already limits that list. */
export const MAX_OPEN = 50;
const AT_ONCE = 6;
const MAX_PAGES = 10;

/** Every page of a list, or an error: half a list must not pass for a whole one. */
async function allPages(read: (page: number) => Promise<Raw[]>): Promise<Raw[]> {
  const out: Raw[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const rows = await read(page);
    out.push(...rows);
    if (rows.length < 100) return out;
  }
  throw new Error(`more than ${MAX_PAGES * 100} entries in one list`);
}

export interface Checked extends Facts {
  /** Requests whose issues or files could not be read, with the first reason. */
  failed: number;
  reason: string;
  /** There was more than this page reads. */
  capped: boolean;
  /** GitHub has no list of related issues to read here: only overlapping requests are checked. */
  issuesRead: boolean;
}

export async function loadChecks(c: Connection, views: View[], t: Target, landed: Landed[], run: Run): Promise<Checked> {
  const enc = encodeURIComponent;
  const gitlab = t.platform === "gitlab";
  let failed = 0;
  let reason = "";
  const or = async <T>(p: Promise<T>, none: T): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      failed++;
      reason ||= e instanceof Error ? e.message : String(e);
      return none;
    }
  };

  const issuesOf = async (mr: Mr): Promise<LinkedIssue[]> => {
    const [pid, iid] = mr.id.split(":");
    const rows = await allPages(async (page) => parseJson<Raw[]>(await run(gitlabReq(t, "GET", `projects/${pid}/merge_requests/${iid}/related_issues?per_page=100&page=${page}`))));
    return rows.flatMap((it) => {
      // This list carries no `references`; the address names the project.
      const m = /^https?:\/\/[^/]+\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/.exec(String(it.web_url ?? ""));
      if (!m) return [];
      const [, project = "", n] = m;
      const at = placeTarget(c, views, "issues", project);
      const ticket = parseTicket(at, { ...it, references: { full: `${project}#${n}` } });
      return [{ target: at, item: readIssue({ ...ticket, key: `${project.split("/").pop()}#${n}` }, c.platform, (col) => columnMeta(col).label), closedAt: it.closed_at ?? null }];
    });
  };

  // The list itself must be read: without it "no clash" would be a guess.
  const rows = parseJson<Raw[]>(
    await run(
      gitlab
        ? gitlabReq(t, "GET", `projects/${enc(t.project)}/merge_requests?state=opened&order_by=updated_at&per_page=100`)
        : githubReq(t, "GET", `repos/${t.project}/pulls?state=open&sort=updated&direction=desc&per_page=100`),
    ),
  );
  const openMrs = rows.slice(0, MAX_OPEN).map((it) => (gitlab ? parseMr(it) : parsePr(t.project, it)));
  const client = reviewClient(t, run);
  const [merged, open] = await Promise.all([
    pool(landed, AT_ONCE, async (x) => ({ ...x, issues: gitlab ? await or(issuesOf(x.mr), []) : [] })),
    pool(openMrs, 3, async (mr) => ({
      mr,
      issues: gitlab ? await or(issuesOf(mr), []) : [],
      files: (await or(allPages((page) => client.diffs(mr.id, page)), [])).map((d) => String(d.new_path ?? d.filename ?? d.old_path ?? "")).filter(Boolean),
    })),
  ]);
  return { merged, open, failed, reason, capped: rows.length > MAX_OPEN, issuesRead: gitlab };
}
