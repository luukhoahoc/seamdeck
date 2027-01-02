import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/app/App";
import { HostProvider } from "../src/host/context";
import { CoreError, type HostPort } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import { type Pair, type Repo, connectionFor, defaultPair, defaultSince } from "../src/release/landed";
import { type Change, type Landed, groupOf, verdictOf } from "../src/release/verdict";
import { resetToday } from "../src/today/TodayPage";
import { resetRelease } from "../src/release/useRelease";
import { loadInbox, placeTarget } from "../src/today/inbox";
import { type Mention, type Source, buildQueue, daysUntil } from "../src/today/queue";
import { resetWorkCache } from "../src/work/load";
import type { Issue } from "../src/work/model";
import { runner } from "../src/work/transport";
import type { Mr } from "../src/work/review";

// Fake data only: the repo is public.
const conn: Connection = { id: "c1", name: "Example GitLab", platform: "gitlab", via: "cli", host: "gitlab.example.com", tokenEnv: "" };
const NOW = new Date(2026, 11, 10, 9);
const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const target = placeTarget(conn, [], "issues", "acme/app");

const issue = (n: number, kind: Issue["status"]["kind"], more: Partial<Issue> = {}): Source => ({
  kind: "issue",
  target,
  item: { id: String(n), key: `app#${n}`, title: `Issue ${n}`, url: `https://gitlab.example.com/acme/app/-/issues/${n}`, closed: false, status: { kind }, due: null, priority: 4, labels: [], updatedAt: at(1), ...more } as unknown as Issue,
});
const mr = (n: number, more: Partial<Mr> = {}, mine = true): Source => ({
  kind: "mr",
  target,
  mine,
  item: { id: String(n), key: `app!${n}`, title: `MR ${n}`, url: `https://gitlab.example.com/acme/app/-/merge_requests/${n}`, state: "opened", draft: false, conflicts: false, status: "not_approved", pipeline: null, labels: [], updatedAt: at(1), ...more } as unknown as Mr,
});
const mention = (n: number, more: Partial<Mention> = {}): Mention => ({
  item: `https://gitlab.example.com/acme/app/-/issues/${n}`, url: `https://gitlab.example.com/acme/app/-/issues/${n}#note_1`, by: "Binh", text: "", at: at(1), key: `app#${n}`, title: `Issue ${n}`, kind: "issue", open: true, target, id: String(n), ...more,
});
const whys = (s: Source[], m: Mention[] = []) => buildQueue(s, m, NOW).map((r) => `${r.key} ${r.why}`);

describe("Today's order", () => {
  it("AC-1: people waiting come first, then what is broken, then what is late, then the rest", () => {
    expect(
      whys([
        issue(1, "progress"),
        issue(2, "todo" as never),
        issue(3, "progress", { due: "2026-12-01" }),
        issue(4, "rework"),
        issue(5, "blocked", { due: "2026-12-01" }),
        issue(6, "todo" as never, { due: "2026-12-12" }),
        mr(7, { status: "mergeable" }),
        mr(8, { conflicts: true }),
        mr(9, {}, false),
        mr(10),
      ]),
    ).toEqual(["app!9 review", "app!8 conflict", "app#4 rework", "app#3 overdue", "app!7 merge", "app#6 dueSoon", "app#1 doing", "app#2 start", "app#5 blocked", "app!10 waitReview"]);
  });

  it("the author's own draft is never urgent, and someone else's draft is not listed", () => {
    const rows = buildQueue([mr(1, { draft: true, conflicts: true }), mr(2, { draft: true }, false)], [], NOW);
    expect(rows.map((r) => [r.key, r.why, r.lane])).toEqual([["app!1", "draft", "next"]]);
  });

  it("AC-3: mentions of one item are one row, a closed item has none, and a listed item keeps its own reason", () => {
    const rows = buildQueue([issue(1, "progress")], [mention(1), mention(2), mention(2, { at: at(3), by: "An" }), mention(3, { open: false }), mention(4, { at: at(30) })], NOW);
    expect(rows.map((r) => [r.key, r.why, r.mentions])).toEqual([
      ["app#1", "doing", 1],
      ["app#2", "mention", 2],
    ]);
    expect(rows[1]?.mention?.by).toBe("Binh"); // the latest one
  });

  it("the same item under both GitLab addresses is one row", () => {
    expect(whys([issue(1, "progress")], [mention(1, { item: "https://gitlab.example.com/acme/app/-/work_items/1#note_2" })])).toEqual(["app#1 doing"]);
  });

  it("counts calendar days, not 24-hour blocks", () => {
    expect(daysUntil("2026-12-10", new Date(2026, 11, 10, 23, 59))).toBe(0);
    expect(daysUntil("2026-12-11", new Date(2026, 11, 10, 23, 59))).toBe(1);
    expect(daysUntil("2026-12-09", new Date(2026, 11, 10, 0, 1))).toBe(-1);
  });
});

const change = (more: Partial<Change>): Change => ({ commit: "a".repeat(40), status: "partial", ancestor: false, reverted: false, picked: false, checked: 100, missing: 0, files: [], more_files: 0, ...more });
const landed = (c?: Change): Landed => ({ mr: {} as Mr, mergedAt: "", sha: c?.commit ?? null, change: c, group: groupOf(c) });

describe("Cut-short lists", () => {
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const read = async (c: Connection, answer: (path: string) => unknown) => {
    const host = { invoke: async (_: string, p: { args: string[] }) => ({ output: JSON.stringify(answer(p.args.join(" "))) }) } as unknown as HostPort;
    return (await loadInbox([c], [], runner(host))).capped.map((x) => x.part);
  };
  const github: Connection = { ...conn, id: "c2", platform: "github", host: "" };
  const notices = (at: string) => Array.from({ length: 50 }, () => ({ reason: "author", subject: { type: "Issue" }, updated_at: at }));
  it("AC-4: a full page of other GitHub notices says mentions may be hidden, unless it reaches past the window", async () => {
    const answer = (at: string) => (path: string) => (path.includes("notifications") ? notices(at) : { items: [] });
    expect(await read(github, answer(now))).toEqual(["mentions"]);
    expect(await read(github, answer(old))).toEqual([]);
  });
  it("AC-4: a full page of finished GitLab reviews says one may still wait", async () => {
    const mine = Array.from({ length: 100 }, (_, i) => ({ iid: i, project_id: 7, author: { username: "an" }, references: { full: `acme/app!${i}` } }));
    expect(await read(conn, (path) => (/ user$|^.* user /.test(path) ? { username: "an" } : path.includes("reviewer_username") ? mine : []))).toEqual(["reviews"]);
  });
});

describe("Release verdict", () => {
  it("tells half-shipped work from hand-resolved conflicts and from work left for later", () => {
    expect(groupOf(change({ status: "skipped", checked: 0 }))).toBe("docs");
    expect(groupOf(change({ missing: 15 }))).toBe("small");
    expect(groupOf(change({ missing: 60 }))).toBe("gap");
    expect(groupOf(change({ missing: 97 }))).toBe("absent");
    expect(groupOf(change({ status: "absent", missing: 100 }))).toBe("absent");
  });
  it("a change the release names but does not carry is a gap", () => {
    expect(groupOf(change({ status: "absent", missing: 100, picked: true }))).toBe("gap");
    expect(groupOf(change({ status: "absent", missing: 100, reverted: true }))).toBe("gap");
  });
  it("a small part undone in the release is a gap too, and never complete", () => {
    const undone = landed(change({ status: "partial", missing: 10, reverted: true }));
    expect(undone.group).toBe("gap");
    expect(verdictOf([landed(change({ status: "in" })), undone], false)).toBe("gap");
  });
  it("AC-7: nothing unchecked ever reads as complete", () => {
    const fine = landed(change({ status: "in" }));
    expect(verdictOf([fine], false)).toBe("complete");
    expect(verdictOf([fine, landed(undefined)], false)).toBe("unsure");
    expect(verdictOf([fine, landed(change({ status: "unknown", checked: 0 }))], false)).toBe("unsure");
    expect(verdictOf([fine, landed(change({ status: "unclear", checked: 0 }))], false)).toBe("unsure");
    expect(verdictOf([fine], true)).toBe("unsure"); // the list was cut short
    const docs = landed(change({ status: "skipped", checked: 0 }));
    expect(verdictOf([fine, docs], false)).toBe("complete");
    expect(verdictOf([docs], false)).toBe("docs"); // nothing was compared
    expect(verdictOf([], false)).toBe("empty");
  });
  it("picks the pair and the start a repository suggests, or none", () => {
    const repo = (branches: string[], tags: Repo["tags"] = []): Repo => ({ host: "gitlab.example.com", path: "acme/app", branches, tags, fetched_at: null });
    expect(defaultPair(repo(["feat/x", "develop", "main"]))).toEqual<Pair>({ target: "main", source: "develop" });
    expect(defaultPair(repo(["main"], [{ name: "v2", at: 2 }]))).toEqual<Pair>({ target: "v2", source: "main" });
    expect(defaultPair(repo(["topic"]))).toBeNull();
    const day = 86_400;
    expect(defaultSince(repo([], [{ name: "v2", at: 100 * day }]), 130 * day)).toBe("v2");
    expect(defaultSince(repo([], [{ name: "v2", at: 100 * day }]), 105 * day)).toBe("14d"); // never hides what that release dropped
    expect(connectionFor(repo([]), [conn])?.id).toBe("c1");
    expect(connectionFor({ ...repo([]), host: "other.example.com" }, [conn])).toBeNull();
  });
});

// ── The pages, through the whole app and a fake tracker ──
type Raw = Record<string, unknown>;
const rawIssue = (iid: number, title: string, labels: string[]): Raw => ({
  iid, project_id: 7, title, description: "- [x] one\n- [ ] two", state: "opened", labels, assignees: [], author: { username: "binh" },
  web_url: `https://gitlab.example.com/acme/app/-/issues/${iid}`, created_at: at(9), updated_at: at(1), closed_at: null, due_date: null, references: { full: `acme/app#${iid}` },
});
const rawMr = (iid: number, title: string, more: Raw = {}): Raw => ({
  iid, project_id: 7, title, description: "", state: "opened", author: { username: "an" }, reviewers: [], draft: false, has_conflicts: false, detailed_merge_status: "mergeable",
  source_branch: `feat/${iid}`, target_branch: "develop", sha: "a".repeat(40), labels: [], web_url: `https://gitlab.example.com/acme/app/-/merge_requests/${iid}`,
  created_at: at(9), updated_at: at(1), references: { full: `acme/app!${iid}` }, head_pipeline: null, ...more,
});
const sha = (c: string) => c.repeat(40);

function fakeHost(opts: { fail?: string; write?: boolean; changes?: Change[]; views?: View[]; active?: string; linkedProject?: string; slow?: string; platform?: "github" } = {}) {
  const writes: string[] = [];
  const checks: Raw[] = [];
  const merged = [rawMr(20, "Half there", { merge_commit_sha: sha("b") }), rawMr(21, "All there", { merge_commit_sha: sha("c") }), rawMr(22, "No commit")].map((m) => ({ ...m, state: "merged", merged_at: new Date(Date.now() - 3_600_000).toISOString(), updated_at: new Date().toISOString() }));
  const gitlab = (args: string[]): unknown => {
    const i = args.indexOf("-X");
    if (i >= 0 && args[i + 1] !== "GET") writes.push(args.join(" "));
    const path = args.find((a, j) => j > 0 && !a.startsWith("-") && args[j - 1] !== "-X" && args[j - 1] !== "--hostname") ?? "";
    if (opts.fail && path.startsWith(opts.fail)) throw new Error("502 Bad Gateway");
    if (path === "user") return { username: "an" };
    if (path.startsWith("issues?scope=assigned_to_me")) return [rawIssue(1, "Fix login", ["Doing"])];
    if (path.startsWith("merge_requests?scope=created_by_me")) return [rawMr(5, "Add cache")];
    if (path.startsWith("merge_requests?scope=all&reviewer_username=an")) return [rawMr(6, "Review me", { author: { username: "binh" } }), rawMr(7, "Already reviewed", { author: { username: "binh" } })];
    if (path.endsWith("/6/reviewers")) return [{ user: { username: "an" }, state: "unreviewed" }];
    if (path.endsWith("/7/reviewers")) return [{ user: { username: "an" }, state: "approved" }];
    if (path === "projects/7/merge_requests/5") return rawMr(5, "Add cache");
    if (path === "projects/7/merge_requests/6") return rawMr(6, "Review me", { author: { username: "binh" } });
    if (path.startsWith("todos?")) return [];
    if (path.includes("/related_merge_requests")) return [{ ...merged[0], target_branch: "develop", references: { full: `${opts.linkedProject ?? "acme/app"}!20` } }];
    if (path.startsWith("projects/acme%2Fapp/merge_requests?state=merged")) return merged;
    return [];
  };
  const host: HostPort = {
    id: "web",
    capabilities: { surfaces: ["page"], composer: "none" },
    async invoke<T>(method: string, params: Raw = {}): Promise<T> {
      if (JSON.stringify(params).includes("related_merge_requests")) await new Promise((r) => setTimeout(r, 30));
      const r = ((): unknown => {
        switch (method) {
          case "ping":
            return { version: "1.0.0", seamdeck: "0.1.0", host: "web", transport: "web", features: ["work", "compound", "release"], capabilities: { write: opts.write ?? false } };
          case "work.config.get":
            return { connections: [conn], views: opts.views ?? [], active: opts.active ?? null, hosts: {} };
          case "work.cli":
            return { output: JSON.stringify(gitlab(params.args as string[])) };
          case "release.repo":
            return { host: "gitlab.example.com", path: "acme/app", branches: ["develop", "main", "next"], tags: [], fetched_at: Math.floor(Date.now() / 1000) };
          case "release.check": {
            if (params.target === opts.slow) return new Promise(() => undefined);
            checks.push(params);
            const all = opts.changes ?? [change({ commit: sha("b"), missing: 60, picked: true, files: [{ path: "src/cache.ts", checked: 100, missing: 60 }] }), change({ commit: sha("c"), status: "in" })];
            return { target: { name: "origin/main", sha: sha("d") }, source: { name: "origin/develop", sha: sha("e") }, fetched_at: Math.floor(Date.now() / 1000), changes: all.filter((c) => (params.commits as string[]).includes(c.commit)) };
          }
          default:
            throw new CoreError(-32601, "MethodNotFound", method);
        }
      })();
      return r as T;
    },
    openUrl: () => undefined,
    project: () => "/repo",
    locale: () => "en",
  };
  return { host, writes, checks };
}
const open = (host: HostPort, hash = "") => {
  window.location.hash = hash;
  return render(
    <HostProvider host={host}>
      <I18nProvider locale="en">
        <App />
      </I18nProvider>
    </HostProvider>,
  );
};

beforeEach(() => {
  localStorage.clear();
  resetToday();
  resetRelease();
  resetWorkCache();
});
afterEach(cleanup);

describe("Today page", () => {
  it("AC-1, AC-2: opens first, and every row has its reason and one button", async () => {
    const { host, writes } = fakeHost();
    open(host);
    const review = await screen.findByRole("button", { name: /Review: app!6 Review me/ });
    expect(window.location.hash).toBe("#/today");
    const rows = [...document.querySelectorAll(".sd-today-row")];
    expect(rows.length).toBe(3);
    for (const r of rows) {
      expect(r.querySelectorAll("button").length).toBe(1);
      expect(r.querySelector(".sd-today-why")?.textContent).toBeTruthy();
    }
    expect(screen.queryByText("Already reviewed")).toBeNull();
    // A read-only host never offers to merge.
    expect(screen.getByRole("button", { name: /^Open: app!5/ })).toBeTruthy();
    fireEvent.click(review);
    expect(await screen.findByRole("complementary")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("offers to merge only where writing is allowed", async () => {
    open(fakeHost({ write: true }).host);
    expect(await screen.findByRole("button", { name: /^Merge….*app!5/ })).toBeTruthy();
  });

  it("AC-4: one failing source is named and the others still show", async () => {
    open(fakeHost({ fail: "issues?scope" }).host, "#/today");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not read your issues from Example GitLab.*502/);
    expect(screen.getByText("Review me")).toBeTruthy();
    expect(screen.queryByText("Nothing is urgent")).toBeNull();
  });

  it("a view marked to open first still does", async () => {
    const view = { id: "v1", name: "Board", kind: "issues", connId: "c1", project: "acme/app", scope: "project", who: "all", members: "", columns: "", team: "", branch: "" } as View;
    open(fakeHost({ views: [view], active: "v1" }).host);
    await screen.findByRole("heading", { name: /Board/ });
    expect(window.location.hash).toMatch(/^#\/v\/v1/);
  });
});

describe("Release page", () => {
  it("AC-7: names the half-shipped change, its files, and what could not be checked", async () => {
    const { host, checks } = fakeHost();
    open(host, "#/release");
    expect(await screen.findByRole("heading", { name: "1 half-shipped in origin/main" })).toBeTruthy();
    expect(checks[0]).toEqual({ project: "/repo", target: "main", source: "develop", commits: [sha("b"), sha("c")] });
    expect(screen.getByText("Named in the release, but 60 of 100 lines are missing")).toBeTruthy();
    expect(screen.getByText("src/cache.ts")).toBeTruthy();
    expect(screen.getByText("Merged without a commit to compare")).toBeTruthy();
  });

  it("AC-7: an old answer never stays under a newly chosen branch", async () => {
    open(fakeHost({ slow: "next" }).host, "#/release");
    await screen.findByRole("heading", { name: "1 half-shipped in origin/main" });
    fireEvent.change(screen.getByLabelText("Branch or tag that ships"), { target: { value: "next" } });
    expect(await screen.findByText(/Comparing merged changes with next/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /half-shipped/ })).toBeNull();
  });

  it("AC-7: does not say complete while one change is unchecked", async () => {
    open(fakeHost({ changes: [change({ commit: sha("b"), status: "in" }), change({ commit: sha("c"), status: "in" })] }).host, "#/release");
    expect(await screen.findByRole("heading", { name: /Could not check everything \(1 unknown\)/ })).toBeTruthy();
  });

  it("AC-7: a change undone in the release is a gap that says so", async () => {
    open(fakeHost({ changes: [change({ commit: sha("b"), status: "absent", ancestor: true, reverted: true, missing: 100 })] }).host, "#/release");
    expect(await screen.findByText("Reverted in the release: 100 of 100 lines are gone")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "1 half-shipped in origin/main" })).toBeTruthy();
  });

  it("AC-7: a small part undone in the release is named, not called a resolved conflict", async () => {
    open(fakeHost({ changes: [change({ commit: sha("b"), status: "partial", ancestor: true, reverted: true, missing: 10 })] }).host, "#/release");
    expect(await screen.findByText("Reverted in the release: 10 of 100 lines are gone")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "1 half-shipped in origin/main" })).toBeTruthy();
    expect(screen.queryByText(/conflict resolved by hand/)).toBeNull();
  });

  it("AC-7: a list cut short says how far it read, not that nothing is unknown", async () => {
    const merged = Array.from({ length: 200 }, (_, i) => rawMr(100 + i, `Change ${i}`, { state: "merged", merged_at: new Date(Date.now() - 3_600_000).toISOString(), updated_at: new Date().toISOString(), merge_commit_sha: sha("c") }));
    const { host } = fakeHost({ changes: [change({ commit: sha("c"), status: "in", ancestor: true })] });
    const answer = host.invoke.bind(host);
    host.invoke = async <T,>(method: string, params: Raw = {}) => {
      const path = ((params.args as string[] | undefined) ?? []).find((x) => x.includes("state=merged"));
      if (method !== "work.cli" || !path) return answer<T>(method, params);
      const page = Number(/&page=(\d+)/.exec(path)?.[1] ?? 1);
      return { output: JSON.stringify(merged.slice((page - 1) * 100, page * 100)) } as T;
    };
    open(host, "#/release");
    expect(await screen.findByRole("heading", { name: "Checked only the 200 latest changes" })).toBeTruthy();
    expect(screen.queryByText(/unknown/)).toBeNull();
  });

  it("AC-8: an issue shows its merge requests, open checklist lines, and whether the change shipped", async () => {
    localStorage.setItem("seamdeck.release", JSON.stringify({ "gitlab.example.com/acme/app": { root: "/repo", target: "main", source: "develop" } }));
    open(fakeHost().host, "#/today");
    fireEvent.click(await screen.findByRole("button", { name: /app#1 Fix login/ }));
    expect(await screen.findByText("Reading linked work…")).toBeTruthy();
    const facts = await screen.findByRole("region", { name: "Is it finished?" });
    expect(await within(facts).findByText(/Half there/)).toBeTruthy();
    expect(within(facts).getByText("Merged into develop")).toBeTruthy();
    expect(within(facts).getByText("1 of 2 checklist items are open")).toBeTruthy();
    expect(await within(facts).findByText("Only partly in main: 60 of 100 lines missing")).toBeTruthy();
  });

  it("AC-8: a change in another project than its issue is still looked up in its own release", async () => {
    localStorage.setItem("seamdeck.release", JSON.stringify({ "gitlab.example.com/acme/web": { root: "/web", target: "main", source: "develop" } }));
    const { host, checks } = fakeHost({ linkedProject: "acme/web" });
    open(host, "#/today");
    fireEvent.click(await screen.findByRole("button", { name: /app#1 Fix login/ }));
    expect(await screen.findByText("Only partly in main: 60 of 100 lines missing")).toBeTruthy();
    expect(checks.at(-1)).toEqual({ project: "/web", target: "main", source: "develop", commits: [sha("b")] });
  });
});
