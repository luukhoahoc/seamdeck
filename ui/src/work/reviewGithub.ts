/**
 * GitHub pull requests and Actions runs, in the shapes the GitLab client returns (review.ts), so
 * the list, board and drawers stay one code path. Merge sends the head sha the user saw; GitHub
 * answers 409 when the branch moved (BR-W05, AC-W04). No auto-merge, no cancel.
 */
import { ghNote as note, githubReq as req, jsonReq, type Thread } from "./issues";
import type { Approvals, Job, LineAt, Mr, MrEdit, Pipeline, PipelineRef, ReviewClient, Tone, Verdict } from "./review";
import { MrConflict, STALE_HEAD, pipeTone } from "./review";
import { graphql } from "./reactions";
import { type Run, type Target, members, parseJson } from "./transport";

type Raw = Record<string, any>; // tracker JSON

/** A run or job (status + conclusion) as a GitLab pipeline status, so tones and labels are shared. */
export function ghStatus(status: string | null | undefined, conclusion: string | null | undefined): string {
  if (status === "completed") {
    switch (conclusion) {
      case "success":
        return "success";
      case "failure":
      case "timed_out":
      case "startup_failure":
        return "failed";
      case "cancelled":
        return "canceled";
      case "action_required":
        return "manual";
      default:
        return "skipped"; // neutral, skipped, stale
    }
  }
  if (status === "in_progress") return "running";
  if (status === "waiting") return "waiting_for_resource";
  return "pending"; // queued, requested, pending
}

/** GitHub's mergeable_state as the GitLab detailed_merge_status the drawer understands. */
export function ghMergeStatus(pr: Raw): string {
  if (pr.merged_at || pr.merged) return "merged";
  if (pr.state !== "open") return "not_open";
  if (pr.draft) return "draft_status";
  switch (pr.mergeable_state) {
    case "clean":
    case "has_hooks":
    case "unstable": // only optional checks failed: GitHub still merges
      return "mergeable";
    case "dirty":
      return "conflict";
    case "behind":
      return "need_rebase";
    case "blocked":
      return "blocked_status";
    case "unknown":
      return "checking";
    default:
      return "unchecked"; // lists carry no merge state; the drawer reads it
  }
}

const seconds = (from?: string | null, to?: string | null) => {
  const a = Date.parse(from ?? ""),
    b = Date.parse(to ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
};

/** One status for several workflow runs of a commit: running first, then failed, then the rest. */
export function rollup(statuses: string[]): string {
  if (!statuses.length) return "";
  for (const s of ["running", "pending", "waiting_for_resource", "failed", "canceled", "manual"]) if (statuses.includes(s)) return s;
  return statuses.every((s) => s === "skipped") ? "skipped" : "success";
}

export function parseRun(run: Raw): Pipeline {
  const status = ghStatus(run.status, run.conclusion);
  const sha = String(run.head_sha ?? "");
  return {
    // GitLab-shaped extras the drawers read: name (title), duration, queued time.
    raw: {
      ...run,
      name: run.display_title || run.name,
      workflow: run.name,
      duration: run.status === "completed" ? seconds(run.run_started_at ?? run.created_at, run.updated_at) : null,
      queued_duration: seconds(run.created_at, run.run_started_at),
    },
    id: String(run.id),
    key: `#${run.run_number ?? run.id}`,
    status,
    tone: pipeTone(status),
    ref: run.head_branch ?? "",
    sha: sha.slice(0, 8),
    source: run.event ?? "",
    user: run.triggering_actor?.login ?? run.actor?.login ?? "",
    url: run.html_url ?? "",
    createdAt: run.created_at ?? "",
    updatedAt: run.updated_at ?? "",
  };
}

export function parsePr(repo: string, pr: Raw, pipeline: PipelineRef | null = null): Mr {
  const status = ghMergeStatus(pr);
  const state = pr.merged_at || pr.merged ? "merged" : pr.state === "open" ? "opened" : "closed";
  const login = (u: Raw | null | undefined) => (u ? { username: u.login, name: u.name ?? u.login, avatar_url: u.avatar_url } : null);
  return {
    // GitLab-shaped extras readMr uses (model.ts).
    raw: {
      ...pr,
      iid: pr.number,
      author: login(pr.user),
      reviewers: (pr.requested_reviewers ?? []).map(login),
      references: { full: `${repo}#${pr.number}` },
      user_notes_count: (pr.comments ?? 0) + (pr.review_comments ?? 0),
      changes_count: pr.changed_files != null ? String(pr.changed_files) : null,
    },
    id: String(pr.number),
    key: `#${pr.number}`,
    title: pr.title ?? "",
    body: pr.body ?? "",
    state,
    author: pr.user?.login ?? "",
    reviewers: (pr.requested_reviewers ?? []).map((u: Raw) => u.login),
    draft: !!pr.draft,
    conflicts: pr.mergeable_state === "dirty",
    status,
    tone: status === "merged" ? "ok" : (({ mergeable: "ok", conflict: "bad", need_rebase: "bad", blocked_status: "bad", checking: "idle", unchecked: "idle", draft_status: "idle", not_open: "idle" }) as Record<string, Tone>)[status] ?? "idle",
    source: pr.head?.ref ?? "",
    target: pr.base?.ref ?? "",
    sha: pr.head?.sha ?? "",
    labels: (pr.labels ?? []).map((l: Raw | string) => (typeof l === "string" ? l : l.name)),
    url: pr.html_url ?? "",
    createdAt: pr.created_at ?? "",
    updatedAt: pr.updated_at ?? "",
    pipeline,
  };
}

const parseJob = (j: Raw): Job => {
  const status = ghStatus(j.status, j.conclusion);
  return {
    id: j.id,
    name: j.name ?? "",
    stage: j.workflow_name ?? "",
    status,
    tone: pipeTone(status),
    duration: seconds(j.started_at, j.completed_at),
    url: j.html_url ?? "",
  };
};

/** A unified diff from GitHub's per-file `patch` (hunks only) in the GitLab diff-file shape. */
const parseFile = (f: Raw): Raw => ({
  old_path: f.previous_filename ?? f.filename,
  new_path: f.filename,
  diff: f.patch ?? "",
  new_file: f.status === "added",
  deleted_file: f.status === "removed",
  renamed_file: f.status === "renamed",
  too_large: !f.patch && (f.changes ?? 0) > 0,
});

/** Conversation, review summaries and line comments (grouped by the comment they answer). */
export function parseGhThreads(comments: Raw[], reviews: Raw[], lineComments: Raw[]): Thread[] {
  const out: Thread[] = [];
  for (const c of comments) out.push({ id: `c${c.id}`, notes: [note(c)], resolvable: false, resolved: false, file: null });
  for (const r of reviews) {
    const verdict = r.state === "APPROVED" ? "✅ " : r.state === "CHANGES_REQUESTED" ? "⛔ " : "";
    if (!r.body?.trim() && !verdict) continue;
    // The verdict mark is shown, not part of the body: editing sends the body alone.
    out.push({ id: `r${r.id}`, notes: [{ ...note(r, "review"), ...(verdict ? { verdict: verdict.trim() } : {}) }], resolvable: false, resolved: false, file: null });
  }
  const roots = new Map<number, Thread>();
  for (const c of [...lineComments].sort((a, b) => a.id - b.id)) {
    const root = roots.get(c.in_reply_to_id ?? -1);
    if (root) {
      root.notes.push(note(c, "line"));
      roots.set(c.id, root);
      continue;
    }
    const line = c.line ?? c.original_line;
    const side = c.side ?? "RIGHT";
    const th: Thread = {
      id: `l${c.id}`,
      notes: [note(c, "line")],
      resolvable: false,
      resolved: false,
      file: `${c.path}${line ? `:${line}` : ""}`,
      replyTo: String(c.id),
      pos: { path: c.path, ...(side === "LEFT" ? { oldLine: line ?? undefined } : { newLine: line ?? undefined }) },
    };
    roots.set(c.id, th);
    out.push(th);
  }
  return out.sort((a, b) => (a.notes[0]?.createdAt ?? "").localeCompare(b.notes[0]?.createdAt ?? ""));
}

export function githubReview(t: Target, run: Run): ReviewClient {
  const repo = t.project;
  const get = async <T = Raw>(r: ReturnType<typeof req>) => parseJson<T>(await run(r));
  let me: Promise<string> | null = null;
  const whoami = () => (me ??= get<Raw>(req(t, "GET", "user")).then((u) => String(u.login ?? "")));
  const pulls = (rest: string) => `repos/${repo}/pulls${rest}`;
  const runs = (rest: string) => `repos/${repo}/actions/runs${rest}`;
  // A pull request's checks: every workflow run of its head commit, as one "pipeline".
  const SHA = "sha:";
  const runsOf = async (sha: string) => (await get<Raw>(req(t, "GET", runs(`?head_sha=${sha}&per_page=30`)))).workflow_runs ?? [];
  const latestPerWorkflow = (list: Raw[]) => {
    const seen = new Map<string, Raw>();
    for (const r of list) if (!seen.has(String(r.workflow_id))) seen.set(String(r.workflow_id), r);
    return [...seen.values()];
  };

  /** The tracker pins line comments and reviews to a commit: refuse when the PR moved on. */
  const sameHead = async (m: Mr) => {
    const pr = await get<Raw>(req(t, "GET", pulls(`/${m.id}`)));
    if (pr.head?.sha && pr.head.sha !== m.sha) throw new Error(STALE_HEAD);
  };
  return {
    async mrs(): Promise<Mr[]> {
      const list = await get<Raw[]>(req(t, "GET", pulls("?state=open&per_page=100&sort=updated&direction=desc")));
      let keep = (_: Raw) => true;
      if (t.who === "mine" || t.who === "review") {
        const login = (await whoami()).toLowerCase();
        keep =
          t.who === "mine"
            ? (p) => String(p.user?.login ?? "").toLowerCase() === login
            : (p) => (p.requested_reviewers ?? []).some((u: Raw) => String(u.login).toLowerCase() === login);
      } else if (t.who === "team") {
        const team = new Set(members(t).map((u) => u.toLowerCase()));
        keep = (p) => team.has(String(p.user?.login ?? "").toLowerCase());
      }
      return list.filter(keep).map((p) => parsePr(repo, p));
    },
    async pipelines(): Promise<Pipeline[]> {
      const branch = t.branch ? `&branch=${encodeURIComponent(t.branch)}` : "";
      return ((await get<Raw>(req(t, "GET", runs(`?per_page=50${branch}`)))).workflow_runs ?? []).map(parseRun);
    },
    /** The PR with its merge state (lists have none) and the checks of its head commit. */
    async getMr(id: string) {
      const pr = await get<Raw>(req(t, "GET", pulls(`/${id}`)));
      let pipeline: PipelineRef | null = null;
      try {
        const list = latestPerWorkflow(await runsOf(pr.head?.sha ?? ""));
        const status = rollup(list.map((r) => ghStatus(r.status, r.conclusion)));
        if (status) pipeline = { id: `${SHA}${pr.head.sha}`, status, tone: pipeTone(status), url: `${pr.html_url}/checks` };
      } catch {
        // Actions off or not visible: the PR still opens.
      }
      return parsePr(repo, pr, pipeline);
    },
    getPipeline: async (id: string) => parseRun(await get(req(t, "GET", runs(`/${id}`)))),
    pipelineFull: async (id: string) => parseRun(await get(req(t, "GET", runs(`/${id}`)))).raw ?? {},
    async approvals(id: string): Promise<Approvals> {
      const [reviews, login, pr] = await Promise.all([
        get<Raw[]>(req(t, "GET", pulls(`/${id}/reviews?per_page=100`))),
        whoami(),
        get<Raw>(req(t, "GET", pulls(`/${id}`))),
      ]);
      // A reviewer's last verdict counts; comments do not change it.
      const last = new Map<string, string>();
      for (const r of reviews) if (r.state !== "COMMENTED" && r.user?.login) last.set(r.user.login, r.state);
      const by = [...last].filter(([, s]) => s === "APPROVED").map(([u]) => u);
      return {
        by,
        left: 0, // branch protection needs admin rights to read
        mine: last.get(login) === "APPROVED",
        can: pr.state === "open" && String(pr.user?.login) !== login,
        own: String(pr.user?.login) === login, // GitHub refuses approve and request changes on your own PR
        revocable: false, // GitHub has no "unapprove"; dismissing needs admin rights
      };
    },
    approve: async (m: Mr) => void (await get(req(t, "POST", pulls(`/${m.id}/reviews`), { event: "APPROVE", commit_id: m.sha }))),
    unapprove: async () => {
      throw new Error("GitHub cannot take an approval back; a repository admin can dismiss the review.");
    },
    /** Pinned to the sha shown; the first merge method the repository allows. Never auto-merge (BR-W05). */
    async merge(m: Mr) {
      let method = "merge";
      try {
        const r = await get<Raw>(req(t, "GET", `repos/${repo}`));
        method = r.allow_merge_commit !== false ? "merge" : r.allow_squash_merge !== false ? "squash" : "rebase";
      } catch {
        // keep "merge"; GitHub says so if the repository refuses it
      }
      await get(req(t, "PUT", pulls(`/${m.id}/merge`), { sha: m.sha, merge_method: method }));
      return m;
    },
    comment: async (m: Mr, body: string) => void (await get(req(t, "POST", `repos/${repo}/issues/${m.id}/comments`, { body }))),
    verdicts: ["comment", "approve", "changes"],
    async update(m: Mr, e: MrEdit): Promise<Mr> {
      const fresh = parsePr(repo, await get(req(t, "GET", pulls(`/${m.id}`))), m.pipeline);
      if (m.updatedAt && fresh.updatedAt !== m.updatedAt) throw new MrConflict(fresh);
      const raw: Raw = fresh.raw ?? {};
      const patch: Raw = {};
      if (e.title != null) patch.title = e.title;
      if (e.body != null) patch.body = e.body;
      if (e.target) patch.base = e.target;
      if (Object.keys(patch).length) await get(jsonReq(t, "PATCH", pulls(`/${m.id}`), patch));
      if (e.labels) await get(jsonReq(t, "PUT", `repos/${repo}/issues/${m.id}/labels`, { labels: e.labels }));
      const diff = (now: string[], want: string[]) => ({ add: want.filter((x) => !now.includes(x)), drop: now.filter((x) => !want.includes(x)) });
      if (e.assignees) {
        const d = diff(((raw.assignees as Raw[]) ?? []).map((a) => String(a.login)), e.assignees);
        if (d.add.length) await get(jsonReq(t, "POST", `repos/${repo}/issues/${m.id}/assignees`, { assignees: d.add }));
        if (d.drop.length) await get(jsonReq(t, "DELETE", `repos/${repo}/issues/${m.id}/assignees`, { assignees: d.drop }));
      }
      if (e.reviewers) {
        const d = diff(((raw.requested_reviewers as Raw[]) ?? []).map((a) => String(a.login)), e.reviewers);
        if (d.add.length) await get(jsonReq(t, "POST", pulls(`/${m.id}/requested_reviewers`), { reviewers: d.add }));
        if (d.drop.length) await get(jsonReq(t, "DELETE", pulls(`/${m.id}/requested_reviewers`), { reviewers: d.drop }));
      }
      if (e.draft != null && e.draft !== fresh.draft) {
        const node = String(raw.node_id ?? "");
        if (!/^[\w-]+$/.test(node)) throw new Error("cannot name this pull request");
        const mu = e.draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
        const v = await get<Raw>(graphql(t, `mutation { ${mu}(input: { pullRequestId: ${JSON.stringify(node)} }) { pullRequest { isDraft } } }`));
        if (v.errors?.length) throw new Error(String(v.errors[0]?.message));
      }
      return parsePr(repo, await get(req(t, "GET", pulls(`/${m.id}`))), m.pipeline);
    },
    async lineComment(m: Mr, at: LineAt, body: string) {
      const line = at.newLine ?? at.oldLine;
      if (line == null) throw new Error("no line to comment on");
      await sameHead(m);
      await get(jsonReq(t, "POST", pulls(`/${m.id}/comments`), { body, commit_id: m.sha, path: at.path, line, side: at.newLine != null ? "RIGHT" : "LEFT" }));
    },
    async submitReview(m: Mr, verdict: Verdict, body: string) {
      const event = verdict === "approve" ? "APPROVE" : verdict === "changes" ? "REQUEST_CHANGES" : "COMMENT";
      await sameHead(m);
      await get(jsonReq(t, "POST", pulls(`/${m.id}/reviews`), { event, commit_id: m.sha, ...(body.trim() ? { body } : {}) }));
    },
    async branches(_m: Mr, q: string) {
      const list = await get<Raw[]>(req(t, "GET", `repos/${repo}/branches?per_page=100`));
      const names = list.map((b) => String(b.name));
      return q ? names.filter((n) => n.toLowerCase().includes(q.toLowerCase())) : names.slice(0, 20);
    },
    async notes(id: string): Promise<Thread[]> {
      const [c, r, l] = await Promise.all([
        get<Raw[]>(req(t, "GET", `repos/${repo}/issues/${id}/comments?per_page=100`)),
        get<Raw[]>(req(t, "GET", pulls(`/${id}/reviews?per_page=100`))),
        get<Raw[]>(req(t, "GET", pulls(`/${id}/comments?per_page=100`))),
      ]);
      const threads = parseGhThreads(c, r, l);
      // Line threads resolve on GitHub through GraphQL: find each one's node by its root comment.
      const [owner, name] = repo.split("/");
      if (threads.some((x) => x.replyTo) && owner && name && /^[\w.-]+$/.test(owner) && /^[\w.-]+$/.test(name) && /^\d+$/.test(id)) {
        try {
          const q = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${id}) { reviewThreads(first: 100) { nodes { id isResolved comments(first: 1) { nodes { databaseId } } } } } } }`;
          const v = await get<Raw>(graphql(t, q));
          const byRoot = new Map<string, Raw>();
          for (const n of (v.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []) as Raw[]) {
            const root = n.comments?.nodes?.[0]?.databaseId;
            if (root != null) byRoot.set(String(root), n);
          }
          for (const th of threads) {
            const n = th.replyTo ? byRoot.get(th.replyTo) : undefined;
            if (n) Object.assign(th, { resolvable: true, resolved: !!n.isResolved, node: String(n.id) });
          }
        } catch {
          // Threads still show; only resolving is unavailable.
        }
      }
      return threads;
    },
    async jobs(id: string): Promise<Job[]> {
      const ids = id.startsWith(SHA) ? latestPerWorkflow(await runsOf(id.slice(SHA.length))).map((r) => String(r.id)) : [id];
      const lists = await Promise.all(ids.map((r) => get<Raw>(req(t, "GET", runs(`/${r}/jobs?per_page=100`)))));
      return lists.flatMap((l) => (l.jobs ?? []).map(parseJob));
    },
    /** Re-runs the failed jobs (or the whole run when none failed). */
    async retry(id: string) {
      const ids = id.startsWith(SHA) ? latestPerWorkflow(await runsOf(id.slice(SHA.length))) : [await get<Raw>(req(t, "GET", runs(`/${id}`)))];
      for (const r of ids) {
        const failed = ghStatus(r.status, r.conclusion) === "failed";
        if (id.startsWith(SHA) && !failed) continue;
        await run(req(t, "POST", runs(`/${r.id}/${failed ? "rerun-failed-jobs" : "rerun"}`)));
      }
      const first = ids[0];
      return parseRun(first ? await get(req(t, "GET", runs(`/${first.id}`))) : {});
    },
    diffs: async (id: string, page = 1) => (await get<Raw[]>(req(t, "GET", pulls(`/${id}/files?per_page=100${page > 1 ? `&page=${page}` : ""}`)))).map(parseFile),
    commits: async (id: string) =>
      (await get<Raw[]>(req(t, "GET", pulls(`/${id}/commits?per_page=100`)))).map((c) => ({
        id: c.sha,
        short_id: String(c.sha ?? "").slice(0, 8),
        title: String(c.commit?.message ?? "").split("\n")[0],
        author_name: c.commit?.author?.name ?? c.author?.login ?? "",
        authored_date: c.commit?.author?.date ?? "",
        web_url: c.html_url ?? "",
      })),
    /**
     * A job's log. GitHub redirects to storage: the CLI follows it, a token connection cannot (core
     * never follows redirects with a token). Logs carry colour escapes, which gh only passes on
     * request; gh before 2.70 has no such flag and no such check.
     */
    async trace(_pipelineId: string, jobId: number) {
      const r = req(t, "GET", `repos/${repo}/actions/jobs/${jobId}/logs`);
      if (r.kind !== "cli") return run(r);
      try {
        return await run({ ...r, args: [...r.args, "--allow-escape-sequences"] });
      } catch (e) {
        if (!/unknown flag/i.test(String(e))) throw e;
        return run(r);
      }
    },
  };
}
