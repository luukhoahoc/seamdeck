/**
 * Issue trackers (GitLab, GitHub, Linear) behind one Ticket shape. Pure: each adapter turns an
 * intent into requests and parses replies; the transport is injected (`Run`), so tests use a fake.
 * Ported from the omp fork's work-adapters.js.
 */
import { type Req, type Run, type Target, members, origin, parseJson } from "./transport";

export const OPEN = "Open";
export const CLOSED = "Closed";

export interface Ticket {
  /** GitLab group views: "<project_id>:<iid>". */
  id: string;
  /** "#12", "repo#12" (group views), "ENG-4" (Linear). */
  key: string;
  title: string;
  body: string;
  state: "open" | "closed";
  stateName: string;
  column: string;
  labels: string[];
  assignees: string[];
  author: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  dueDate: string | null;
  /** The tracker's own JSON, for display-only fields (milestone, priority, weight). */
  raw?: Record<string, any>;
}

export interface Edit {
  title?: string;
  body?: string;
  labels?: string[];
  state?: "open" | "closed";
  stateId?: string;
  /** Linear: label ids, resolved from `labels` by the client before the write. */
  labelIds?: string[];
}

export interface Note {
  id: string;
  author: string;
  name: string;
  body: string;
  createdAt: string;
  edited: boolean;
  /** What a reaction names (reactions.ts); none: the tracker takes no reaction here. */
  subject?: string;
  /** What the tracker calls it, for edit/delete/link (comments.ts): GitHub has three kinds. */
  kind?: "note" | "comment" | "line" | "review" | "linear" | "system";
  /** Its web URL when the tracker gives one (GitHub, Linear); else built from the item's. */
  url?: string;
  /** Linear: the author's id (names are not unique). */
  authorId?: string;
  /** GitHub review verdict shown before the body ("✅", "⛔"); not part of the body. */
  verdict?: string;
}

export interface Thread {
  id: string;
  notes: Note[];
  resolvable: boolean;
  resolved: boolean;
  /** "path:line" for a diff thread. */
  file: string | null;
  /** A reply goes here: GitLab discussion id, GitHub root line-comment id, Linear root comment id. */
  replyTo?: string;
  /** GitHub: the review thread's node id (resolve / unresolve). */
  node?: string;
  /** Diff position of a line thread: path, and the new or old line. */
  pos?: { path: string; newLine?: number; oldLine?: number };
}

/** A save refused because the ticket changed on the server since it was opened (BR-W06). */
export class ConflictError extends Error {
  constructor(readonly latest: Ticket) {
    super("changed on the server since it was opened");
    this.name = "ConflictError";
  }
}

export const columnsOf = (t: { columns: string }): string[] =>
  t.columns.split(",").map((s) => s.trim()).filter(Boolean);

/** Closed → Closed; else the first column label it carries in board order (BR-W07); else Open. */
export function columnFor(t: { columns: string }, state: string, labels: string[]): string {
  if (state === "closed") return CLOSED;
  return columnsOf(t).find((c) => labels.includes(c)) ?? OPEN;
}

/** Moving between label columns: drop every column label, add the target one. */
export function moveEdit(t: { columns: string }, ticket: Ticket, column: string): Edit {
  const cols = columnsOf(t);
  const kept = ticket.labels.filter((l) => !cols.includes(l));
  if (column === CLOSED) return { state: "closed" };
  return { state: "open", labels: column === OPEN ? kept : [...kept, column] };
}

type Raw = Record<string, any>; // tracker JSON, read field by field below

interface Platform {
  list(t: Target): Req[];
  get(t: Target, id: string): Req;
  save(t: Target, ticket: Ticket, edit: Edit): Req | null;
  comment(t: Target, ticket: Ticket, body: string): Req;
  discussions?(t: Target, ticket: Ticket): Req;
  /** The discussions reply as threads (default: GitLab's). */
  threads?(reply: unknown): Thread[];
  parse(t: Target, it: Raw): Ticket;
}

function cliArgs(host: string, method: string, path: string, fields?: Record<string, unknown>): string[] {
  const args = ["api"];
  if (host) args.push("--hostname", host);
  if (method !== "GET") args.push("-X", method);
  args.push(path);
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (Array.isArray(v)) {
      if (!v.length) args.push("-f", `${k}[]`);
      for (const x of v) args.push("-f", `${k}[]=${String(x)}`);
    } else args.push("-f", `${k}=${String(v)}`);
  }
  return args;
}

/** A JSON body through stdin (`--input -`) or HTTP: nested bodies (positions, review comments). */
export function jsonReq(t: Target, method: string, path: string, body: unknown): Req {
  const json = JSON.stringify(body);
  if (t.platform === "github") {
    if (t.via === "cli") return { kind: "cli", tool: "gh", args: ["api", "-X", method, path, "--input", "-"], stdin: json };
    return { kind: "http", url: `${origin(t.host, "api.github.com")}/${path}`, method, auth: "bearer", tokenEnv: t.tokenEnv, body: json };
  }
  if (t.via === "cli") return { kind: "cli", tool: "glab", args: ["api", ...(t.host ? ["--hostname", t.host] : []), "-X", method, path, "--input", "-"], stdin: json };
  return { kind: "http", url: `${origin(t.host, "gitlab.com")}/api/v4/${path}`, method, auth: "private-token", tokenEnv: t.tokenEnv, body: json };
}

// ── GitLab ───────────────────────────────────────────────────────────────
const isGroup = (t: Target) => t.scope === "group";

export function gitlabReq(t: Target, method: string, path: string, fields?: Record<string, unknown>): Req {
  if (t.via === "cli") return { kind: "cli", tool: "glab", args: cliArgs(t.host, method, path, fields) };
  return {
    kind: "http",
    url: `${origin(t.host, "gitlab.com")}/api/v4/${path}`,
    method,
    auth: "private-token",
    tokenEnv: t.tokenEnv,
    body: fields ? JSON.stringify(fields) : null,
  };
}

const glIssue = (t: Target, id: string, rest = "") => {
  const [pid, iid] = isGroup(t) ? id.split(":") : [encodeURIComponent(t.project), id];
  return `projects/${pid}/issues/${iid}${rest}`;
};
const glList = (t: Target, filter = "") =>
  `${isGroup(t) ? "groups" : "projects"}/${encodeURIComponent(t.project)}/issues?state=all&per_page=100&order_by=updated_at${filter}`;

const gitlab: Platform = {
  list(t) {
    if (t.who === "mine") return [gitlabReq(t, "GET", glList(t, "&scope=assigned_to_me"))];
    if (t.who === "team")
      return members(t).map((u) => gitlabReq(t, "GET", glList(t, `&scope=all&assignee_username=${encodeURIComponent(u)}`)));
    return [gitlabReq(t, "GET", glList(t))];
  },
  get: (t, id) => gitlabReq(t, "GET", glIssue(t, id)),
  save(t, ticket, e) {
    const f: Record<string, unknown> = {};
    if (e.title != null && e.title !== ticket.title) f.title = e.title;
    if (e.body != null && e.body !== ticket.body) f.description = e.body;
    if (e.labels) f.labels = e.labels.join(",");
    if (e.state && e.state !== ticket.state) f.state_event = e.state === "closed" ? "close" : "reopen";
    return Object.keys(f).length ? gitlabReq(t, "PUT", glIssue(t, ticket.id), f) : null;
  },
  comment: (t, ticket, body) => gitlabReq(t, "POST", glIssue(t, ticket.id, "/notes"), { body }),
  discussions: (t, ticket) => gitlabReq(t, "GET", glIssue(t, ticket.id, "/discussions?per_page=100")),
  parse(t, it) {
    const labels: string[] = it.labels ?? [];
    const state = it.state === "closed" ? "closed" : "open";
    const full: string = it.references?.full ?? "";
    return {
      id: isGroup(t) ? `${it.project_id}:${it.iid}` : String(it.iid),
      key: isGroup(t) && full ? (full.split("/").pop() ?? `#${it.iid}`) : `#${it.iid}`,
      title: it.title ?? "",
      body: it.description ?? "",
      state,
      stateName: state,
      column: columnFor(t, state, labels),
      labels,
      assignees: (it.assignees ?? []).map((a: Raw) => a.username),
      author: it.author?.username ?? "",
      url: it.web_url ?? "",
      createdAt: it.created_at ?? "",
      updatedAt: it.updated_at ?? "",
      closedAt: it.closed_at ?? null,
      dueDate: it.due_date ?? it.milestone?.due_date ?? null,
    };
  },
};

/** GitLab discussions → threads, oldest first; system notes stay, as read-only events. */
export function parseDiscussions(list: unknown): Thread[] {
  const out: Thread[] = [];
  for (const d of Array.isArray(list) ? (list as Raw[]) : []) {
    const all: Raw[] = d.notes ?? [];
    const notes = all.map((n) => ({
      id: String(n.id),
      author: n.author?.username ?? "",
      name: n.author?.name ?? "",
      body: n.body ?? "",
      createdAt: n.created_at ?? "",
      edited: !!n.updated_at && n.updated_at !== n.created_at,
      subject: `gid://gitlab/Note/${n.id}`,
      kind: (n.system ? "system" : "note") as "note" | "system",
    }));
    if (!notes.length) continue;
    const pos = all[0]?.position;
    const line = pos?.new_line ?? pos?.old_line;
    out.push({
      id: String(d.id),
      notes,
      resolvable: !!all[0]?.resolvable,
      resolved: all.every((n) => !n.resolvable || n.resolved),
      file: pos ? `${pos.new_path ?? pos.old_path}${line ? `:${line}` : ""}` : null,
      replyTo: String(d.id),
      ...(pos ? { pos: { path: pos.new_path ?? pos.old_path, newLine: pos.new_line ?? undefined, oldLine: pos.old_line ?? undefined } } : {}),
    });
  }
  return out.sort((a, b) => (a.notes[0]?.createdAt ?? "").localeCompare(b.notes[0]?.createdAt ?? ""));
}

// ── GitHub ───────────────────────────────────────────────────────────────
export function githubReq(t: Target, method: string, path: string, fields?: Record<string, unknown>): Req {
  if (t.via === "cli") return { kind: "cli", tool: "gh", args: cliArgs("", method, path, fields) };
  return {
    kind: "http",
    url: `${origin(t.host, "api.github.com")}/${path}`,
    method,
    auth: "bearer",
    tokenEnv: t.tokenEnv,
    body: fields ? JSON.stringify(fields) : null,
  };
}
const ghIssues = (t: Target, rest = "") => `repos/${t.project}/issues${rest}`;

/** GitHub's issue search in one repo: the list endpoint cannot filter by "me" without a username. */
const ghSearch = (t: Target, who: string) =>
  githubReq(t, "GET", `search/issues?q=${encodeURIComponent(`repo:${t.project} is:issue ${who}`)}&per_page=100&sort=updated`);

const github: Platform = {
  list(t) {
    if (t.who === "mine") return [ghSearch(t, "assignee:@me")];
    if (t.who === "team") return members(t).map((u) => ghSearch(t, `assignee:${u}`));
    return [githubReq(t, "GET", ghIssues(t, "?state=all&per_page=100&sort=updated"))];
  },
  get: (t, id) => githubReq(t, "GET", ghIssues(t, `/${id}`)),
  save(t, ticket, e) {
    const f: Record<string, unknown> = {};
    if (e.title != null && e.title !== ticket.title) f.title = e.title;
    if (e.body != null && e.body !== ticket.body) f.body = e.body;
    if (e.labels) f.labels = e.labels;
    if (e.state && e.state !== ticket.state) f.state = e.state;
    return Object.keys(f).length ? githubReq(t, "PATCH", ghIssues(t, `/${ticket.id}`), f) : null;
  },
  comment: (t, ticket, body) => githubReq(t, "POST", ghIssues(t, `/${ticket.id}/comments`), { body }),
  discussions: (t, ticket) => githubReq(t, "GET", ghIssues(t, `/${ticket.id}/comments?per_page=100`)),
  threads: (v) => (Array.isArray(v) ? (v as Raw[]) : []).map((c) => ({ id: `c${c.id}`, notes: [ghNote(c)], resolvable: false, resolved: false, file: null })),
  parse(t, it) {
    const labels: string[] = (it.labels ?? []).map((l: Raw | string) => (typeof l === "string" ? l : l.name));
    const state = it.state === "closed" ? "closed" : "open";
    return {
      id: String(it.number),
      key: `#${it.number}`,
      title: it.title ?? "",
      body: it.body ?? "",
      state,
      stateName: state,
      column: columnFor(t, state, labels),
      labels,
      assignees: (it.assignees ?? []).map((a: Raw) => a.login),
      author: it.user?.login ?? "",
      url: it.html_url ?? "",
      createdAt: it.created_at ?? "",
      updatedAt: it.updated_at ?? "",
      closedAt: it.closed_at ?? null,
      dueDate: it.milestone?.due_on ?? null,
    };
  },
};

/** A GitHub comment, review or line comment as a note. */
export function ghNote(c: Raw, kind: "comment" | "line" | "review" = "comment"): Note {
  return {
    id: String(c.id),
    author: c.user?.login ?? "",
    name: "",
    body: c.body ?? "",
    createdAt: c.created_at ?? c.submitted_at ?? "",
    edited: !!c.updated_at && !!c.created_at && c.updated_at !== c.created_at,
    subject: c.node_id ?? undefined,
    kind,
    url: c.html_url ?? undefined,
  };
}

/** Linear comments as threads: replies under the comment they answer. */
export function linearThreads(v: unknown): Thread[] {
  const nodes: Raw[] = (v as Raw)?.data?.issue?.comments?.nodes ?? [];
  const note = (c: Raw): Note => ({
    id: c.id,
    author: c.user?.displayName ?? c.user?.name ?? "",
    name: c.user?.name ?? "",
    body: c.body ?? "",
    createdAt: c.createdAt ?? "",
    edited: !!c.editedAt,
    subject: `comment:${c.id}`,
    kind: "linear",
    url: c.url ?? undefined,
    authorId: c.user?.id ?? undefined,
  });
  const byId = new Map<string, Thread>();
  const out: Thread[] = [];
  for (const c of [...nodes].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
    const parent = c.parent?.id ? byId.get(c.parent.id) : undefined;
    if (parent) {
      parent.notes.push(note(c));
      byId.set(c.id, parent);
      continue;
    }
    const th: Thread = { id: c.id, notes: [note(c)], resolvable: true, resolved: !!c.resolvedAt, file: null, replyTo: c.id };
    byId.set(c.id, th);
    out.push(th);
  }
  return out;
}

// ── Linear (GraphQL, token only) ─────────────────────────────────────────
const LINEAR_FIELDS =
  "id identifier title description url createdAt updatedAt dueDate completedAt state { id name type } labels { nodes { name } } assignee { name displayName } creator { name }";
const gql = (t: Target, query: string, variables: Record<string, unknown>): Req => ({
  kind: "http",
  url: "https://api.linear.app/graphql",
  method: "POST",
  auth: "plain",
  tokenEnv: t.tokenEnv,
  body: JSON.stringify({ query, variables }),
});

/** The issue filter of a Linear view: its team, then whose (members are display names). */
export function linearFilter(t: Target): Record<string, unknown> {
  const f: Record<string, unknown> = { team: { key: { eq: t.team } } };
  if (t.who === "mine") f.assignee = { isMe: { eq: true } };
  if (t.who === "team") f.assignee = { displayName: { in: members(t) } };
  return f;
}

const linear: Platform = {
  list: (t) => [
    gql(
      t,
      `query($team: String!, $filter: IssueFilter!) { issues(first: 100, orderBy: updatedAt, filter: $filter) { nodes { ${LINEAR_FIELDS} } }
       workflowStates(filter: { team: { key: { eq: $team } } }) { nodes { id name type position } } }`,
      { team: t.team, filter: linearFilter(t) },
    ),
  ],
  get: (t, id) => gql(t, `query($id: String!) { issue(id: $id) { ${LINEAR_FIELDS} } }`, { id }),
  save(t, ticket, e) {
    const input: Record<string, unknown> = {};
    if (e.title != null && e.title !== ticket.title) input.title = e.title;
    if (e.body != null && e.body !== ticket.body) input.description = e.body;
    if (e.stateId) input.stateId = e.stateId;
    if (e.labelIds) input.labelIds = e.labelIds;
    if (!Object.keys(input).length) return null;
    return gql(
      t,
      `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${LINEAR_FIELDS} } } }`,
      { id: ticket.id, input },
    );
  },
  comment: (t, ticket, body) =>
    gql(t, "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }", {
      input: { issueId: ticket.id, body },
    }),
  discussions: (t, ticket) =>
    gql(t, "query($id: String!) { issue(id: $id) { comments(first: 100) { nodes { id body url createdAt editedAt resolvedAt parent { id } user { id name displayName } } } } }", {
      id: ticket.id,
    }),
  threads: linearThreads,
  parse(_t, it) {
    const type = it.state?.type;
    const state = type === "completed" || type === "canceled" ? "closed" : "open";
    return {
      id: it.id,
      key: it.identifier,
      title: it.title ?? "",
      body: it.description ?? "",
      state,
      stateName: it.state?.name ?? "",
      column: it.state?.name ?? OPEN,
      labels: (it.labels?.nodes ?? []).map((l: Raw) => l.name),
      // displayName: the handle people pick from (extra.people) and assign by.
      assignees: it.assignee ? [it.assignee.displayName ?? it.assignee.name] : [],
      author: it.creator?.name ?? "",
      url: it.url ?? "",
      createdAt: it.createdAt ?? "",
      updatedAt: it.updatedAt ?? "",
      closedAt: it.completedAt ?? null,
      dueDate: it.dueDate ?? null,
    };
  },
};

const PLATFORMS: Record<Target["platform"], Platform> = { gitlab, github, linear };

/** One raw tracker issue as a Ticket, for lists read outside a view (today/inbox.ts). */
export const parseTicket = (t: Target, it: Raw): Ticket => ({ ...PLATFORMS[t.platform].parse(t, it), raw: it });

/** Linear: the signed-in user's open issues in every team. */
export const linearMine = (t: Target): Req =>
  gql(t, `query { viewer { assignedIssues(first: 100, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled"] } } }) { nodes { ${LINEAR_FIELDS} } } } }`, {});

export interface LinearState {
  id: string;
  name: string;
  type: string;
  position: number;
}

/** Bind a view to a transport: async methods returning Tickets. */
export function issueClient(t: Target, run: Run) {
  const p = PLATFORMS[t.platform];
  let states: LinearState[] = [];
  const one = (text: string): Ticket | null => {
    const v = parseJson<Raw>(text);
    const it = t.platform === "linear" ? (v.data?.issue ?? v.data?.issueUpdate?.issue) : v;
    return it ? { ...p.parse(t, it), raw: it } : null;
  };
  /** Names → ids among the team's labels and the workspace's (Linear writes labels by id). */
  const linearLabelIds = async (names: string[]): Promise<string[]> => {
    if (!names.length) return [];
    const v = parseJson<Raw>(
      await run(gql(t, "query($n: [String!]) { issueLabels(first: 250, filter: { name: { in: $n } }) { nodes { id name team { key } } } }", { n: names })),
    );
    const rows = (v.data?.issueLabels?.nodes ?? []) as Raw[];
    return names.map((n) => {
      const hit = rows.find((r) => r.name === n && r.team?.key === t.team) ?? rows.find((r) => r.name === n && !r.team);
      if (!hit) throw new Error(`no Linear label "${n}" in team ${t.team}`);
      return String(hit.id);
    });
  };
  const client = {
    hasNotes: !!p.discussions,
    canAssign: true,
    /** Linear takes one assignee. */
    maxAssignees: t.platform === "linear" ? 1 : Number.POSITIVE_INFINITY,
    /** Set the assignees (usernames / logins) after a re-read; a newer server copy wins. */
    async assign(ticket: Ticket, people: string[]): Promise<Ticket> {
      const fresh = await client.get(ticket.id);
      if (fresh && ticket.updatedAt && fresh.updatedAt !== ticket.updatedAt) throw new ConflictError(fresh);
      if (t.platform === "github") return one(await run(jsonReq(t, "PATCH", ghIssues(t, `/${ticket.id}`), { assignees: people }))) ?? ticket;
      if (t.platform === "linear") {
        if (people.length > 1) throw new Error("Linear takes one assignee");
        let assigneeId: string | null = null;
        if (people[0]) {
          const v = parseJson<Raw>(
            await run(gql(t, "query($n: String!) { users(filter: { displayName: { eq: $n } }) { nodes { id } } }", { n: people[0] })),
          );
          assigneeId = v.data?.users?.nodes?.[0]?.id ?? null;
          if (!assigneeId) throw new Error(`no Linear user "${people[0]}"`);
        }
        return (
          one(
            await run(
              gql(t, `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${LINEAR_FIELDS} } } }`, {
                id: ticket.id,
                input: { assigneeId },
              }),
            ),
          ) ?? ticket
        );
      }
      const ids: number[] = [];
      for (const name of people) {
        const found = parseJson<Raw[]>(await run(gitlabReq(t, "GET", `users?username=${encodeURIComponent(name)}`)));
        if (found[0]?.id == null) throw new Error(`no GitLab user "${name}"`);
        ids.push(Number(found[0].id));
      }
      // GitLab: 0 clears every assignee.
      return one(await run(jsonReq(t, "PUT", glIssue(t, ticket.id), { assignee_ids: ids.length ? ids : [0] }))) ?? ticket;
    },
    async list(): Promise<Ticket[]> {
      const replies = await Promise.all(p.list(t).map(async (r) => parseJson<Raw>(await run(r))));
      if (t.platform === "linear") {
        const v = replies[0] ?? {};
        states = [...((v.data?.workflowStates?.nodes ?? []) as LinearState[])].sort((a, b) => a.position - b.position);
        return ((v.data?.issues?.nodes ?? []) as Raw[]).map((it) => ({ ...p.parse(t, it), raw: it }));
      }
      const seen = new Map<string, Ticket>();
      for (const v of replies)
        // A list, or a search reply (`{ items }`, GitHub).
        for (const it of Array.isArray(v) ? (v as Raw[]) : Array.isArray(v.items) ? (v.items as Raw[]) : [])
          if (!it.pull_request) {
            const x = { ...p.parse(t, it), raw: it };
            seen.set(x.id, x);
          }
      return [...seen.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    /** Board columns in order: Linear's workflow states, else Open, the label columns, Closed. */
    columns(): string[] {
      return t.platform === "linear" ? states.map((s) => s.name) : [OPEN, ...columnsOf(t), CLOSED];
    },
    async get(id: string): Promise<Ticket | null> {
      return one(await run(p.get(t, id)));
    },
    /** Re-read first: if it changed since `ticket` was read, write nothing (BR-W06). */
    async save(ticket: Ticket, edit: Edit): Promise<Ticket> {
      const fresh = await client.get(ticket.id);
      if (fresh && ticket.updatedAt && fresh.updatedAt !== ticket.updatedAt) throw new ConflictError(fresh);
      if (t.platform === "linear" && edit.labels && edit.labels.join("\n") !== ticket.labels.join("\n"))
        edit = { ...edit, labelIds: await linearLabelIds(edit.labels) };
      const req = p.save(t, ticket, edit);
      if (!req) return ticket;
      return one(await run(req)) ?? (await client.get(ticket.id)) ?? ticket;
    },
    async move(ticket: Ticket, column: string): Promise<Ticket> {
      if (t.platform === "linear") {
        const st = states.find((s) => s.name === column);
        return st ? client.save(ticket, { stateId: st.id }) : ticket;
      }
      return client.save(ticket, moveEdit(t, ticket, column));
    },
    async comment(ticket: Ticket, body: string): Promise<void> {
      parseJson(await run(p.comment(t, ticket, body)));
    },
    async notes(ticket: Ticket): Promise<Thread[]> {
      if (!p.discussions) return [];
      return (p.threads ?? parseDiscussions)(parseJson(await run(p.discussions(t, ticket))));
    },
  };
  return client;
}

export type IssueClient = ReturnType<typeof issueClient>;

/** "repo#12: Title\nurl": the text "Add to chat" puts in the composer (never sent, BR-X04). */
export function chatDraft(x: { key: string; title: string; url: string }): string {
  const head = x.title ? `${x.key}: ${x.title}` : x.key;
  return x.url ? `${head}\n${x.url}` : head;
}
