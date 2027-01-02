import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostProvider } from "../src/host/context";
import type { HostPort } from "../src/host/port";
import { CompoundPage } from "../src/insight/CompoundPage";
import { CompoundForRef } from "../src/insight/CompoundForRef";

const PROJECT = "/work/shop";
const RECORD = {
  record: {
    id: "L-aabbcc", at: "2027-01-01", observed_commit: null,
    draft: { kind: "lesson", title: "Keep the original quote", why: "The customer approved it", applies: "Approved drafts", not_applies: "New orders", evidence: "Reproduced on reopen", reference: "#19", anchors: [{ path: "src/orders.ts" }] },
  },
  status: "suspect", reason: "Anchor changed",
};

function fixture(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: string[] = [];
  const host: HostPort = {
    id: "test-host",
    capabilities: { surfaces: ["page"], composer: "none" },
    project: () => PROJECT,
    locale: () => "en",
    openUrl: () => undefined,
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      expect(params.project).toBe(PROJECT);
      calls.push(method);
      return handler(method, params) as T;
    },
  };
  function Harness() {
    const [params, setParams] = useState(new URLSearchParams());
    const update = (patch: Record<string, string | null>) => setParams((old) => {
      const next = new URLSearchParams(old);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      return next;
    });
    return <HostProvider host={host}><CompoundPage params={params} setParams={update} lead={null} canWrite={false}/></HostProvider>;
  }
  render(<Harness/>);
  return calls;
}

afterEach(cleanup);

describe("Compound panel", () => {
  it("shows changed anchors while a read-only host never gets write or cleanup controls", async () => {
    const calls = fixture(() => ({ entries: [RECORD], legacy_found: true }));
    await screen.findByText("Anchor changed");
    expect(screen.queryByRole("button", { name: "Copy refresh prompt" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy migration preview command" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Needs refresh" }));
    expect(screen.getByRole("heading", { name: "Keep the original quote" })).toBeTruthy();
    expect(calls).toEqual(["compound.list"]);
  });

  it("does not show empty records after a failure and retries only on demand", async () => {
    let count = 0;
    fixture(() => {
      count += 1;
      if (count === 1) throw new Error("Malformed record");
      return { entries: [], legacy_found: false };
    });
    await screen.findByRole("alert");
    expect(screen.queryByText("No decisions or lessons yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No decisions or lessons yet");
  });

  it("uses Compound for tracker references without reading the old topic", async () => {
    const calls: string[] = [];
    const host: HostPort = {
      id: "test-host", project: () => PROJECT, locale: () => "en", openUrl: () => undefined,
      capabilities: { surfaces: ["page"], composer: "none" },
      async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        calls.push(method);
        expect(params).toEqual({ project: PROJECT, refs: ["shop#19"] });
        return { records: [{ id: "D-aabbcc", title: "Preserve signature", kind: "decision" }] } as T;
      },
    };
    render(<HostProvider host={host}><CompoundForRef project={PROJECT} refs={["shop#19"]}/></HostProvider>);
    const link = await screen.findByRole("link", { name: "D-aabbcc Preserve signature" });
    expect(link.getAttribute("href")).toContain("ci=D-aabbcc");
    expect(calls).toEqual(["compound.forRef"]);
  });

  it("moves between route steps without hiding the unselected steps", async () => {
    fixture((method) => {
      if (method === "compound.list") return { entries: [], legacy_found: false };
      return { text: "two edges", seeds: ["src/a.ts", "src/c.ts"], links: [
        { from: "src/a.ts", to: "src/b.ts", reason: "first import" },
        { from: "src/b.ts", to: "src/c.ts", reason: "second import" },
      ] };
    });
    fireEvent.click(screen.getByRole("button", { name: "Path" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "src/a.ts" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "src/c.ts" } });
    fireEvent.click(screen.getByRole("button", { name: "Find path" }));
    await screen.findByText("Step 1 of 2");
    const next = screen.getByRole("button", { name: "Next step" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByText("Step 2 of 2")).toBeTruthy();
    expect(screen.getByText("second import").closest("li")?.getAttribute("aria-current")).toBe("step");
    expect(screen.getByText("first import")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(screen.getByText("Step 1 of 2")).toBeTruthy();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Play route" }));
      fireEvent.click(screen.getByRole("button", { name: "Pause route" }));
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(screen.getByText("Step 1 of 2")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Play route" }));
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(screen.getByText("Step 2 of 2")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Pause route" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the same bounded route and reasons as the agent", async () => {
    const calls = fixture((method, params) => {
      if (method === "compound.list") return { entries: [], legacy_found: false };
      expect(params).toMatchObject({ from: "src/a.ts", to: "src/b.ts" });
      return { text: "src/a.ts → src/b.ts", seeds: ["src/a.ts", "src/b.ts"], links: [{ from: "src/a.ts", to: "src/b.ts", reason: "imports, src/a.ts:3" }] };
    });
    fireEvent.click(screen.getByRole("button", { name: "Path" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "src/a.ts" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "src/b.ts" } });
    fireEvent.click(screen.getByRole("button", { name: "Find path" }));
    await screen.findByText("imports, src/a.ts:3");
    expect(screen.getByText("src/a.ts → src/b.ts")).toBeTruthy();
    expect(screen.getByText("21 bytes")).toBeTruthy();
    expect(calls).toEqual(["compound.list", "compound.path"]);
  });
});
