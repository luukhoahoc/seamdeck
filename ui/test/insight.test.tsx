import type { Check } from "@schema/Check";
import type { Insight } from "@schema/Insight";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App";
import { HostProvider } from "../src/host/context";
import { CoreError, type HostPort } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import { InsightForRef } from "../src/insight/InsightForRef";
import { excalidrawSvg, naturalSize } from "../src/insight/Diagram";
import { resetInsightCache } from "../src/insight/InsightPage";
import { resetOverview } from "../src/insight/overview";
import demo from "../../fixtures/insight-demo/docs/insights/login-rate-limit/insight.json";
import { type Proof, type ReadResult, type TopicFile, checklist, reportCsv, reportMarkdown, shown, staleAgainst } from "../src/insight/model";

// The demo fixture core reads in its own tests: one topic, checks of every status, a blocker.
const insight = demo as unknown as Insight;
/** A check of the demo by position; the fixture has seven. */
const chk = (i: number): Check => {
  const c = insight.checks[i];
  if (!c) throw new Error(`demo has no check ${i}`);
  return c;
};
const topic: TopicFile = { file: "login-rate-limit/insight.json", dir: "login-rate-limit", insight, warnings: [], diagrams: ["flow.mmd", "page.html"], diagramsOmitted: 0, charts: [], chartsOmitted: 0 };
const PROJECT = "/work/demo";

function fakeCore(o: { stale?: string[]; head?: string | null; composer?: boolean; read?: () => ReadResult } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const chat: string[] = [];
  const read = o.read ?? (() => ({ root: `${PROJECT}/docs/insights`, topics: [topic], errors: [] }));
  const host: HostPort = {
    id: "codex",
    capabilities: { surfaces: ["page"], composer: o.composer ? "insert" : "none" },
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, params });
      const r = ((): unknown => {
        switch (method) {
          case "ping":
            return { version: "1.0.0", seamdeck: "0.1.0", host: "codex", transport: "stdio", features: ["work", "insight"], capabilities: { write: false, insightDelete: false } };
          case "work.config.get":
            return { connections: [], views: [], active: null, hosts: {} };
          case "insight.read":
            return read();
          case "insight.stale":
            return {
              topic: params.topic,
              head: o.head === undefined ? "abcdef1234567890" : o.head,
              checks: insight.checks.map((c) => ({ id: c.id, stale: (o.stale ?? []).includes(c.id), reason: (o.stale ?? []).includes(c.id) ? "src/auth/counter.ts changed" : "unchanged", changed: (o.stale ?? []).includes(c.id) ? ["src/auth/counter.ts"] : [] })),
            };
          case "insight.file":
            if (String(params.path).endsWith(".html")) return { path: params.path, kind: "html", text: "<h1>Login</h1><script>parent.pwned=1</script>" };
            return { path: params.path, kind: "mermaid", text: "flowchart LR\n  A --> B" };
          case "insight.flowPrompt":
            return { text: `core wrote ${String(params.ask)}` };
          case "insight.forRef":
            return { ref: params.ref, topics: params.ref === "demo#12" ? [topic] : [] };
          default:
            throw new CoreError(-32601, "MethodNotFound", method);
        }
      })();
      return r as T;
    },
    openUrl: () => undefined,
    project: () => PROJECT,
    locale: () => "en",
    ...(o.composer ? { addToChat: async (text: string) => void chat.push(text) } : {}),
  };
  return { host, calls, chat };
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
  localStorage.clear();
  resetOverview();
  resetInsightCache();
});
afterEach(cleanup);

describe("insight model", () => {
  it("a retired check is history: not counted, not shown", () => {
    expect(insight.checks.find((c) => c.id === "CHK-RL-07")?.retired).toBe(true);
  });

  it("BR-N03: pass without evidence counts as not verified", () => {
    expect(shown({ ...chk(0), evidence: [] })).toBe("not_verified");
    expect(shown(chk(0))).toBe("pass");
  });

  it("BR-N08 in the Review lens: a check on another commit needs a new look", () => {
    const c = chk(0);
    expect(staleAgainst(c, c.commit)).toBe(false);
    expect(staleAgainst(c, String(c.commit).slice(0, 8))).toBe(false);
    expect(staleAgainst(c, "0000000000")).toBe(true);
    expect(staleAgainst(chk(4), "0000000000")).toBeNull();
  });

  it("BR-Q08: the report has the fixed columns, CSV has a BOM, pipes are escaped", () => {
    const md = reportMarkdown("RL", [{ ...chk(0), text: "a | b" }]);
    expect(md).toContain("| ID | Check | Layer | How | Dev | Dev evidence | QC | QC evidence |");
    expect(md).toContain("a \\| b");
    const csv = reportCsv(insight.checks);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.split("\r\n")[0]).toBe("\uFEFFID,Check,Layer,How,Dev,Dev evidence,QC,QC evidence");
    expect(checklist("RL", insight.checks)).toContain("- [x] CHK-RL-01");
  });

  it("a Mermaid picture keeps its drawn size instead of stretching to the card", () => {
    const out = naturalSize('<svg id="m" width="100%" style="max-width: 640px;" viewBox="-8 -8 640 320"><g/></svg>');
    expect(out).toBe('<svg id="m" viewBox="-8 -8 640 320" width="640" height="320"><g/></svg>');
  });

  it("Excalidraw becomes a static SVG with its text escaped", () => {
    const svg = excalidrawSvg(JSON.stringify({ elements: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 40 }, { type: "text", x: 10, y: 10, width: 80, height: 20, text: "<img onerror=x>" }] }));
    expect(svg).toContain("<rect");
    expect(svg).toContain("&lt;img onerror=x&gt;");
    expect(svg).not.toContain("<img");
  });
});

describe("Insight page", () => {
  it("reads the new workspace when a desktop host changes project", async () => {
    const { host, calls } = fakeCore();
    let project = PROJECT;
    const listeners = new Set<() => void>();
    host.project = () => project;
    host.onProjectChange = (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    };
    renderApp(host, "#/insight");
    await waitFor(() => expect(calls).toContainEqual({ method: "insight.read", params: { project: PROJECT } }));

    act(() => {
      project = "/work/next";
      listeners.forEach((listener) => listener());
    });

    await waitFor(() => expect(calls).toContainEqual({ method: "insight.read", params: { project: "/work/next" } }));
  });
  it("a page with a project picker moves to the repository the agent now names", async () => {
    const { host, calls } = fakeCore();
    let project = PROJECT;
    const listeners = new Set<() => void>();
    const picker = { ...host, capabilities: { ...host.capabilities, projectPicker: true } };
    picker.project = () => project;
    picker.onProjectChange = (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    };
    renderApp(picker, "#/insight");
    await waitFor(() => expect(calls).toContainEqual({ method: "insight.read", params: { project: PROJECT } }));

    act(() => {
      project = "/work/next";
      listeners.forEach((listener) => listener());
    });

    await waitFor(() => expect(calls).toContainEqual({ method: "insight.read", params: { project: "/work/next" } }));
  });
  it("offers the projects the agents know and opens the one picked, without typing a path", async () => {
    const { host, calls } = fakeCore();
    const found = [
      { path: "/work/erp", name: "erp", sources: ["antigravity", "claude-code"], topics: 3, worktree: false },
      { path: "/work/lib", name: "lib", sources: ["codex"], topics: null, worktree: false },
      { path: "/work/one", name: "one", sources: ["codex"], topics: 1, worktree: false },
    ];
    const base = host.invoke.bind(host);
    const picker: HostPort = {
      ...host,
      capabilities: { ...host.capabilities, projectPicker: true },
      project: () => null,
      invoke: (async (method: string, params: Record<string, unknown> = {}) =>
        method === "insight.projects" ? { projects: found } : base(method, params)) as HostPort["invoke"],
    };
    renderApp(picker, "#/insight");
    const row = await screen.findByRole("button", { name: /erp/ });
    expect(within(row).getByText("3 topics")).toBeTruthy();
    expect(within(row).getByText("Antigravity · Claude Code")).toBeTruthy();
    expect(screen.getAllByText("no topics yet").length).toBe(1);
    expect(screen.getByText("1 topic")).toBeTruthy();
    fireEvent.click(row);
    await waitFor(() => expect(calls).toContainEqual({ method: "insight.read", params: { project: "/work/erp" } }));
  });

  it("keeps the path box on screen: only the first rows show, the rest behind Show more", async () => {
    const { host } = fakeCore();
    const found = Array.from({ length: 9 }, (_, i) => ({ path: `/work/p${i}`, name: `p${i}`, sources: ["codex"], topics: null, worktree: false }));
    const base = host.invoke.bind(host);
    const picker: HostPort = {
      ...host,
      capabilities: { ...host.capabilities, projectPicker: true },
      project: () => null,
      invoke: (async (method: string, params: Record<string, unknown> = {}) =>
        method === "insight.projects" ? { projects: found } : base(method, params)) as HostPort["invoke"],
    };
    renderApp(picker, "#/insight");
    expect(await screen.findByRole("button", { name: /p0/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /p8/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(screen.getByRole("button", { name: /p8/ })).toBeTruthy();
  });

  it("opens the native chooser directly and leaves the current queue intact on cancel", async () => {
    const { host } = fakeCore();
    host.capabilities.projectPicker = true;
    const base = host.invoke.bind(host);
    const picked: string[] = [];
    host.invoke = (async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "files.pickDir") { picked.push(String(params.title)); return { path: null }; }
      return base(method, params);
    }) as HostPort["invoke"];
    renderApp(host, "#/insight?risk=fail");
    fireEvent.click(await screen.findByRole("button", { name: "Add folder" }));
    await waitFor(() => expect(picked).toEqual(["Pick a project"]));
    expect(await screen.findByRole("button", { name: "Login rate limit" })).toBeTruthy();
    expect(window.location.hash).toBe("#/insight?risk=fail");
  });

  it("adds nested projects with the OS picker and opens duplicate slugs in the right project", async () => {
    const { host, calls } = fakeCore();
    const base = host.invoke.bind(host);
    host.capabilities.projectPicker = true;
    host.invoke = (async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "files.pickDir") return { path: "/suite" };
      if (method === "insight.projects") return params.project === "/suite"
        ? { roots: ["/suite/a", "/suite/group/b"], partial: false } : { projects: [] };
      return base(method, params);
    }) as HostPort["invoke"];
    renderApp(host, "#/insight");
    fireEvent.click(await screen.findByRole("button", { name: "Pick a project" }));
    await screen.findByRole("heading", { name: "Pick a project" });
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Login rate limit" })).toHaveLength(3));
    const row = screen.getByText(/\/suite\/group\/b/,{selector: "span"}).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Login rate limit" }));
    await waitFor(() => expect(decodeURIComponent(window.location.hash)).toContain("repo=/suite/group/b"));
    expect(await screen.findByRole("heading", { name: "Login rate limit" })).toBeTruthy();
    expect(calls.some((c) => c.method === "insight.read" && c.params.project === "/suite/group/b")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Topics" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Login rate limit" })).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Pick a project" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove from Topics: /suite/a" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Login rate limit" })).toHaveLength(2));
    expect(calls.some((c) => c.method === "insight.delete")).toBe(false);
  });

  it("still takes a typed path when no harness knows a project", async () => {
    const { host } = fakeCore();
    const base = host.invoke.bind(host);
    const picker: HostPort = {
      ...host,
      capabilities: { ...host.capabilities, projectPicker: true },
      project: () => null,
      invoke: (async (method: string, params: Record<string, unknown> = {}) =>
        method === "insight.projects" ? { projects: [] } : base(method, params)) as HostPort["invoke"],
    };
    renderApp(picker, "#/insight");
    expect(await screen.findByLabelText("Project path")).toBeTruthy();
    expect(screen.queryByRole("list", { name: /already know/ })).toBeNull();
  });

  it("shows the dossier: proof bar, worst checks first, the blocker on a check", async () => {
    const { host } = fakeCore();
    renderApp(host, "#/insight?topic=login-rate-limit");
    expect(await screen.findByRole("heading", { name: "Login rate limit" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "3 pass · 1 fail · 2 not verified" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Checks" });
    const ids = [...table.querySelectorAll(".sd-cr:not(.sd-ch) .sd-c-id")].map((e) => e.textContent);
    expect(ids[0]).toBe("CHK-RL-04");
    const row = within(table).getByRole("row", { name: /CHK-RL-05/ });
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(within(table).getAllByText(/blocked by OI-01/).length).toBeGreaterThan(0);
    expect(within(table).getByText("Need a shared store (Redis or DB) before the multi-instance check can run.")).toBeTruthy();
  });

  it("AC-N06 shape: checks changed since verification are flagged and filterable", async () => {
    const { host } = fakeCore({ stale: ["CHK-RL-02"] });
    renderApp(host, "#/insight?topic=login-rate-limit");
    expect(await screen.findByText("needs a recheck: 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Needs a recheck/ }));
    await waitFor(() => expect(screen.queryByRole("row", { name: /CHK-RL-01/ })).toBeNull());
    expect(screen.getByRole("row", { name: /CHK-RL-02/ })).toBeTruthy();
  });

  it("no git: says it cannot tell, flags nothing", async () => {
    const { host } = fakeCore({ head: null });
    renderApp(host, "#/insight?topic=login-rate-limit");
    expect(await screen.findByText(/Not a git checkout/)).toBeTruthy();
    expect(screen.queryByText(/needs a recheck:/)).toBeNull();
  });

  it("BR-X04: 'Have the agent verify' only inserts into the composer", async () => {
    const { host, chat, calls } = fakeCore({ composer: true });
    renderApp(host, "#/insight?topic=login-rate-limit");
    fireEvent.click(await screen.findByRole("button", { name: /Verify 3 with the agent/ }));
    await waitFor(() => expect(chat).toHaveLength(1));
    // AC-6: core writes the prompt, for the rows on screen.
    expect(chat[0]).toBe("core wrote verify");
    const asked = calls.find((c) => c.method === "insight.flowPrompt")?.params;
    expect(asked).toMatchObject({ project: PROJECT, topic: "RL", ask: "verify" });
    expect(asked?.ids).toContain("CHK-RL-04");
    expect(asked?.ids).not.toContain("CHK-RL-01");
    expect(calls.some((c) => c.method.startsWith("chat"))).toBe(false);
  });

  it("open items and decisions are their own tabs; the brief sits above the checks", async () => {
    const { host } = fakeCore();
    renderApp(host, "#/insight?topic=login-rate-limit&tab=open");
    expect(await screen.findByText(/Need a shared store/)).toBeTruthy();
    expect(screen.queryByText(/notify the user by email/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Decisions/ }));
    expect(await screen.findByText("Count failures per account, not per IP.")).toBeTruthy();
    expect(document.querySelector("#sd-dec-D-01")?.getAttribute("data-old")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /Checks/ }));
    expect(await screen.findByText("Limit failed logins per account to slow credential stuffing.", { selector: ".sd-ins-lead" })).toBeTruthy();
  });

  it("BR-I11: an HTML diagram runs in a sandboxed frame with no permissions", async () => {
    const { host } = fakeCore();
    renderApp(host, "#/insight?topic=login-rate-limit&tab=map");
    fireEvent.click(await screen.findByRole("button", { name: /Page/ }));
    const frame = await waitFor(() => {
      const f = document.querySelector("iframe.sd-dg-frame");
      if (!f) throw new Error("no frame");
      return f;
    });
    expect(frame.getAttribute("sandbox")).toBe("");
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it("AC-I09: a file the agent changes shows up on the next poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let checks = insight.checks;
      const { host } = fakeCore({ read: () => ({ root: `${PROJECT}/docs/insights`, topics: [{ ...topic, insight: { ...insight, checks } }], errors: [] }) });
      renderApp(host, "#/insight?topic=login-rate-limit");
      expect(await screen.findByRole("heading", { name: "Login rate limit" })).toBeTruthy();
      checks = [...insight.checks, { ...chk(4), id: "CHK-RL-08", text: "A brand new check." }];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4500);
      });
      expect(await screen.findByText("A brand new check.")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says who proves each pass, and keeps the old wording when the core does not say", async () => {
    const ids = [chk(0).id, chk(1).id, chk(2).id];
    const proofs: Array<[Record<string, Proof> | undefined, string[]]> = [
      [{ [ids[0]!]: "ci", [ids[1]!]: "run", [ids[2]!]: "person" }, ["CI passed", "Run passed", "Dev passed"]],
      [{ [ids[0]!]: "claimed", [ids[1]!]: "contradicted", [ids[2]!]: "ci" }, ["Agent says pass", "A run failed", "CI passed"]],
      [undefined, ["Agent passed", "Agent passed", "Dev passed"]],
    ];
    for (const [proof, labels] of proofs) {
      const { host } = fakeCore({ read: () => ({ root: `${PROJECT}/docs/insights`, topics: [{ ...topic, proof }], errors: [] }) });
      renderApp(host, "#/insight?topic=login-rate-limit");
      const table = await screen.findByRole("table", { name: "Checks" });
      labels.forEach((label, i) => {
        const row = within(table).getByRole("row", { name: new RegExp(ids[i]!) });
        expect(within(row).getByText(label)).toBeTruthy();
      });
      // A failed check is never dressed up by a receipt.
      expect(within(within(table).getByRole("row", { name: new RegExp(chk(3).id) })).getByText("Agent failed")).toBeTruthy();
      cleanup();
      resetInsightCache(); // or the next round can first paint this round's proofs
    }
  });

  it("a broken file is listed with its problems, the others still show", async () => {
    const { host } = fakeCore({
      read: () => ({ root: `${PROJECT}/docs/insights`, topics: [topic], errors: [{ file: "bad/insight.json", diagnostics: [{ severity: "error", file: "bad/insight.json", pointer: "/checks/0/id", rule: "BR-N02", message: "id must look like CHK-…" }] }] }),
    });
    renderApp(host, "#/insight");
    expect(await screen.findByText("Unreadable files: 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Login rate limit" })).toBeTruthy();
  });

  it("keeps the attention queue separate from check filters and recovers from no matches", async () => {
    const { host } = fakeCore();
    renderApp(host, "#/insight?attn=1&risk=fail&topicsQ=login+rate");
    fireEvent.click(await screen.findByRole("button", { name: "Login rate limit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Needs attention" }));
    const search = await screen.findByRole("searchbox", { name: "Filter topics" });
    expect((search as HTMLInputElement).value).toBe("login rate");
    expect(screen.getByRole("button", { name: /Failing 1/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(search, { target: { value: "not-a-topic" } });
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(await screen.findByRole("button", { name: "Login rate limit" })).toBeTruthy();
  });

  it("the sidebar lists Topics and Needs attention; the topics list opens a topic", async () => {
    const { host } = fakeCore();
    renderApp(host, "#/insight");
    const nav = await screen.findByRole("navigation", { name: "Views" });
    const attn = within(nav).getByRole("link", { name: /Needs attention/ });
    await waitFor(() => expect(attn.textContent).toContain("1"));
    expect(within(nav).getByRole("link", { name: /Topics/ }).getAttribute("aria-current")).toBe("page");
    const table = screen.getByRole("table");
    expect(within(table).getByText("1 failing")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "Login rate limit" }));
    expect(await screen.findByRole("heading", { name: "Login rate limit" })).toBeTruthy();
  });
});

describe("Project flow strip", () => {
  const PROOF = { kind: "agent" as const, name: "Codex", session: "s2" };
  const steps = ["spec", "approve_direction", "build", "verify", "review", "approve_final"];
  const at = (step: string, turn: string, more: object = {}) => ({
    level: "standard", reason: "touches sign-in", step, turn, missing: [], gate: null, subject: null,
    steps: steps.map((id, i) => ({ id, status: i < steps.indexOf(step) ? "done" : id === step ? "current" : "todo" })),
    ...more,
  });
  /** The demo topic with a flow, over a core that keeps the state the test gives it. */
  function flowCore(first: object, approve?: () => object) {
    const doc: TopicFile = {
      ...topic,
      insight: {
        ...insight,
        delivery: {
          level: "standard", reason: "touches sign-in",
          approvals: [{ gate: "direction", subject: "sha256:1", via: "quote", quote: "go ahead", at: "2026-12-23T09:00:00Z" }],
          review: { verdict: "pass", findings: [], commit: "abcdef1234567", evidence: ["https://ci.example.com/9"], by: PROOF, at: "2026-12-23T09:30:00Z" },
        },
      },
    };
    const core = fakeCore({ composer: true, read: () => ({ root: `${PROJECT}/docs/insights`, topics: [doc], errors: [] }) });
    const base = core.host.invoke;
    let flow = first;
    core.host.invoke = async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      if (method === "insight.gate") return { ok: false, topic: "RL", violations: [], warnings: [], flow } as T;
      if (method === "insight.approve") {
        core.calls.push({ method, params });
        flow = approve ? approve() : flow;
        return { flow } as T;
      }
      if (method === "insight.forRef") return { ref: params.ref, topics: [doc] } as T;
      return base(method, params);
    };
    return core;
  }
  const strip = () => screen.findByRole("region", { name: "Project flow" });

  it("AC-8: names the step, whose turn it is and one main action, which only fills the chat box", async () => {
    const missing = [{ rule: "delivery.review", message: "no review yet", fix: "", ids: [] }];
    const core = flowCore(at("review", "other_agent", { missing }));
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    const box = within(await strip());
    const current = box.getAllByRole("listitem").filter((x) => x.getAttribute("aria-current") === "step");
    expect(current.map((x) => x.textContent)).toEqual(["4Review"]);
    expect(box.getByRole("status").textContent).toContain("did not build it");
    expect(box.getByText("no review yet")).toBeTruthy();
    expect(document.querySelectorAll(".sd-topic .sd-btn-primary")).toHaveLength(1);
    fireEvent.click(box.getByRole("button", { name: "Ask for a review" }));
    await waitFor(() => expect(core.chat).toEqual(["core wrote step"]));
    // AC-10: a finished step says so in words, and the log tells how it was approved.
    expect(box.getAllByText("done")).toHaveLength(3);
    expect(box.getByText(/written down by an agent/)).toBeTruthy();
    expect(core.calls.some((c) => c.method === "insight.approve")).toBe(false);
  });

  it("AC-9: shows what will be approved, asks once, then moves on without a reload", async () => {
    const core = flowCore(at("approve_final", "human", { gate: "final", subject: "abcdef1234567" }), () => at("done", "nobody"));
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    fireEvent.click(within(await strip()).getByRole("button", { name: "Review and approve" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Approve this result?" }));
    expect(dialog.getByText("abcdef12")).toBeTruthy();
    expect(dialog.getByText("CHK-RL-05")).toBeTruthy();
    expect(dialog.getByText(/Reviewed by Codex/)).toBeTruthy();
    expect(core.calls.some((c) => c.method === "insight.approve")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await waitFor(async () => expect(within(await strip()).getByRole("status").textContent).toBe("Every step is done."));
    const sent = core.calls.filter((c) => c.method === "insight.approve").map((c) => c.params);
    expect(sent).toEqual([{ project: PROJECT, topic: "RL", gate: "final", subject: "abcdef1234567" }]);
    expect(core.chat).toEqual([]);
  });

  it("AC-8: an issue or MR drawer shows the same strip and keeps one main action", async () => {
    const core = flowCore(at("verify", "agent"));
    render(
      <HostProvider host={core.host}>
        <I18nProvider locale="en">
          <InsightForRef refs={["demo#12"]} />
        </I18nProvider>
      </HostProvider>,
    );
    const box = within(await strip());
    expect(box.getByRole("status").textContent).toBe("The agent has checks to verify.");
    expect([...document.querySelectorAll(".sd-btn-primary")].map((x) => x.textContent)).toEqual(["Give to the agent"]);
  });

  const FINAL = { gate: "final", subject: "abcdef1234567" };
  /** Answer one method differently; everything else still goes to the core above. */
  function when(core: ReturnType<typeof flowCore>, method: string, answer: (p: Record<string, unknown>) => unknown) {
    const base = core.host.invoke;
    core.host.invoke = async <T,>(m: string, p: Record<string, unknown> = {}): Promise<T> =>
      m === method ? ((await answer(p)) as T) : base<T>(m, p);
  }
  const openDialog = async () => {
    fireEvent.click(within(await strip()).getByRole("button", { name: "Review and approve" }));
    return within(await screen.findByRole("dialog", { name: "Approve this result?" }));
  };

  it("a refused approval says why once, closes, and can be tried again", async () => {
    const core = flowCore(at("approve_final", "human", FINAL));
    const sent: unknown[] = [];
    when(core, "insight.approve", (p) => {
      sent.push(p.subject);
      if (sent.length === 1) throw new Error("the topic changed after it was shown");
      return { flow: at("done", "nobody") };
    });
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    fireEvent.click((await openDialog()).getByRole("button", { name: "Approve" }));
    expect(await screen.findAllByText(/changed after it was shown/)).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Approve this result?" })).toBeNull();
    fireEvent.click((await openDialog()).getByRole("button", { name: "Approve" }));
    await waitFor(async () => expect(within(await strip()).getByRole("status").textContent).toBe("Every step is done."));
    expect(sent).toEqual([FINAL.subject, FINAL.subject]);
  });

  it("sends the subject that was shown, once, even when the state moves under the dialog", async () => {
    const core = flowCore(at("approve_final", "human", FINAL));
    const sent: unknown[] = [];
    let finish: (x: unknown) => void = () => undefined;
    when(core, "insight.approve", (p) => {
      sent.push(p.subject);
      return new Promise((r) => (finish = r));
    });
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    const dialog = await openDialog();
    when(core, "insight.gate", () => ({ topic: "RL", flow: at("approve_final", "human", { ...FINAL, subject: "fffffff7654321" }) }));
    fireEvent.focus(window);
    const yes = dialog.getByRole("button", { name: "Approve" });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(sent).toHaveLength(1));
    finish({ flow: at("done", "nobody") });
    await waitFor(async () => expect(within(await strip()).getByRole("status").textContent).toBe("Every step is done."));
    expect(sent).toEqual([FINAL.subject]);
  });

  it("an unreadable flow leaves the page usable and can be tried again", async () => {
    const core = flowCore(at("verify", "agent"));
    let down = true;
    when(core, "insight.gate", () => {
      if (down) throw new Error("unknown method");
      return { topic: "RL", flow: at("verify", "agent") };
    });
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    expect(await screen.findByText(/could not be read here: unknown method/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Checks/ })).toBeTruthy();
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(within(await strip()).getByRole("status").textContent).toBe("The agent has checks to verify.");
  });

  it("looks again when the person returns, and a slow older answer never wins", async () => {
    const core = flowCore(at("verify", "agent"));
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    await strip();
    let slow: (x: unknown) => void = () => undefined;
    when(core, "insight.gate", () => new Promise((r) => (slow = r)));
    fireEvent.focus(window);
    const first = slow;
    when(core, "insight.gate", () => ({ topic: "RL", flow: at("review", "other_agent") }));
    fireEvent.focus(window);
    await waitFor(async () => expect(within(await strip()).getByRole("status").textContent).toContain("did not build it"));
    first({ topic: "RL", flow: at("build", "agent") });
    await new Promise((r) => setTimeout(r, 20));
    expect(within(await strip()).getByRole("status").textContent).toContain("did not build it");
  });

  it("when core cannot write the prompt, the person sees why and the chat stays empty", async () => {
    const core = flowCore(at("verify", "agent"));
    when(core, "insight.flowPrompt", () => {
      throw new Error("no readable topic RL");
    });
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    fireEvent.click(within(await strip()).getByRole("button", { name: "Give to the agent" }));
    expect(await screen.findAllByText("no readable topic RL")).toHaveLength(1);
    expect(core.chat).toEqual([]);
  });

  it("a topic without a flow shows no strip and asks the gate nothing", async () => {
    const core = fakeCore({ composer: true });
    renderApp(core.host, "#/insight?topic=login-rate-limit");
    await screen.findByRole("tab", { name: /Checks/ });
    expect(screen.queryByRole("region", { name: "Project flow" })).toBeNull();
    expect(core.calls.some((c) => c.method === "insight.gate")).toBe(false);
  });
});

describe("missing project guidance", () => {
  const noProjectHost = (projectPicker: boolean): HostPort => ({
    ...fakeCore().host,
    capabilities: { surfaces: ["page"], composer: "send", projectPicker },
    project: () => null,
  });

  it("InsightForRef explains why Insight and Ship are unavailable when no project is picked", () => {
    localStorage.clear();
    render(
      <HostProvider host={noProjectHost(true)}>
        <I18nProvider locale="en">
          <InsightForRef refs={["demo#12"]} />
        </I18nProvider>
      </HostProvider>,
    );
    const box = screen.getByRole("region", { name: "Insight" });
    expect(within(box).getByText(/No project selected/)).toBeTruthy();
    expect(within(box).getByRole("link", { name: "Pick a project" }).getAttribute("href")).toBe("#/insight?pick=1");
  });

  it("InsightForRef stays quiet when the host does not allow picking projects", () => {
    localStorage.clear();
    const { container } = render(
      <HostProvider host={noProjectHost(false)}>
        <I18nProvider locale="en">
          <InsightForRef refs={["demo#12"]} />
        </I18nProvider>
      </HostProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows a dismissible project prompt on startup and keeps the sidebar link afterwards", async () => {
    localStorage.clear();
    renderApp(noProjectHost(true), "#/");
    const prompt = await screen.findByRole("region", { name: "Pick a project" });
    expect(within(prompt).getByText(/enable Ship with agent/)).toBeTruthy();
    expect(within(prompt).getByRole("link", { name: "Pick a project" }).getAttribute("href")).toBe("#/insight?pick=1");

    fireEvent.click(within(prompt).getByRole("button", { name: "Not now" }));
    expect(localStorage.getItem("seamdeck.insight.projectPromptDismissed")).toBe("1");
    // The banner can be on screen before it subscribes to the dismissal, so it may leave a tick later.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Pick a project" })).toBeNull());

    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("link", { name: "Pick a project" }).getAttribute("href")).toBe("#/insight?pick=1");
  });
});
