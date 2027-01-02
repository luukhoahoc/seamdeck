// Insight checks: where the tracker and the code disagree, and what is deliberately not reported.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/app/App";
import { HostProvider } from "../src/host/context";
import { CoreError, type HostPort } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import { type Facts, type LinkedIssue, checkBrief, fileCount, findings, isCode, named } from "../src/insight/checks";
import { resetRelease } from "../src/release/useRelease";
import type { Change, Group } from "../src/release/verdict";
import type { Issue } from "../src/work/model";
import type { Mr } from "../src/work/review";

const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
const mr = (n: number, more: Partial<Mr> = {}): Mr =>
  ({ id: `7:${n}`, key: `app!${n}`, title: `feat: change ${n} (app#${n})`, url: `https://x/mr/${n}`, source: `feat/${n}`, target: "develop", createdAt: day(1), ...more }) as Mr;
const issue = (n: number, closed: number | null, kind = "progress", updated = 5): LinkedIssue =>
  ({ target: {}, closedAt: closed ? day(closed) : null, item: { key: `app#${n}`, url: `https://x/issue/${n}`, title: `Issue ${n}`, closed: closed != null, updatedAt: day(updated), status: { kind, name: "Doing" } } as unknown as Issue }) as LinkedIssue;
const merged = (n: number, group: Group, issues: LinkedIssue[], on = 5): Facts["merged"][number] =>
  ({ mr: mr(n), mergedAt: day(on), sha: "a", group, issues, change: { missing: 60, checked: 100, files: [{ path: "src/a.ts", missing: 60, checked: 100 }] } as Change });
const opened = (n: number, files: string[], issues: LinkedIssue[] = [], more: Partial<Mr> = {}) => ({ mr: mr(n, more), issues, files });
const ids = (f: Partial<Facts>) => findings({ merged: [], open: [], ...f }).map((x) => x.id.replaceAll("https://x/", ""));

describe("Insight checks", () => {
  it("AC-12: a closed issue whose change shipped in part is one row per change, not per issue", () => {
    const list = findings({ merged: [merged(1, "gap", [issue(1, 6), issue(2, 6)])], open: [] });
    expect(list.map((f) => [f.rule, f.mr.key, f.issues.length, f.missing])).toEqual([["half", "app!1", 2, 60]]);
  });
  it("AC-12: work that waits for a release is listed last, and complete work is not listed", () => {
    expect(ids({ merged: [merged(1, "absent", [issue(1, 6)]), merged(2, "gap", [issue(2, 6)]), merged(3, "in", [issue(3, 6)]), merged(4, "small", [issue(4, 6)])] })).toEqual(["half:mr/2", "waiting:mr/1"]);
  });
  it("AC-12: an issue closed long before the change existed says nothing about it", () => {
    expect(ids({ merged: [merged(1, "gap", [issue(1, 2)], 9)], open: [opened(2, [], [issue(3, 2)], { createdAt: day(4) })] })).toEqual([]);
  });
  it("AC-12: a closed issue with a request opened before the closing", () => {
    expect(ids({ open: [opened(2, [], [issue(3, 4)])] })).toEqual(["openMr:mr/2"]);
  });
  it("AC-12: a merged change whose issue never moved, unless something is open, it moved, or it is only mentioned", () => {
    expect(ids({ merged: [merged(1, "in", [issue(1, null)])] })).toEqual(["lag:issue/1"]);
    expect(ids({ merged: [merged(1, "in", [issue(1, null)])], open: [opened(2, [], [issue(1, null)])] })).toEqual([]);
    expect(ids({ merged: [merged(1, "in", [issue(1, null, "progress", 8)])] })).toEqual([]);
    expect(ids({ merged: [merged(1, "in", [issue(1, null, "review")])] })).toEqual([]);
    expect(ids({ merged: [merged(1, "in", [issue(9, null)])] })).toEqual([]);
  });
  it("AC-12: a note written on the issue seconds after the merge counts as moving it", () => {
    const noted = issue(1, null);
    noted.item.updatedAt = new Date(Date.parse(day(5)) + 41_000).toISOString();
    expect(ids({ merged: [merged(1, "in", [noted])] })).toEqual([]);
  });
  it("AC-12: overlapping requests count code only, never stacked requests or a file everyone edits", () => {
    expect(ids({ open: [opened(1, ["src/a.ts", "src/locales/vi.json"]), opened(2, ["src/a.ts"], [], { createdAt: day(3) })] })).toEqual(["clash:mr/2:mr/1"]);
    expect(ids({ open: [opened(1, ["src/locales/vi.json", "docs/x.md", "pnpm-lock.yaml"]), opened(2, ["src/locales/vi.json", "docs/x.md", "pnpm-lock.yaml"])] })).toEqual([]);
    expect(ids({ open: [opened(1, ["src/a.ts"]), opened(2, ["src/a.ts"], [], { target: "feat/1" })] })).toEqual([]);
    expect(ids({ open: [1, 2, 3, 4].map((n) => opened(n, ["src/routes.ts"])) })).toEqual([]);
    expect(isCode("src/language.ts")).toBe(true);
    // 3 is stacked on 2; the clash with 1 comes from 2 and is said once.
    const stack = [opened(1, ["src/a.ts"]), opened(2, ["src/a.ts"], [], { createdAt: day(2) }), opened(3, ["src/a.ts"], [], { createdAt: day(3), target: "feat/2" })];
    expect(ids({ open: stack })).toEqual(["clash:mr/2:mr/1"]);
  });
  it("counts the files the comparison left out of its list", () => {
    const x = merged(1, "gap", [issue(1, 6)]);
    x.change = { ...x.change, files: Array.from({ length: 20 }, (_, i) => ({ path: `src/${i}.ts`, missing: 1, checked: 1 })), more_files: 6 } as Change;
    const [f] = findings({ merged: [x], open: [] });
    expect(fileCount(f!)).toBe(26);
    expect(checkBrief([f!], "origin/main")).toContain("and 18 more files");
  });
  it("app#1 is not app#12", () => {
    expect(named(mr(12), "app#1")).toBe(false);
    expect(named(mr(12), "app#12")).toBe(true);
  });
  it("the text for an agent names every source and forbids changes", () => {
    const text = checkBrief(findings({ merged: [merged(1, "gap", [issue(1, 6)])], open: [] }), "origin/main");
    for (const s of ["https://x/mr/1", "https://x/issue/1", "60 of 100 lines", "src/a.ts", "Read only"]) expect(text).toContain(s);
  });
});

// ── The page, through the whole app and a fake tracker ──
type Raw = Record<string, unknown>;
const WEB = "https://gitlab.example.com/acme/app/-";
const rawMr = (iid: number, more: Raw = {}): Raw => ({
  iid, project_id: 7, title: `Change ${iid}`, description: "", state: "merged", author: { username: "an" }, labels: [], source_branch: `feat/${iid}`, target_branch: "develop", sha: "a".repeat(40),
  web_url: `${WEB}/merge_requests/${iid}`, created_at: day(1), updated_at: new Date().toISOString(), merged_at: new Date(Date.now() - 7_200_000).toISOString(), merge_commit_sha: "b".repeat(40), references: { full: `acme/app!${iid}` }, ...more,
});
function fakeHost(opts: { failIssues?: boolean; missing?: number; fetchedAt?: number; open?: Raw[]; merged?: Raw[]; files?: (page: number, last: string) => Raw[] } = {}) {
  const calls: string[] = [];
  const host: HostPort = {
    id: "web",
    capabilities: { surfaces: ["page"], composer: "none" },
    async invoke<T>(method: string, params: Raw = {}): Promise<T> {
      const tracker = (path: string): unknown => {
        calls.push(path);
        if (path.includes("state=merged")) return opts.merged && /&page=2$/.test(path) ? opts.merged.slice(100) : (opts.merged?.slice(0, 100) ?? [rawMr(20)]);
        if (path.includes("state=opened") && path.startsWith("projects/acme%2Fapp/")) return opts.open ?? [];
        const diff = /merge_requests\/(\d+)\/diffs.*?(?:&page=(\d+))?$/.exec(path);
        if (diff && opts.files) return opts.files(Number(diff[2] ?? 1), diff[1] ?? "");
        if (path.includes("/related_issues?")) {
          if (opts.failIssues) throw new Error("502 Bad Gateway");
          // As GitLab answers: no `references` on this list.
          return [{ iid: 1, project_id: 7, title: "Fix login", description: "", state: "closed", labels: [], assignees: [], author: { username: "b" }, web_url: `${WEB}/issues/1`, created_at: day(1), updated_at: day(2), closed_at: new Date().toISOString() }];
        }
        return path === "user" ? { username: "an" } : [];
      };
      const r = ((): unknown => {
        switch (method) {
          case "ping":
            return { version: "1.0.0", seamdeck: "0.1.0", host: "web", transport: "web", features: ["work", "compound", "release"], capabilities: { write: false, insightDelete: false } };
          case "work.config.get":
            return { connections: [{ id: "c1", platform: "gitlab", label: "Example", via: "cli", host: "gitlab.example.com" }], views: [], active: null, hosts: {} };
          case "work.cli":
            return { output: JSON.stringify(tracker((params.args as string[]).find((a) => /[/?]|^user$/.test(a)) ?? "")) };
          case "release.repo":
            return { host: "gitlab.example.com", path: "acme/app", branches: ["develop", "main"], tags: [], fetched_at: Math.floor(Date.now() / 1000) };
          case "release.check":
            calls.push("release.check");
            return { target: { name: "origin/main", sha: "d".repeat(40) }, source: { name: "origin/develop", sha: "e".repeat(40) }, fetched_at: opts.fetchedAt ?? Math.floor(Date.now() / 1000), changes: [{ commit: "b".repeat(40), status: opts.missing ? "partial" : "in", ancestor: false, picked: false, checked: 100, missing: opts.missing ?? 0, files: [], more_files: 0 }] };
          case "compound.list":
            return { entries: [], legacy_found: false };
          default:
            throw new CoreError(-32601, "MethodNotFound", method);
        }
      })();
      return r as T;
    },
    openUrl: (url) => void calls.push(`open ${url}`),
    project: () => "/repo",
    locale: () => "en",
  };
  return { host, calls };
}
const open = (host: HostPort, hash: string) => {
  window.location.hash = hash;
  return render(
    <HostProvider host={host}>
      <I18nProvider locale="en">
        <App />
      </I18nProvider>
    </HostProvider>,
  );
};

describe("Insight page", () => {
  beforeEach(() => {
    localStorage.clear();
    resetRelease();
  });
  afterEach(cleanup);

  it("AC-12: names the change, its issue and the lines missing, and leads to the source", async () => {
    const { host, calls } = fakeHost({ missing: 60 });
    open(host, "#/insight");
    await screen.findByRole("heading", { name: "The tracker and the code disagree: 1" });
    expect(screen.getByText("60 of 100 lines missing")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "app#1" }));
    expect(calls).toContain(`open ${WEB}/issues/1`);
    fireEvent.click(screen.getByRole("button", { name: /^Open MR: app!20/ }));
    expect(await screen.findByRole("complementary")).toBeTruthy();
  });

  it("AC-13: agreement is claimed only when everything was read", async () => {
    open(fakeHost().host, "#/insight");
    expect(await screen.findByRole("heading", { name: "The tracker and the code agree" })).toBeTruthy();
  });

  it("AC-13: a failed read is said, and never reads as agreement", async () => {
    open(fakeHost({ failIssues: true }).host, "#/insight");
    expect((await screen.findByRole("alert")).textContent).toMatch(/1 merge requests could not be read.*502/);
    expect(screen.queryByRole("heading", { name: "The tracker and the code agree" })).toBeNull();
  });

  it("AC-13: reads every page of changed files, so a clash on the second page is found", async () => {
    const files = (page: number, last: string) => (page === 1 ? Array.from({ length: 100 }, (_, i) => ({ new_path: `src/${last}${i}.ts` })) : [{ new_path: "src/shared.ts" }]);
    const openMrs = [rawMr(30, { state: "opened", merged_at: null }), rawMr(31, { state: "opened", merged_at: null, created_at: day(2) })];
    open(fakeHost({ open: openMrs, files }).host, "#/insight");
    expect(await screen.findByText("Code files in common: 1")).toBeTruthy();
  });

  it("AC-13: reads the issues of every change Release compares, however old", async () => {
    // 120 merged changes; only the oldest one shipped in part.
    const at = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
    const list = Array.from({ length: 120 }, (_, i) => rawMr(200 + i, { merged_at: at(i + 1), merge_commit_sha: i === 119 ? "b".repeat(40) : "c".repeat(40) }));
    open(fakeHost({ merged: list, missing: 60 }).host, "#/insight");
    expect(await screen.findByRole("button", { name: /^Open MR: app!319/ })).toBeTruthy();
    expect(screen.getByText(/Read 120 merged/)).toBeTruthy();
    expect(screen.queryByText(/Older ones were left out/)).toBeNull();
  });

  it("AC-13: an old local copy cannot prove agreement", async () => {
    open(fakeHost({ fetchedAt: 1 }).host, "#/insight");
    expect(await screen.findByRole("heading", { name: "No disagreement in what could be read" })).toBeTruthy();
    expect(screen.getByText(/Run git fetch there/)).toBeTruthy();
  });

  it("recorded decisions keep their own address", async () => {
    const { host, calls } = fakeHost();
    open(host, "#/insight?cv=timeline");
    expect((await screen.findByRole("link", { name: "Timeline" })).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Worth checking" }).getAttribute("aria-current")).toBeNull();
    expect(calls).not.toContain("release.check");
  });
});
