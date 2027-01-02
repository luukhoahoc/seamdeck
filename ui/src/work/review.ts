/**
 * Merge requests and pipelines: GitLab here, GitHub pull requests and Actions in reviewGithub.ts
 * (same shapes). Writes (comment, approve, merge, retry) are pinned to the
 * HEAD the user saw (`sha`), so a push in between makes GitLab refuse (BR-W05). No auto-merge.
 * Ported from the omp fork's work-review.js.
 */
import { type Thread, gitlabReq as req, jsonReq, parseDiscussions } from "./issues";
import { graphql } from "./reactions";
import { githubReview } from "./reviewGithub";
import { type Run, type Target, members, parseJson } from "./transport";

type Raw = Record<string, any>; // tracker JSON

export type Tone = "ok" | "warn" | "bad" | "idle";

export interface PipelineRef {
  id: string;
  status: string;
  tone: Tone;
  url: string;
}

export interface Mr {
  /** "<project_id>:<iid>" */
  id: string;
  key: string;
  title: string;
  body: string;
  state: string;
  author: string;
  reviewers: string[];
  draft: boolean;
  conflicts: boolean;
  /** GitLab detailed_merge_status, e.g. "mergeable". */
  status: string;
  tone: Tone;
  source: string;
  target: string;
  sha: string;
  labels: string[];
  url: string;
  createdAt: string;
  updatedAt: string;
  pipeline: PipelineRef | null;
  raw?: Raw;
}

export interface Pipeline {
  id: string;
  key: string;
  status: string;
  tone: Tone;
  ref: string;
  sha: string;
  source: string;
  user: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  raw?: Raw;
}

export interface Job {
  id: number;
  name: string;
  stage: string;
  status: string;
  tone: Tone;
  duration: number | null;
  url: string;
}

export interface Approvals {
  by: string[];
  left: number;
  mine: boolean;
  can: boolean;
  /** Your own MR/PR and the tracker refuses verdicts on it (GitHub). */
  own?: boolean;
  /** false: the tracker cannot take an approval back (GitHub). */
  revocable?: boolean;
}

/** A merge/pull request edit: only the fields that changed. People by username. */
export interface MrEdit {
  title?: string;
  body?: string;
  draft?: boolean;
  labels?: string[];
  assignees?: string[];
  reviewers?: string[];
  target?: string;
}

/** Thrown by `update` when the MR changed on the server since the drawer read it (BR-W06). */
export class MrConflict extends Error {
  constructor(readonly latest: Mr) {
    super("changed on the server since it was opened");
    this.name = "MrConflict";
  }
}

/** A diff line to comment on: `newLine` for added/context lines, `oldLine` for removed/context. */
export interface LineAt {
  path: string;
  oldPath?: string;
  newLine?: number;
  oldLine?: number;
}

export type Verdict = "comment" | "approve" | "changes";

/** "Draft: x", "[Draft] x", "(Draft) x" → "x" (GitLab keeps draft in the title). */
export const undraft = (title: string) => title.replace(/^\s*(?:\[draft\]|\(draft\)|draft:)\s*/i, "");

export interface Variable {
  key: string;
  value: string;
}

export type JobAction = "play" | "retry" | "cancel";

/** Starting and stopping CI. GitLab only: GitHub keeps retry alone for now. */
export interface PipelineControl {
  /** A new pipeline on a branch or tag of the view's project. */
  run(ref: string, variables: Variable[]): Promise<Pipeline>;
  runForMr(m: Mr): Promise<Pipeline>;
  cancel(id: string): Promise<Pipeline>;
  job(pipelineId: string, jobId: number, action: JobAction): Promise<void>;
}

/** What the list and the drawers ask a tracker for (GitLab, GitHub). */
export interface ReviewClient {
  /** Edit after a re-read: a newer server copy throws MrConflict and nothing is written. */
  update(m: Mr, edit: MrEdit): Promise<Mr>;
  /** A comment on one diff line of the HEAD the drawer shows. */
  lineComment(m: Mr, at: LineAt, body: string): Promise<void>;
  /** Finish a review: a verdict with an optional summary. */
  submitReview(m: Mr, verdict: Verdict, body: string): Promise<void>;
  /** Which verdicts the tracker takes. */
  verdicts: Verdict[];
  /** Branch names for the target picker. */
  branches(m: Mr, q: string): Promise<string[]>;
  mrs(): Promise<Mr[]>;
  pipelines(): Promise<Pipeline[]>;
  getMr(id: string): Promise<Mr>;
  getPipeline(id: string): Promise<Pipeline>;
  pipelineFull(id: string): Promise<Raw>;
  approvals(id: string): Promise<Approvals>;
  approve(m: Mr): Promise<void>;
  unapprove(m: Mr): Promise<void>;
  merge(m: Mr): Promise<Mr>;
  comment(m: Mr, body: string): Promise<void>;
  notes(id: string): Promise<Thread[]>;
  jobs(id: string): Promise<Job[]>;
  retry(id: string): Promise<Pipeline>;
  ci?: PipelineControl;
  /** Changed files, GitLab-shaped: old_path, new_path, diff (unified), new/deleted/renamed_file. */
  /** One page of 100 files; the next page exists while a page is full. */
  diffs(id: string, page?: number): Promise<Raw[]>;
  /** Commits, GitLab-shaped: id, short_id, title, author_name, authored_date, web_url. */
  commits(id: string): Promise<Raw[]>;
  trace(pipelineId: string, jobId: number): Promise<string>;
}


const MERGE_TONE: Record<string, Tone> = {
  mergeable: "ok",
  ci_still_running: "warn",
  ci_must_pass: "bad",
  not_approved: "warn",
  conflict: "bad",
  draft_status: "idle",
  discussions_not_resolved: "warn",
  need_rebase: "bad",
  checking: "idle",
  unchecked: "idle",
  blocked_status: "bad",
  requested_changes: "bad",
  not_open: "idle",
};
const PIPE_TONE: Record<string, Tone> = {
  success: "ok",
  failed: "bad",
  canceled: "idle",
  skipped: "idle",
  manual: "idle",
  running: "warn",
  pending: "warn",
  created: "warn",
  preparing: "warn",
  waiting_for_resource: "warn",
  scheduled: "warn",
};
export const pipeTone = (s: string): Tone => PIPE_TONE[s] ?? "idle";
export const mergeTone = (s: string): Tone => MERGE_TONE[s] ?? "idle";

const enc = encodeURIComponent;
const tail = (full: unknown, fallback: string) => String(full ?? "").split("/").pop() || fallback;
const mrPath = (id: string) => {
  const [p, i] = id.split(":");
  return `projects/${p}/merge_requests/${i}`;
};
const pipePath = (id: string) => {
  const [p, i] = id.split(":");
  return `projects/${p}/pipelines/${i}`;
};
const base = (t: Target) => `${t.scope === "group" ? "groups" : "projects"}/${enc(t.project)}`;

export function parseMr(it: Raw): Mr {
  const status: string = it.state === "merged" ? "merged" : (it.detailed_merge_status ?? it.merge_status ?? "");
  const hp = it.head_pipeline;
  return {
    raw: it,
    id: `${it.project_id}:${it.iid}`,
    key: tail(it.references?.full, `!${it.iid}`),
    title: it.title ?? "",
    body: it.description ?? "",
    state: it.state ?? "",
    author: it.author?.username ?? "",
    reviewers: (it.reviewers ?? []).map((r: Raw) => r.username),
    draft: !!it.draft,
    conflicts: !!it.has_conflicts,
    status,
    tone: status === "merged" ? "ok" : mergeTone(status),
    source: it.source_branch ?? "",
    target: it.target_branch ?? "",
    sha: it.sha ?? "",
    labels: it.labels ?? [],
    url: it.web_url ?? "",
    createdAt: it.created_at ?? "",
    updatedAt: it.updated_at ?? "",
    pipeline: hp
      ? { id: `${hp.project_id ?? it.project_id}:${hp.id}`, status: hp.status, tone: pipeTone(hp.status), url: hp.web_url ?? "" }
      : null,
  };
}

export function parsePipe(it: Raw): Pipeline {
  const mr = /^refs\/merge-requests\/(\d+)\/head$/.exec(it.ref ?? "");
  return {
    raw: it,
    id: `${it.project_id}:${it.id}`,
    key: `#${it.id}`,
    status: it.status ?? "",
    tone: pipeTone(it.status),
    ref: mr ? `!${mr[1]}` : (it.ref ?? ""),
    sha: String(it.sha ?? "").slice(0, 8),
    source: it.source ?? "",
    user: it.user?.username ?? "",
    url: it.web_url ?? "",
    createdAt: it.created_at ?? "",
    updatedAt: it.updated_at ?? "",
  };
}

const parseJob = (it: Raw): Job => ({
  id: it.id,
  name: it.name ?? "",
  stage: it.stage ?? "",
  status: it.status ?? "",
  tone: pipeTone(it.status),
  duration: typeof it.duration === "number" ? it.duration : null,
  url: it.web_url ?? "",
});

/** Stage order as the pipeline runs: first appearance by job id. */
export function stages(jobs: Job[]): Array<{ name: string; jobs: Job[] }> {
  const order: Array<{ name: string; jobs: Job[] }> = [];
  for (const j of [...jobs].sort((a, b) => a.id - b.id)) {
    let s = order.find((x) => x.name === j.stage);
    if (!s) order.push((s = { name: j.stage, jobs: [] }));
    s.jobs.push(j);
  }
  return order;
}

/** GitLab's reply when the source branch moved past the sha the user merged (AC-W04). */
export const STALE_HEAD = "new commits arrived: reload before commenting on lines";
export const isStaleSha = (e: unknown): boolean =>
  /\b409\b|sha does not match|new commits arrived/i.test(e instanceof Error ? e.message : String(e));

export function reviewClient(t: Target, run: Run): ReviewClient {
  return t.platform === "github" ? githubReview(t, run) : gitlabReview(t, run);
}

function gitlabReview(t: Target, run: Run): ReviewClient {
  const get = async <T = Raw>(r: ReturnType<typeof req>) => parseJson<T>(await run(r));
  let me: string | null = null;
  const mrLists = (who: string): Array<ReturnType<typeof req>> => {
    const p = `${base(t)}/merge_requests?state=opened&per_page=100&order_by=updated_at`;
    if (who === "mine") return [req(t, "GET", `${p}&scope=created_by_me`)];
    if (who === "review") return [req(t, "GET", `${p}&scope=all&reviewer_username=${enc(me ?? "")}`)];
    if (who === "team") return members(t).map((u) => req(t, "GET", `${p}&scope=all&author_username=${enc(u)}`));
    return [req(t, "GET", `${p}&scope=all`)];
  };
  /** GitLab wants user ids: the MR already names its people; the rest are looked up once. */
  const idCache = new Map<string, number>();
  const ids = async (names: string[], ...known: Mr[]): Promise<number[]> => {
    for (const m of known)
      for (const p of [...((m.raw?.assignees as Raw[]) ?? []), ...((m.raw?.reviewers as Raw[]) ?? []), m.raw?.author].filter(Boolean) as Raw[])
        if (p.username && p.id != null) idCache.set(String(p.username), Number(p.id));
    const out: number[] = [];
    for (const n of names) {
      let id = idCache.get(n);
      if (id == null) {
        const found = await get<Raw[]>(req(t, "GET", `users?username=${enc(n)}`));
        id = found[0]?.id;
        if (id == null) throw new Error(`no GitLab user "${n}"`);
        idCache.set(n, id);
      }
      out.push(id);
    }
    return out;
  };

  return {
    async mrs(): Promise<Mr[]> {
      if (t.who === "review" && !me) me = (await get<Raw>(req(t, "GET", "user"))).username ?? "";
      const seen = new Map<string, Mr>();
      for (const page of await Promise.all(mrLists(t.who).map((r) => get<Raw[]>(r))))
        for (const it of page) {
          const m = parseMr(it);
          seen.set(m.id, m);
        }
      return [...seen.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async pipelines(): Promise<Pipeline[]> {
      const ref = t.branch ? `&ref=${enc(t.branch)}` : "";
      return (await get<Raw[]>(req(t, "GET", `projects/${enc(t.project)}/pipelines?per_page=50&order_by=id&sort=desc${ref}`))).map(
        parsePipe,
      );
    },
    getMr: async (id: string) => parseMr(await get(req(t, "GET", mrPath(id)))),
    getPipeline: async (id: string) => parsePipe(await get(req(t, "GET", pipePath(id)))),
    async approvals(id: string): Promise<Approvals> {
      const a = await get(req(t, "GET", `${mrPath(id)}/approvals`));
      let can = !!a.user_can_approve;
      // EE: with no approval rules REST says false although the approve call succeeds;
      // GraphQL `userPermissions.canApprove` is the answer the tracker actually enforces.
      if (!can && !a.user_has_approved) {
        try {
          const [pid, iid] = id.split(":");
          const proj = await get<Raw>(req(t, "GET", `projects/${pid}`));
          const v = await get<Raw>(
            graphql(t, `{ project(fullPath: ${JSON.stringify(String(proj.path_with_namespace))}) { mergeRequest(iid: ${JSON.stringify(iid)}) { userPermissions { canApprove } } } }`),
          );
          can = !!v.data?.project?.mergeRequest?.userPermissions?.canApprove;
        } catch {
          // keep REST's answer
        }
      }
      return {
        by: (a.approved_by ?? []).map((x: Raw) => x.user?.username),
        left: a.approvals_left ?? 0,
        mine: !!a.user_has_approved,
        can,
      };
    },
    approve: async (m: Mr) => void (await get(req(t, "POST", `${mrPath(m.id)}/approve`, { sha: m.sha }))),
    unapprove: async (m: Mr) => void (await get(req(t, "POST", `${mrPath(m.id)}/unapprove`))),
    /** Sends the sha the drawer shows; never `merge_when_pipeline_succeeds` (BR-W05). */
    merge: async (m: Mr) => parseMr(await get(req(t, "PUT", `${mrPath(m.id)}/merge`, { sha: m.sha }))),
    comment: async (m: Mr, body: string) => void (await get(req(t, "POST", `${mrPath(m.id)}/notes`, { body }))),
    notes: async (id: string): Promise<Thread[]> =>
      parseDiscussions(await get(req(t, "GET", `${mrPath(id)}/discussions?per_page=100`))),
    jobs: async (id: string) => (await get<Raw[]>(req(t, "GET", `${pipePath(id)}/jobs?per_page=100`))).map(parseJob),
    retry: async (id: string) => parsePipe(await get(req(t, "POST", `${pipePath(id)}/retry`))),
    ci: {
      run: async (ref, variables) =>
        parsePipe(await get(jsonReq(t, "POST", `projects/${enc(t.project)}/pipeline`, { ref, variables }))),
      runForMr: async (m) => parsePipe(await get(req(t, "POST", `${mrPath(m.id)}/pipelines`))),
      cancel: async (id) => parsePipe(await get(req(t, "POST", `${pipePath(id)}/cancel`))),
      job: async (pipelineId, jobId, action) =>
        void (await get(req(t, "POST", `projects/${pipelineId.split(":")[0]}/jobs/${jobId}/${action}`))),
    },
    /** Changed files with their unified diff; `/changes` on GitLab before 15.7. Read only. */
    async diffs(id: string, page = 1): Promise<Raw[]> {
      try {
        return await get<Raw[]>(req(t, "GET", `${mrPath(id)}/diffs?per_page=100${page > 1 ? `&page=${page}` : ""}`));
      } catch (e) {
        if (page > 1) throw e; // `/changes` has no pages: it would repeat the first one
        return ((await get<Raw>(req(t, "GET", `${mrPath(id)}/changes`))).changes ?? []) as Raw[];
      }
    },
    commits: async (id: string) => get<Raw[]>(req(t, "GET", `${mrPath(id)}/commits?per_page=100`)),
    /** A job's log as the runner wrote it (plain text, not JSON). */
    trace: async (pipelineId: string, jobId: number) => run(req(t, "GET", `projects/${pipelineId.split(":")[0]}/jobs/${jobId}/trace`)),
    pipelineFull: async (id: string) => get<Raw>(req(t, "GET", pipePath(id))),
    verdicts: ["comment", "approve", "changes"],
    async update(m: Mr, e: MrEdit): Promise<Mr> {
      const fresh = parseMr(await get(req(t, "GET", mrPath(m.id))));
      if (m.updatedAt && fresh.updatedAt !== m.updatedAt) throw new MrConflict(fresh);
      const body: Raw = {};
      const title = e.title ?? fresh.title;
      if (e.title != null || e.draft != null) {
        const draft = e.draft ?? fresh.draft;
        body.title = draft ? `Draft: ${undraft(title)}` : undraft(title);
      }
      if (e.body != null) body.description = e.body;
      if (e.labels) body.labels = e.labels.join(",");
      if (e.target) body.target_branch = e.target;
      if (e.assignees) body.assignee_ids = await ids(e.assignees, fresh, m);
      if (e.reviewers) body.reviewer_ids = await ids(e.reviewers, fresh, m);
      if (!Object.keys(body).length) return fresh;
      return parseMr(await get(jsonReq(t, "PUT", mrPath(m.id), body)));
    },
    async lineComment(m: Mr, at: LineAt, body: string) {
      const refs: Raw = m.raw?.diff_refs ?? (await get<Raw>(req(t, "GET", mrPath(m.id)))).diff_refs ?? {};
      if (!refs.head_sha) throw new Error("this merge request has no diff yet");
      if (refs.head_sha !== m.sha) throw new Error(STALE_HEAD);
      const position: Raw = {
        position_type: "text",
        base_sha: refs.base_sha,
        start_sha: refs.start_sha,
        head_sha: refs.head_sha,
        old_path: at.oldPath ?? at.path,
        new_path: at.path,
      };
      if (at.newLine != null) position.new_line = at.newLine;
      if (at.oldLine != null) position.old_line = at.oldLine;
      await get(jsonReq(t, "POST", `${mrPath(m.id)}/discussions`, { body, position }));
    },
    async submitReview(m: Mr, verdict: Verdict, body: string) {
      if (verdict === "approve") await get(req(t, "POST", `${mrPath(m.id)}/approve`, { sha: m.sha }));
      if (verdict === "changes") {
        const project = String(m.raw?.references?.full ?? "").split("!")[0] ?? "";
        const iid = m.id.split(":")[1] ?? "";
        if (!/^[\w./-]+$/.test(project) || !/^\d+$/.test(iid)) throw new Error("cannot name this merge request");
        const v = await get<Raw>(graphql(t, `mutation { mergeRequestRequestChanges(input: { projectPath: ${JSON.stringify(project)}, iid: ${JSON.stringify(iid)} }) { errors } }`));
        const errors: string[] = v.data?.mergeRequestRequestChanges?.errors ?? [];
        if (v.errors?.length || errors.length) throw new Error(errors.join("; ") || String(v.errors?.[0]?.message ?? "request changes failed"));
      }
      if (body.trim()) await get(req(t, "POST", `${mrPath(m.id)}/notes`, { body }));
    },
    async branches(m: Mr, q: string) {
      const pid = m.id.split(":")[0];
      const list = await get<Raw[]>(req(t, "GET", `projects/${pid}/repository/branches?per_page=20${q ? `&search=${encodeURIComponent(q)}` : ""}`));
      return list.map((b) => String(b.name));
    },
  };
}
