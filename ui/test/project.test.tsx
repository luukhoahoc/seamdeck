import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PickProject, useProject } from "../src/core/project";
import { HostProvider } from "../src/host/context";
import type { HostPort } from "../src/host/port";

function fakeHost(answers: (method: string, params: Record<string, unknown>) => unknown, open: string | null = null) {
  let project = open;
  const listeners = new Set<() => void>();
  const host: HostPort = {
    id: "web",
    capabilities: { surfaces: ["page"], composer: "none", projectPicker: true },
    project: () => project,
    onProjectChange: (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    locale: () => "en",
    openUrl: () => undefined,
    invoke: (async (method: string, params: Record<string, unknown> = {}) => answers(method, params)) as HostPort["invoke"],
  };
  const move = (to: string) => {
    project = to;
    listeners.forEach((cb) => cb());
  };
  return { host, move };
}

const found = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/work/p${i}`, name: `p${i}`, sources: ["codex", "claude-code"], worktree: false }));

function pick(host: HostPort) {
  const done: Array<string | null> = [];
  render(
    <HostProvider host={host}>
      <PickProject onDone={(p) => done.push(p)} />
    </HostProvider>,
  );
  return done;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("Picking a project", () => {
  it("offers the repositories the agents know, the first rows first, and opens the one picked", async () => {
    const { host } = fakeHost((_, params) => (params.project ? { roots: [params.project], partial: false } : { projects: found(9) }));
    const done = pick(host);
    const row = await screen.findByRole("button", { name: /p0/ });
    expect(within(row).getByText("Codex · Claude Code")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /p8/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    fireEvent.click(screen.getByRole("button", { name: /p8/ }));
    await waitFor(() => expect(done).toEqual(["/work/p8"]));
  });

  it("the OS picker adds every repository inside the chosen folder; cancelling adds none", async () => {
    let folder: string | null = null;
    const { host } = fakeHost((method, params) => {
      if (method === "files.pickDir") return { path: folder };
      return params.project === "/suite" ? { roots: ["/suite/a", "/suite/b"], partial: false } : { projects: [] };
    });
    const done = pick(host);
    const add = await screen.findByRole("button", { name: "Add folder" });
    await act(async () => fireEvent.click(add));
    expect(done).toEqual([]);
    folder = "/suite";
    await act(async () => fireEvent.click(add));
    await waitFor(() => expect(done).toEqual(["/suite/a"]));
    expect(JSON.parse(localStorage.getItem("seamdeck.insight.pinned") ?? "[]")).toEqual(["/suite/a", "/suite/b"]);
  });

  it("pages follow the repository the host now names", () => {
    const { host, move } = fakeHost(() => ({}), "/work/app");
    const Show = () => <output>{useProject()[0]}</output>;
    render(
      <HostProvider host={host}>
        <Show />
      </HostProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("/work/app");
    act(() => move("/work/next"));
    expect(screen.getByRole("status").textContent).toBe("/work/next");
  });
});
