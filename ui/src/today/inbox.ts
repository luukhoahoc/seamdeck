// Everything that may need the user, read from each connection at once. Reads only.

import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { columnMeta } from "../work/board";
import { whoami } from "../work/extra";
import { githubReq, gitlabReq, linearMine, parseTicket } from "../work/issues";
import { readIssue } from "../work/model";
import { type Mr, reviewClient } from "../work/review";
import { type Run, type Target, parseJson } from "../work/transport";
import { MENTION_DAYS, type Mention, type Source } from "./queue";

type Raw = Record<string, any>; // tracker JSON
const enc = encodeURIComponent;

export type Part = "issues" | "mine" | "reviews" | "mentions";
export interface Failure {
  conn: string;
  part: Part;
  message: string;
}
export interface Inbox {
  sources: Source[];
  mentions: Mention[];
  failed: Failure[];
  /** Lists that came back full: there is more on the tracker than shown here. */
  capped: Array<{ conn: string; part: Part }>;
}

const PAGE = 100;
/** Merge requests read one by one (lists carry no pipeline), newest first. */
const MAX_READ = 30;
/** Is this moment recent enough for a mention to be shown? A missing date counts as recent: say less, not more. */
const inWindow = (at: unknown) => !(Date.parse(String(at ?? "")) < Date.now() - MENTION_DAYS * 86_400_000);

/** At most `n` requests in flight: every `glab` call is a process. */
export async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]!);
      }
    }),
  );
  return out;
}

/** The target one item needs: its own project, with the board columns of the saved view that covers it. */
export function placeTarget(c: Connection, views: View[], kind: "issues" | "mrs", project: string, team = ""): Target {
  const covers = (v: View) =>
    v.connId === c.id && v.kind === "issues" && !!v.columns && (team ? v.team === team : v.project === project || (v.scope === "group" && project.startsWith(`${v.project}/`)));
  return {
    platform: c.platform,
    via: c.via,
    host: c.host,
    tokenEnv: c.tokenEnv,
    connName: c.name,
    id: `today:${c.id}:${kind}:${project || team}`,
    connId: c.id,
    name: project || team,
    kind,
    project,
    scope: "project",
    who: "mine",
    members: "",
    columns: views.find(covers)?.columns ?? "",
    team,
    branch: "",
  };
}

/** "group/app#12" or "group/app!5" to the project path. */
const projectOf = (it: Raw) => String(it.references?.full ?? "").split(/[#!]/)[0] ?? "";
const short = (project: string) => project.split("/").pop() ?? project;

export async function loadInbox(connections: Connection[], views: View[], run: Run): Promise<Inbox> {
  const box: Inbox = { sources: [], mentions: [], failed: [], capped: [] };
  await Promise.all(connections.map((c) => loadConnection(c, views, run, box)));
  return box;
}

async function loadConnection(c: Connection, views: View[], run: Run, box: Inbox): Promise<void> {
  const conn = c.name || c.platform;
  const part = async (name: Part, f: () => Promise<number>) => {
    try {
      if ((await f()) >= PAGE) box.capped.push({ conn, part: name });
    } catch (e) {
      box.failed.push({ conn, part: name, message: e instanceof Error ? e.message : String(e) });
    }
  };
  const at = (kind: "issues" | "mrs", project: string, team = "") => placeTarget(c, views, kind, project, team);
  const issue = (t: Target, it: Raw, key?: string) => {
    const ticket = parseTicket(t, it);
    box.sources.push({ kind: "issue", target: t, item: readIssue(key ? { ...ticket, key } : ticket, c.platform, (col) => columnMeta(col).label) });
  };

  if (c.platform === "linear") {
    await part("issues", async () => {
      const nodes: Raw[] = parseJson<Raw>(await run(linearMine(at("issues", "")))).data?.viewer?.assignedIssues?.nodes ?? [];
      for (const it of nodes) issue(at("issues", "", String(it.identifier ?? "").split("-")[0]), it);
      return nodes.length;
    });
    return;
  }

  /** Read each request in full: merge state and pipeline are not in the lists. */
  const requests = async (rows: Array<{ project: string; id: string; fallback?: Mr }>, mine: boolean) => {
    const read = await pool(rows.slice(0, MAX_READ), 4, async (r) => {
      const t = at("mrs", r.project);
      const client = reviewClient(t, run);
      const item = await client.getMr(r.id).catch((e) => {
        if (r.fallback) return r.fallback;
        throw e;
      });
      return { t, item, project: r.project };
    });
    for (const { t, item, project } of read)
      box.sources.push({ kind: "mr", target: t, mine, item: { ...item, key: item.key.startsWith("#") || item.key.startsWith("!") ? `${short(project)}${item.key}` : item.key } });
    return rows.length > MAX_READ ? PAGE : rows.length;
  };

  if (c.platform === "github") {
    const t = at("issues", "");
    const search = async (q: string) => (parseJson<Raw>(await run(githubReq(t, "GET", `search/issues?q=${enc(q)}&per_page=${PAGE}&sort=updated`))).items ?? []) as Raw[];
    const repo = (it: Raw) => String(it.repository_url ?? "").split("/repos/")[1] ?? "";
    const prs = async (q: string, mine: boolean) => requests((await search(q)).map((it) => ({ project: repo(it), id: String(it.number) })), mine);
    await Promise.all([
      part("issues", async () => {
        const rows = await search("is:issue is:open assignee:@me");
        for (const it of rows) issue(at("issues", repo(it)), it, `${short(repo(it))}#${it.number}`);
        return rows.length;
      }),
      part("mine", () => prs("is:pr is:open author:@me", true)),
      part("reviews", () => prs("is:pr is:open review-requested:@me", false)),
      part("mentions", async () => {
        const page = parseJson<Raw[]>(await run(githubReq(t, "GET", "notifications?participating=true&per_page=50")));
        const rows = page.filter((n) => /mention/.test(n.reason ?? "") && /^(Issue|PullRequest)$/.test(n.subject?.type ?? ""));
        await pool(rows, 4, async (n) => {
          const project = String(n.repository?.full_name ?? "");
          const id = String(n.subject.url ?? "").split("/").pop() ?? "";
          const it = parseJson<Raw>(await run(githubReq(t, "GET", `repos/${project}/issues/${id}`)));
          const kind = n.subject.type === "PullRequest" ? "mr" : "issue";
          box.mentions.push({
            item: it.html_url ?? "", url: it.html_url ?? "", by: "", text: "", at: n.updated_at ?? "", key: `${short(project)}#${id}`,
            title: n.subject.title ?? "", kind, open: it.state === "open", target: at(kind === "mr" ? "mrs" : "issues", project), id,
          });
        });
        // Counted before the filter: a full page of other notices can hide a mention behind it.
        return page.length >= 50 && inWindow(page.at(-1)?.updated_at) ? PAGE : 0;
      }),
    ]);
    return;
  }

  const t = at("issues", "");
  const get = async (path: string) => parseJson<Raw[]>(await run(gitlabReq(t, "GET", path)));
  await Promise.all([
    part("issues", async () => {
      const rows = await get(`issues?scope=assigned_to_me&state=opened&per_page=${PAGE}&order_by=updated_at`);
      for (const it of rows) issue(at("issues", projectOf(it)), it, `${short(projectOf(it))}#${it.iid}`);
      return rows.length;
    }),
    part("mine", async () => {
      const rows = await get(`merge_requests?scope=created_by_me&state=opened&per_page=${PAGE}&order_by=updated_at`);
      return requests(rows.map((it) => ({ project: projectOf(it), id: `${it.project_id}:${it.iid}` })), true);
    }),
    part("reviews", async () => {
      const me = await whoami(c, run);
      const page = await get(`merge_requests?scope=all&reviewer_username=${enc(me)}&state=opened&per_page=${PAGE}&order_by=updated_at`);
      const rows = page.filter((it) => it.author?.username !== me);
      // GitLab keeps a reviewer on the list after the review; only an unfinished one is work.
      const waiting = await pool(rows, 4, async (it) => {
        const states = await get(`projects/${it.project_id}/merge_requests/${it.iid}/reviewers`).catch(() => []);
        const state = states.find((r) => r.user?.username === me)?.state;
        return state === "approved" || state === "reviewed" || state === "requested_changes" ? null : it;
      });
      const read = await requests(waiting.filter((it): it is Raw => !!it).map((it) => ({ project: projectOf(it), id: `${it.project_id}:${it.iid}` })), false);
      return Math.max(read, page.length); // a full page may hide a review that still waits
    }),
    part("mentions", async () => {
      const rows = await get(`todos?state=pending&per_page=${PAGE}`);
      for (const d of rows) {
        if (!/^(mentioned|directly_addressed)$/.test(d.action_name ?? "") || !/^(Issue|WorkItem|MergeRequest)$/.test(d.target_type ?? "")) continue;
        const kind = d.target_type === "MergeRequest" ? "mr" : "issue";
        const project = String(d.project?.path_with_namespace ?? "");
        const iid = String(d.target?.iid ?? "");
        if (!project || !iid) continue;
        box.mentions.push({
          item: d.target?.web_url ?? String(d.target_url ?? "").split("#")[0], url: d.target_url ?? "", by: d.author?.name ?? d.author?.username ?? "", text: d.body ?? "",
          at: d.created_at ?? "", key: `${short(project)}${kind === "mr" ? "!" : "#"}${iid}`, title: d.target?.title ?? "", kind, open: d.target?.state === "opened",
          target: at(kind === "mr" ? "mrs" : "issues", project), id: kind === "mr" ? `${d.project.id}:${iid}` : iid,
        });
      }
      // Newest first: a full page that reaches past the window has every mention that is shown.
      return inWindow(rows.at(-1)?.created_at) ? rows.length : 0;
    }),
  ]);
}
