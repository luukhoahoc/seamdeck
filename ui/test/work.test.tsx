import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App";
import { HostProvider } from "../src/host/context";
import { CoreError, type HostPort, type LegacyWork } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import { fileName } from "../src/kit/ImageViewer";
import { Markdown, MarkdownContext } from "../src/kit/Markdown";
import { resetLabelColors } from "../src/work/extra";
import { resetWorkCache } from "../src/work/load";
import { columnMeta } from "../src/work/board";
import { daysOf, spanOf } from "../src/work/gantt";
import { chatDraft } from "../src/work/issues";

// Fake data only: the repo is public, real trackers are checked by hand.
const conn: Connection = { id: "c1", name: "Example GitLab", platform: "gitlab", via: "cli", host: "gitlab.example.com", tokenEnv: "" };
const baseView = { connId: "c1", project: "acme/app", scope: "project", who: "all", members: "", columns: "Doing, Review", team: "", branch: "" } as const;
const issuesView: View = { ...baseView, id: "v1", name: "Board", kind: "issues" };
const mrsView: View = { ...baseView, id: "v2", name: "Merge requests", kind: "mrs" };
const groupView: View = { ...baseView, id: "v3", name: "Group board", kind: "issues", project: "acme", scope: "group" };

type Raw = Record<string, unknown>;

/** A fake core in front of a fake GitLab reached through `glab api` (work.cli). */
function fakeCore(opts: {
  write: boolean;
  views?: View[];
  connections?: Connection[];
  legacy?: LegacyWork;
  insight?: boolean;
  noTopic?: boolean;
  onList?: (path: string, mode: unknown, output: string) => unknown;
}) {
  const issue = {
    iid: 1,
    project_id: 7,
    title: "Fix login",
    description: "Steps:\n- open\n- <script>alert(1)</script>",
    state: "opened",
    labels: ["Doing", "bug"],
    assignees: [{ username: "an" }],
    author: { username: "binh" },
    web_url: "https://gitlab.example.com/acme/app/-/issues/1",
    created_at: "2026-12-01T03:00:00Z",
    updated_at: "2026-12-05T03:00:00Z",
    closed_at: null,
    due_date: null,
    references: { full: "acme/app#1" },
  };
  const mr = {
    iid: 5,
    project_id: 7,
    title: "Add cache",
    description: "",
    state: "opened",
    author: { username: "binh" },
    reviewers: [],
    draft: false,
    has_conflicts: false,
    detailed_merge_status: "mergeable",
    source_branch: "feat/cache",
    target_branch: "main",
    sha: "aaaaaaaa11111111",
    labels: [],
    web_url: "https://gitlab.example.com/acme/app/-/merge_requests/5",
    created_at: "2026-12-01T03:00:00Z",
    updated_at: "2026-12-05T03:00:00Z",
    references: { full: "acme/app!5" },
    head_pipeline: null,
  };
  const groupIssue = { ...issue, iid: 36, project_id: 9, references: { full: "acme/inv#36" } };
  const writes: Array<{ method: string; path: string; fields: Record<string, string> }> = [];
  const bodies: unknown[] = [];
  const calls: string[] = [];
  const paths: string[] = [];
  const saved: Array<Record<string, unknown>> = [];
  const coverage: Record<string, unknown>[] = [];
  const gates: Record<string, unknown>[] = [];
  const ships: Record<string, unknown>[] = [];
  const pipe = { id: 12, project_id: 7, status: "failed", ref: "main", sha: "cccccccc33333333", source: "push", user: { username: "binh" }, web_url: "https://gitlab.example.com/acme/app/-/pipelines/12", created_at: "2026-12-05T03:00:00Z", updated_at: "2026-12-05T03:10:00Z", duration: 125 };

  const gitlab = (args: string[]): unknown => {
    const i = args.indexOf("-X");
    const method = i >= 0 ? (args[i + 1] ?? "GET") : "GET";
    const path = args.find((a, j) => j > 0 && !a.startsWith("-") && args[j - 1] !== "-X" && args[j - 1] !== "--hostname" && args[j - 1] !== "-f") ?? "";
    const fields: Record<string, string> = {};
    args.forEach((a, j) => {
      if (args[j - 1] === "-f") {
        const [k, ...v] = a.split("=");
        fields[k ?? ""] = v.join("=");
      }
    });
    if (method !== "GET") writes.push({ method, path, fields });
    paths.push(path);
    if (path === "user") return { username: "an" };
    if (path.includes("/labels?")) return [{ name: "bug", color: "#d73a4a" }];
    if (path === "projects/7/merge_requests/5/diffs?per_page=100")
      return [{ old_path: "src/cache.ts", new_path: "src/cache.ts", diff: "@@ -1,2 +1,2 @@\n const a = 1;\n-const ttl = 10;\n+const ttl = 60;\n" }];
    if (path === "projects/7/merge_requests/5/commits?per_page=100")
      return [{ id: "aaaaaaaa11111111", short_id: "aaaaaaaa", title: "Cache the session", author_name: "Binh", authored_date: "2026-12-05T03:00:00Z", web_url: "" }];
    if (path.startsWith("projects/acme%2Fapp/pipelines?")) return [pipe];
    if (path === "projects/7/pipelines/12") return pipe;
    if (path === "projects/7/pipelines/12/jobs?per_page=100")
      return [
        { id: 31, name: "build", stage: "build", status: "success", duration: 40, web_url: "" },
        { id: 32, name: "unit", stage: "test", status: "failed", duration: 85, web_url: "" },
        { id: 33, name: "deploy", stage: "deploy", status: "manual", duration: null, web_url: "" },
      ];
    if (path === "projects/7/jobs/33/play") return { id: 33, status: "pending" };
    if (path === "projects/7/jobs/33/trace") return "";
    if (path === "projects/acme%2Fapp/pipeline") return { ...pipe, id: 13, status: "created" };
    if (path === "projects/7/jobs/32/trace") return "\u001b[32m$ pnpm test\u001b[0m\nFAIL src/cache.test.ts\nexpected 60, got 10";
    if (path.startsWith("groups/acme/issues")) return [groupIssue];
    if (path.startsWith("projects/acme%2Fapp/issues?")) return [issue];
    if (path === "projects/acme%2Fapp/issues/1") {
      if (method === "PUT") {
        if (fields.title) issue.title = fields.title;
        if (fields.labels != null) issue.labels = fields.labels.split(",").filter(Boolean);
        issue.updated_at = new Date().toISOString();
      }
      return issue;
    }
    if (path.endsWith("/discussions?per_page=100")) return [];
    if (path.startsWith("projects/acme%2Fapp/merge_requests?")) return [mr];
    if (path === "projects/7/merge_requests/5") return mr;
    if (path === "projects/7/merge_requests/5/approvals") return { approved_by: [], approvals_left: 0, user_has_approved: false, user_can_approve: true };
    if (path === "projects/7/merge_requests/5/merge") {
      // GitLab refuses a merge pinned to a sha that is no longer the head (AC-W04).
      if (fields.sha !== mr.sha) throw new CoreError(-32000, "Tracker", "glab: HTTP 409: SHA does not match HEAD of source branch");
      mr.state = "merged";
      return mr;
    }
    throw new CoreError(-32000, "Tracker", `no route ${method} ${path}`);
  };

  const host: HostPort = {
    id: "web",
    capabilities: { surfaces: ["page"], composer: "none" },
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push(method);
      const r = ((): unknown => {
        switch (method) {
          case "ping":
            return { version: "1.0.0", seamdeck: "0.1.0", host: "web", transport: "web", features: ["work"], capabilities: { write: opts.write, insightDelete: false } };
          case "work.config.get":
            return { connections: opts.connections ?? [conn], views: opts.views ?? [issuesView, mrsView], active: null, hosts: {} };
          case "work.config.import":
            return { imported: true, connections: 1, views: 1, notes: [] };
          case "work.cli": {
            if (params.tool !== "glab") throw new CoreError(-32602, "InvalidParams", "tool");
            if (typeof params.stdin === "string") bodies.push(JSON.parse(params.stdin));
            const out = gitlab(params.args as string[]);
            const output = typeof out === "string" ? out : JSON.stringify(out);
            const path = paths.at(-1) ?? "";
            if (opts.onList && /\/(issues|merge_requests|pipelines)\?/.test(path))
              return opts.onList(path, params.listCache, output);
            return { output };
          }
          case "insight.forRef": {
            const check = { id: "CHK-CA-01", text: "TTL is 60 s", layer: "be", how: "unit test", status: "not_verified", evidence: [], covers: ["src/auth/**"] };
            const insight = { version: 1, topic: "CA", refs: ["app!5"], brief: { goal: "Cache sessions" }, checks: [check], open_items: [], decisions: [] };
            const topics = params.ref === "app!5" && !opts.noTopic ? [{ file: "cache/insight.json", dir: "cache", insight, warnings: [], diagrams: [], diagramsOmitted: 0 }] : [];
            return { ref: params.ref, topics };
          }
          case "insight.gate":
            gates.push(params);
            if (!params.topic) return { ok: false, topic: null, reason: "no topic names app!5", candidates: [] };
            return {
              ok: false,
              mode: "full",
              topic: "CA",
              file: "docs/insights/cache/insight.json",
              changed: 1,
              base: params.base ?? null,
              merge_base: null,
              head: null,
              checks: { pass: 0, fail: 0, not_verified: 1, touched: [], stale: [] },
              violations: [{ rule: "diff.uncovered", message: "1 changed file no check covers", fix: "add covers to a check", ids: [], files: params.files }],
              warnings: [{ rule: "check.unverified", message: "CHK-CA-01 is not verified", fix: "run it and record evidence", ids: ["CHK-CA-01"] }],
            };
          case "insight.shipPrompt":
            ships.push(params);
            return { text: `Ship ${params.ref}`, topic: null };
          case "insight.export":
            return { text: "| id | status |" };
          case "insight.coverage":
            coverage.push(params);
            return { topics: ["CA"], known: true, files: 1, uncovered: params.files, covered: [] };
          case "work.config.set":
            if (params.dryRun) return { problems: [] };
            saved.push(params);
            return { saved: true };
          default:
            throw new CoreError(-32601, "MethodNotFound", method);
        }
      })();
      return r as T;
    },
    openUrl: () => undefined,
    project: () => (opts.insight ? "/repo" : null),
    locale: () => "en",
    ...(opts.legacy ? { legacyWork: async () => opts.legacy ?? null } : {}),
  };
  return { host, issue, mr, writes, bodies, calls, paths, saved, coverage, gates, ships };
}

function renderApp(host: HostPort, hash: string) {
  window.location.hash = hash;
  return render(
    <HostProvider host={host}>
      <I18nProvider locale="en">
        <App />
      </I18nProvider>
    </HostProvider>,
  );
}

beforeEach(() => {
  window.location.hash = "";
  resetWorkCache();
  resetLabelColors();
});
afterEach(cleanup);

describe("timeline and board maths", () => {
  it("AC-W08: no due date, opened 01/12, closed 02/12 → a 3-day bar", () => {
    const s = spanOf({ createdAt: "2026-12-01T02:00:00", updatedAt: "2026-12-02T09:00:00", closedAt: "2026-12-02T09:00:00", dueDate: null });
    expect(daysOf(s)).toBe(3);
    expect(s.hasDue).toBe(false);
  });

  it("BR-W08: a due date anchors the end of the bar", () => {
    const s = spanOf({ createdAt: "2026-12-01T00:00:00", updatedAt: "2026-12-02T00:00:00", closedAt: null, dueDate: "2026-12-20" });
    expect(s.end.toISOString().slice(0, 10)).toBe("2026-12-20");
  });

  it("column names lose their STATUS prefix and pick a tone", () => {
    expect(columnMeta("STATUS - ON HOLD")).toEqual({ label: "On Hold", tone: "blocked" });
    expect(columnMeta("STATUS::Doing")).toEqual({ label: "Doing", tone: "active" });
    expect(columnMeta("Closed").tone).toBe("done");
  });

  it("BR-X04: the chat draft is text only", () => {
    expect(chatDraft({ key: "#1", title: "Fix login", url: "https://x.example/1" })).toBe("#1: Fix login\nhttps://x.example/1");
  });
});

describe("tracker markdown", () => {
  it("never injects HTML and keeps only http(s) links live", () => {
    const { container } = render(<Markdown text={"<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [ok](https://example.com)"} onLink={() => undefined} />);
    // Like GitLab: a script, a frame or an event handler is dropped, never run.
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).not.toContain("alert(1)</");
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/");
    const evil = render(<Markdown text={'<img src=x onerror="alert(1)"><iframe src="https://e.com"></iframe><a href="https://e.com" onclick="x()">e</a>'} onLink={() => undefined} />).container;
    expect(evil.querySelector("iframe")).toBeNull();
    expect(evil.innerHTML).not.toMatch(/onerror|onclick/);
  });

  it("renders GitLab markdown: headings, tables, task lists, details, refs, mentions", () => {
    const md = "## Steps\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n<details><summary>Logs</summary>\n\nhidden\n\n</details>\n\nSee #12 and !34, ping @an";
    const opened: string[] = [];
    const { container } = render(<Markdown text={md} base="https://gitlab.example.com/acme/app/-/issues/1" onLink={(u) => opened.push(u)} />);
    expect(container.querySelector("h2")?.textContent).toBe("Steps");
    expect(container.querySelectorAll("td")).toHaveLength(2);
    expect(container.querySelector("td.sd-md-center")).toBeTruthy();
    expect(container.querySelectorAll("li.sd-md-task input[type=checkbox]")).toHaveLength(2);
    expect(container.querySelector("details summary")?.textContent).toBe("Logs");
    const refs = [...container.querySelectorAll("a.sd-md-ref")].map((a) => a.getAttribute("href"));
    expect(refs).toEqual(["https://gitlab.example.com/acme/app/-/issues/12", "https://gitlab.example.com/acme/app/-/merge_requests/34"]);
    expect(container.querySelector(".sd-md-mention")?.textContent).toBe("@an");
  });

  it("shows an upload through core with the connection's auth, other images as links", async () => {
    const asked: string[] = [];
    const loadImage = async (src: string) => {
      asked.push(src);
      return src.startsWith("/uploads/") ? "data:image/png;base64,iVBORw0KGgo=" : null;
    };
    const { container } = render(
      <MarkdownContext.Provider value={{ loadImage }}>
        <Markdown text={"![shot](/uploads/0123456789abcdef0123456789abcdef/a.png) ![ext](https://cdn.example.com/x.png)"} base="https://gitlab.example.com/acme/app/-/merge_requests/5" onLink={() => undefined} />
      </MarkdownContext.Provider>,
    );
    await waitFor(() => expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo="));
    expect(container.querySelector("a.sd-md-img")?.getAttribute("href")).toBe("https://gitlab.example.com/acme/app/uploads/0123456789abcdef0123456789abcdef/a.png");
    expect(container.querySelector("a.sd-md-imglink")?.getAttribute("href")).toBe("https://cdn.example.com/x.png");
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(asked).toHaveLength(2);
  });

  it("a click on an image opens it in the plugin's viewer, with notes, copy and download, not a browser tab", async () => {
    const opened: string[] = [];
    const loadImage = async () => "data:image/png;base64,iVBORw0KGgo=";
    render(
      <I18nProvider locale="en">
        <MarkdownContext.Provider value={{ loadImage }}>
          <Markdown text={"![login error](/uploads/0123456789abcdef0123456789abcdef/err.png)"} base="https://gitlab.example.com/acme/app/-/issues/5" onLink={(u) => opened.push(u)} />
        </MarkdownContext.Provider>
      </I18nProvider>,
    );
    // the skeleton shares the name; wait for the real image
    await waitFor(() => expect(document.querySelector("a.sd-md-img img")).toBeTruthy());
    fireEvent.click(document.querySelector("a.sd-md-img img")!);
    const viewer = await screen.findByRole("dialog", { name: /login error/ });
    expect(opened).toEqual([]);
    for (const name of ["Pen", "Arrow", "Box", "Highlight", "Text", "Undo", "Copy", "Download"]) expect(within(viewer).getByRole("button", { name })).toBeTruthy();
    fireEvent.click(within(viewer).getByRole("button", { name: "Box" }));
    expect(within(viewer).getByRole("button", { name: "Box" }).getAttribute("aria-pressed")).toBe("true");
    // the original is still one click away, on purpose
    fireEvent.click(within(viewer).getByRole("button", { name: "Open the original in the browser" }));
    expect(opened).toEqual(["https://gitlab.example.com/acme/app/uploads/0123456789abcdef0123456789abcdef/err.png"]);
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names a downloaded image after the upload, marking an annotated one", () => {
    expect(fileName("https://g.example.com/a/uploads/0123/Screenshot%202026.png", "x", false)).toBe("Screenshot-2026.png");
    expect(fileName(null, "lỗi đăng nhập", true)).toBe("lỗi-đăng-nhập-annotated.png");
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("Work list cache", () => {
  it("shows a list when any team reply is stale, refreshes once, and forces manual refresh", async () => {
    const view = { ...issuesView, who: "team", members: "an,binh" };
    const modes: unknown[] = [];
    const refresh = deferred<void>();
    const { host } = fakeCore({ write: false, views: [view], onList: async (path, mode, output) => {
      modes.push(mode);
      if (mode === "prefer") return { output, stale: path.endsWith("=an") || undefined };
      await refresh.promise;
      return { output: output.replace("Fix login", "Fix login (fresh)") };
    } });
    renderApp(host, "#/v/v1");
    expect(await screen.findByRole("button", { name: /Fix login/ })).toBeTruthy();
    expect(modes).toEqual(["prefer", "prefer", "refresh", "refresh"]);
    await act(async () => refresh.resolve());
    await screen.findByRole("button", { name: /Fix login \(fresh\)/ });
    expect(modes).toEqual(["prefer", "prefer", "refresh", "refresh"]);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(modes).toEqual(["prefer", "prefer", "refresh", "refresh", "refresh", "refresh"]));
  });

  it("replaces stale MR and pipeline badges after showing them first", async () => {
    const modes: unknown[] = [];
    const mrRefresh = deferred<void>();
    const pipeRefresh = deferred<void>();
    const pipes: View = { ...baseView, id: "v4", name: "Pipes", kind: "pipelines" };
    const { host } = fakeCore({ write: false, views: [issuesView, mrsView, pipes], onList: async (path, mode, output) => {
      modes.push(mode);
      if (path.includes("/issues?")) return { output };
      if (mode === "prefer") return { output, stale: true };
      if (path.includes("/merge_requests?")) {
        await mrRefresh.promise;
        return { output: "[]" };
      }
      await pipeRefresh.promise;
      return { output: output.replace('"failed"', '"success"') };
    } });
    renderApp(host, "#/v/v1");
    const mrs = within(await screen.findByRole("link", { name: /Merge requests/ }));
    expect(await mrs.findByText("1")).toBeTruthy();
    await act(async () => mrRefresh.resolve());
    expect(mrs.getByText("0")).toBeTruthy();
    const pipelines = within(screen.getByRole("link", { name: /Pipes/ }));
    expect(await pipelines.findByLabelText("failed")).toBeTruthy();
    await act(async () => pipeRefresh.resolve());
    expect(pipelines.getByLabelText("success")).toBeTruthy();
    expect(modes).toEqual(["prefer", "prefer", "refresh", "prefer", "refresh"]);
  });

  it("force-refreshes stale memory on navigation and ignores the old sidebar refresh", async () => {
    const mrModes: unknown[] = [];
    const older = deferred<void>();
    const { host } = fakeCore({ write: false, onList: async (path, mode, output) => {
      if (!path.includes("/merge_requests?")) return { output };
      mrModes.push(mode);
      if (mode === "prefer") return { output, stale: true };
      if (mrModes.length === 2) {
        await older.promise;
        return { output: "[]" };
      }
      return { output: output.replace("Add cache", "Updated MR") };
    } });
    renderApp(host, "#/v/v1");
    const mrs = await screen.findByRole("link", { name: /Merge requests/ });
    await within(mrs).findByText("1");
    await act(async () => { window.location.hash = "#/v/v2"; });
    await screen.findByRole("button", { name: /Updated MR/ });
    await act(async () => older.resolve());
    expect(within(mrs).getByText("1")).toBeTruthy();
    expect(mrModes).toEqual(["prefer", "refresh", "refresh"]);
  });

  it("keeps a moved row through a pending refresh and revalidates it on revisit", async () => {
    const modes: unknown[] = [];
    const older = deferred<void>();
    const revisit = deferred<void>();
    const { host } = fakeCore({ write: true, views: [issuesView], onList: async (_path, mode, output) => {
      modes.push(mode);
      if (modes.length === 2) await older.promise;
      if (modes.length === 3) await revisit.promise;
      return { output };
    } });
    renderApp(host, "#/v/v1");
    const card = await screen.findByRole("button", { name: /Fix login/ });
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(modes).toEqual(["prefer", "refresh"]);
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    const reviewCard = () => within(screen.getByRole("region", { name: "Review" })).getByRole("button", { name: /Fix login/ });
    await screen.findByText("#1 moved to Review");
    expect(reviewCard()).toBeTruthy();
    await act(async () => older.resolve());
    expect(reviewCard()).toBeTruthy();
    await act(async () => { window.location.hash = "#/settings"; });
    await screen.findByRole("heading", { name: "Settings" });
    await act(async () => { window.location.hash = "#/v/v1"; });
    expect(reviewCard()).toBeTruthy();
    expect(modes).toEqual(["prefer", "refresh", "refresh"]);
    await act(async () => revisit.resolve());
  });

  it("uses refresh for retry and poll instead of returning to prefer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const modes: unknown[] = [];
      const { host } = fakeCore({ write: false, views: [issuesView], onList: (_path, mode, output) => {
        modes.push(mode);
        if (mode === "prefer") throw new Error("Tracker unavailable");
        return { output };
      } });
      renderApp(host, "#/v/v1");
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      await screen.findByRole("button", { name: /Fix login/ });
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(modes).toEqual(["prefer", "refresh", "refresh"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends list hints over HTTP but keeps Linear moves on uncached workflow state IDs", async () => {
    const linear: Connection = { ...conn, platform: "linear", via: "token", tokenEnv: "LINEAR_TOKEN" };
    const view = { ...issuesView, team: "ENG" };
    const { host } = fakeCore({ write: true, connections: [linear], views: [view] });
    const invoke = host.invoke.bind(host);
    const issue = { id: "i1", identifier: "ENG-1", title: "Linear title", state: { id: "s1", name: "Doing", type: "started" } };
    const modes: unknown[] = [];
    const writes: Array<{ stateId: string }> = [];
    host.invoke = async <T,>(method: string, params: Raw = {}): Promise<T> => {
      if (method !== "work.http") return invoke<T>(method, params);
      const { query, variables } = JSON.parse(String(params.body));
      if (query.includes("workflowStates")) {
        modes.push(params.listCache);
        const nodes = [{ ...issue.state, position: 1 }, { id: "s2", name: "Review", type: "started", position: 2 }];
        return { output: JSON.stringify({ data: { issues: { nodes: [issue] }, workflowStates: { nodes } } }), stale: params.listCache === "prefer" || undefined } as T;
      }
      expect(params).not.toHaveProperty("listCache");
      if (query.includes("issueUpdate")) {
        writes.push(variables.input);
        return { output: JSON.stringify({ data: { issueUpdate: { issue: { ...issue, state: { id: "s2", name: "Review", type: "started" } } } } }) } as T;
      }
      return { output: JSON.stringify({ data: { issue, viewer: { name: "An" } } }) } as T;
    };
    renderApp(host, "#/v/v1");
    const card = await screen.findByRole("button", { name: /Linear title/ });
    expect(modes).toEqual(["prefer", "refresh"]);
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(writes).toEqual([{ stateId: "s2" }]));
  });
});

describe("Work view", () => {
  it("AC-W02: read-only shows the board but no move, edit, comment or merge control", async () => {
    const { host, writes } = fakeCore({ write: false });
    renderApp(host, "#/v/v1");
    const card = await screen.findByRole("button", { name: /Fix login/ });
    expect(card.getAttribute("draggable")).toBe("false");
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    fireEvent.click(card);
    const drawer = await screen.findByRole("complementary", { name: "#1" });
    expect(within(drawer).queryByRole("button", { name: /Save/ })).toBeNull();
    expect(within(drawer).queryByRole("button", { name: /Close issue/ })).toBeNull();
    expect(within(drawer).queryByRole("textbox", { name: "Comment" })).toBeNull();
    expect(within(drawer).getByText(/Read-only here/)).toBeTruthy();
    expect(writes).toHaveLength(0);

    act(() => {
      window.location.hash = "#/v/v2";
    });
    fireEvent.click(await screen.findByRole("button", { name: /Add cache/ }));
    const mrDrawer = await screen.findByRole("complementary", { name: "app!5" });
    expect(within(mrDrawer).queryByRole("button", { name: /Merge/ })).toBeNull();
    expect(within(mrDrawer).queryByRole("button", { name: /Approve/ })).toBeNull();
  });

  it("closes the merge request editor when scrollIntoView returns a Promise", async () => {
    Element.prototype.scrollIntoView = vi.fn(() => Promise.resolve()) as unknown as typeof Element.prototype.scrollIntoView;
    const { host } = fakeCore({ write: true });
    renderApp(host, "#/v/v2");
    fireEvent.click(await screen.findByRole("button", { name: /Add cache/ }));
    const drawer = await screen.findByRole("complementary", { name: "app!5" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Cancel" }));
    // A crash replaces the page, so the drawer would no longer be in the document.
    expect(drawer.isConnected).toBe(true);
    expect(within(drawer).getByRole("heading", { name: "Add cache" })).toBeTruthy();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("moves a card with Alt+→ when the host may write", async () => {
    const { host, writes } = fakeCore({ write: true });
    renderApp(host, "#/v/v1");
    const card = await screen.findByRole("button", { name: /Fix login/ });
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.fields.labels).toBe("bug,Review");
    expect(await screen.findByText("#1 moved to Review")).toBeTruthy();
  });

  it("AC-W05: a ticket changed on the server is not overwritten; Load latest shows the new copy", async () => {
    const { host, issue, writes } = fakeCore({ write: true });
    renderApp(host, "#/v/v1?open=1");
    const drawer = await screen.findByRole("complementary", { name: "#1" });
    const title = within(drawer).getByRole("textbox", { name: "Name" });
    fireEvent.change(title, { target: { value: "Fix login on Safari" } });
    // someone else edits it meanwhile
    issue.title = "Fix login (server)";
    issue.updated_at = "2026-12-06T00:00:00Z";
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    const load = await within(drawer).findByRole("button", { name: "Load latest" });
    expect(writes).toHaveLength(0);
    fireEvent.click(load);
    expect((within(drawer).getByRole("textbox", { name: "Name" }) as HTMLTextAreaElement).value).toBe("Fix login (server)");
  });

  it("AC-W04: merge sends the sha on screen; a newer push makes GitLab refuse and nothing merges", async () => {
    const { host, mr, writes } = fakeCore({ write: true });
    renderApp(host, "#/v/v2?open=7%3A5");
    const drawer = await screen.findByRole("complementary", { name: "app!5" });
    mr.sha = "bbbbbbbb22222222"; // pushed after the drawer opened
    fireEvent.click(within(drawer).getByRole("button", { name: /Merge/ }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(within(dialog).getByText(/aaaaaaaa/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge", hidden: true }));
    expect(await within(drawer).findByText(/New commits were pushed/)).toBeTruthy();
    expect(mr.state).toBe("opened");
    const merge = writes.find((w) => w.path.endsWith("/merge"));
    expect(merge?.fields).toEqual({ sha: "aaaaaaaa11111111" });
    expect(Object.keys(merge?.fields ?? {})).not.toContain("merge_when_pipeline_succeeds");
  });

  it("AC-W06: a GitLab group view prefixes each item with its repo", async () => {
    const { host } = fakeCore({ write: false, views: [groupView] });
    renderApp(host, "#/v/v3");
    expect((await screen.findAllByText((_, el) => !!el?.classList.contains("sd-key") && el.textContent === "inv#36")).length).toBeGreaterThan(0);
  });

  it("AC-W07: a host with views saved before seamdeck imports them on first open", async () => {
    const legacy = { connections: [{ name: "Old", platform: "gitlab" }], views: [{ name: "Old board" }], active: null };
    const { host, calls } = fakeCore({ write: false, legacy });
    renderApp(host, "");
    await screen.findByRole("heading", { name: "Today" });
    expect(calls.indexOf("work.config.import")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("work.config.import")).toBeLessThan(calls.indexOf("work.config.get"));
  });

  it("pipelines of a whole group ask for one project instead of loading", async () => {
    const pipes: View = { ...groupView, id: "v4", name: "Pipes", kind: "pipelines" };
    const { host, paths } = fakeCore({ write: false, views: [pipes] });
    renderApp(host, "#/v/v4");
    expect(await screen.findByText(/Pipelines need one project/)).toBeTruthy();
    expect(paths.filter((x) => x.includes("pipelines"))).toEqual([]);
  });
});

describe("Work view: plugin parity", () => {
  it("groups a list by assignee and filters by label from the URL", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?layout=list&group=assignee&l=bug");
    const section = await screen.findByRole("region", { name: "an" });
    const group = within(section).getByRole("button", { expanded: true });
    expect(group.textContent).toMatch(/an\s*1$/);
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: /Label/ }).className).toContain("sd-chip-on");
    fireEvent.click(group);
    expect(screen.queryByRole("button", { name: /Fix login/ })).toBeNull();
  });

  it("j then Enter opens the item under the cursor; Escape closes it", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?layout=list");
    await screen.findByRole("button", { name: /Fix login/ });
    fireEvent.keyDown(document.body, { key: "j" });
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(await screen.findByRole("complementary", { name: "#1" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "#1" })).toBeNull());
  });

  it("opening and closing an item does not reload the list", async () => {
    const { host, paths } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?layout=list");
    await screen.findByRole("button", { name: /Fix login/ });
    await new Promise((r) => setTimeout(r, 50));
    const before = paths.length;
    fireEvent.keyDown(document.body, { key: "j" });
    fireEvent.keyDown(document.body, { key: "Enter" });
    await screen.findByRole("complementary", { name: "#1" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "#1" })).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    // The drawer reads its own item (comments, reactions, linked merge requests) and nothing else:
    // the list, the labels and the badges are not fetched again.
    const after = paths.slice(before);
    expect(after.filter((p) => p !== "user" && !/^projects\/(acme%2Fapp|7)\/issues\/1/.test(p))).toEqual([]);
    expect(after.length).toBeLessThanOrEqual(3);
  });

  it("going back to a view shows its list at once, with no refetch while it is fresh", async () => {
    const { host, calls } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?layout=list");
    await screen.findByRole("button", { name: /Fix login/ });
    await act(async () => {
      window.location.hash = "#/v/v2";
    });
    await screen.findByText("Add cache");
    await new Promise((r) => setTimeout(r, 50));
    const before = calls.length;
    await act(async () => {
      window.location.hash = "#/v/v1?layout=list";
    });
    // No skeleton: the rows are there in the same render.
    expect(screen.getByRole("button", { name: /Fix login/ })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.slice(before).filter((c) => c.startsWith("work."))).toEqual([]);
  });

  it("the drawer resizes from its left edge and keeps the width", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?open=1");
    const drawer = await screen.findByRole("complementary", { name: "#1" });
    const grip = within(drawer).getByRole("separator");
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(drawer.style.getPropertyValue("--sd-drawer-w")).toMatch(/px$/);
    expect(Number(localStorage.getItem("seamdeck.drawerWidth"))).toBeGreaterThanOrEqual(360);
    fireEvent.doubleClick(grip);
    expect(drawer.style.getPropertyValue("--sd-drawer-w")).toBe("");
    expect(localStorage.getItem("seamdeck.drawerWidth")).toBeNull();
  });

  it("the detail opens full page and back", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?open=1");
    const drawer = await screen.findByRole("complementary", { name: "#1" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Open full page" }));
    await waitFor(() => expect(window.location.hash).toContain("full=1"));
    expect(document.querySelector(".sd-work")?.getAttribute("data-detail")).toBe("full");
  });

  it("an MR shows its changes and commits in tabs", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v2?open=7%3A5");
    const drawer = await screen.findByRole("complementary", { name: "app!5" });
    fireEvent.click(within(drawer).getByRole("tab", { name: /Changes/ }));
    expect(await within(drawer).findByText("src/cache.ts")).toBeTruthy();
    expect(within(drawer).getByText("const ttl = 60;")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("tab", { name: /Commits/ }));
    expect(await within(drawer).findByText("Cache the session")).toBeTruthy();
  });

  it("P2i: the MR drawer shows one gate strip for the MR's own files against its target branch", async () => {
    const { host, gates } = fakeCore({ write: false, insight: true });
    renderApp(host, "#/v/v2?open=7%3A5");
    const drawer = await screen.findByRole("complementary", { name: "app!5" });
    const strip = await within(drawer).findByText("1 violations · 1 warnings");
    expect(within(drawer).getByText("Gate not OK")).toBeTruthy();
    expect(gates[0]).toMatchObject({ project: "/repo", topic: "cache", files: ["src/cache.ts"], base: "origin/main" });
    fireEvent.click(strip);
    expect(within(drawer).getByText("diff.uncovered")).toBeTruthy();
    expect(within(drawer).getByText("add covers to a check")).toBeTruthy();
    expect(within(drawer).getByText("src/cache.ts", { selector: ".sd-ins-cov-list li" })).toBeTruthy();
    expect(within(drawer).getByText("check.unverified")).toBeTruthy();
  });

  it("P2i: no topic for the MR shows the gate's reason, muted, not red", async () => {
    const { host } = fakeCore({ write: false, insight: true, noTopic: true });
    renderApp(host, "#/v/v2?open=7%3A5");
    const drawer = await screen.findByRole("complementary", { name: "app!5" });
    const note = await within(drawer).findByText("Gate: no topic names app!5");
    expect(note.className).toContain("sd-muted");
    expect(within(drawer).queryByText("Gate not OK")).toBeNull();
  });

  it("P2j: Ship with agent puts the brief in the composer and never sends", async () => {
    const base = fakeCore({ write: false, insight: true });
    const chat: string[] = [];
    const host = { ...base.host, addToChat: async (text: string) => void chat.push(text) };
    renderApp(host, "#/v/v1?open=1");
    const drawer = await screen.findByRole("complementary", { name: "#1" });
    await act(async () => fireEvent.click(await within(drawer).findByRole("button", { name: "Ship with agent" })));
    await waitFor(() => expect(chat).toEqual(["Ship acme/app#1"]));
    expect(base.ships[0]).toMatchObject({ project: "/repo", ref: "acme/app#1", title: "Fix login" });
    expect(base.calls).not.toContain("chat.send");
  });

  it("a failed job shows the end of its log, colour codes stripped", async () => {
    const pipes: View = { ...baseView, id: "v5", name: "CI", kind: "pipelines" };
    const { host } = fakeCore({ write: false, views: [pipes] });
    renderApp(host, "#/v/v5?open=7%3A12");
    const drawer = await screen.findByRole("complementary", { name: "#12" });
    fireEvent.click(await within(drawer).findByRole("button", { name: /unit/ }));
    const log = await within(drawer).findByText(/expected 60, got 10/);
    expect(log.textContent).not.toContain("\u001b");
    expect(log.textContent).toContain("$ pnpm test");
  });

  it("runs a manual job only after a confirmation that names the project, ref and job", async () => {
    const pipes: View = { ...baseView, id: "v5", name: "CI", kind: "pipelines" };
    const { host, writes } = fakeCore({ write: true, views: [pipes] });
    renderApp(host, "#/v/v5?open=7%3A12");
    const drawer = await screen.findByRole("complementary", { name: "#12" });
    fireEvent.click(await within(drawer).findByRole("button", { name: /deploy/ }));
    fireEvent.click(await within(drawer).findByRole("button", { name: "Run job" }));
    const confirm = within(await screen.findByRole("dialog", { name: "Run this manual job?", hidden: true }));
    for (const named of ["acme/app", "main", "deploy"]) expect(confirm.getByText(named)).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.click(confirm.getByRole("button", { name: "Run job", hidden: true }));
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: "projects/7/jobs/33/play", fields: {} }]));
  });

  it("starts a pipeline with the ref and variables typed in the dialog", async () => {
    const pipes: View = { ...baseView, id: "v5", name: "CI", kind: "pipelines" };
    const { host, writes, bodies } = fakeCore({ write: true, views: [pipes] });
    renderApp(host, "#/v/v5");
    fireEvent.click(await screen.findByRole("button", { name: "Run pipeline" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Run pipeline", hidden: true }));
    const start = dialog.getByRole("button", { name: "Run pipeline", hidden: true });
    expect(start).toHaveProperty("disabled", true);
    fireEvent.change(dialog.getByLabelText("Ref"), { target: { value: "main" } });
    fireEvent.change(dialog.getByLabelText(/Variables/), { target: { value: "not a variable" } });
    expect(start).toHaveProperty("disabled", true);
    fireEvent.change(dialog.getByLabelText(/Variables/), { target: { value: "DEPLOY=staging" } });
    fireEvent.click(start);
    await waitFor(() => expect(writes.map((w) => w.path)).toEqual(["projects/acme%2Fapp/pipeline"]));
    expect(bodies).toEqual([{ ref: "main", variables: [{ key: "DEPLOY", value: "staging" }] }]);
  });

  it("offers no pipeline action on a read-only host", async () => {
    const pipes: View = { ...baseView, id: "v5", name: "CI", kind: "pipelines" };
    const { host } = fakeCore({ write: false, views: [pipes] });
    renderApp(host, "#/v/v5?open=7%3A12");
    const drawer = await screen.findByRole("complementary", { name: "#12" });
    fireEvent.click(await within(drawer).findByRole("button", { name: /deploy/ }));
    expect(within(drawer).queryByRole("button", { name: /Run job|Retry|Cancel/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run pipeline" })).toBeNull();
  });

  it("keeps the scope across layouts and opens the only matching view with Enter", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1?state=closed");
    fireEvent.click(await screen.findByRole("button", { name: "List" }));
    await waitFor(() => expect(window.location.hash).toContain("layout=list"));
    expect(window.location.hash).toContain("state=closed");
    const finder = screen.getByRole("searchbox", { name: "Find a view" });
    fireEvent.change(finder, { target: { value: "merge" } });
    expect(screen.queryByRole("link", { name: /Board/ })).toBeNull();
    fireEvent.keyDown(finder, { key: "Enter" });
    await waitFor(() => expect(window.location.hash).toBe("#/v/v2"));
  });

  it("the sidebar counts open items and shows who each connection signs in as", async () => {
    const { host } = fakeCore({ write: false });
    renderApp(host, "#/v/v1");
    const nav = await screen.findByRole("navigation");
    await waitFor(() => expect(within(nav).getByRole("link", { name: /Board/ }).textContent).toContain("1"));
    expect(await within(nav).findByText("@an")).toBeTruthy();
  });

  it("Edit view saves through core without leaving the list", async () => {
    const { host, saved } = fakeCore({ write: false });
    renderApp(host, "#/v/v1");
    await screen.findByRole("button", { name: /Fix login/ });
    fireEvent.click(screen.getByRole("button", { name: "Edit view" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit view", hidden: true });
    const name = await within(dialog).findByDisplayValue("Board");
    fireEvent.change(name, { target: { value: "Team board" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save", hidden: true }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const views = saved[0]?.views as View[];
    expect(views.find((v) => v.id === "v1")?.name).toBe("Team board");
    expect(views).toHaveLength(2);
  });
});
