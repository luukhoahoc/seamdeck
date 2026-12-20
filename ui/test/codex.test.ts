import { describe, expect, it, vi } from "vitest";
import { memoryRoutes, parseRoute } from "../src/app/route";
import { codexHost } from "../src/host/codex";
import { CoreError } from "../src/host/port";
import { scopeCss } from "../scripts/scope-css.mjs";

const bridge = (over: Record<string, unknown> = {}) => ({
  call: vi.fn(async () => ({ ok: 1 })),
  addToChat: vi.fn(async () => true),
  project: () => "/repo",
  onProject: () => () => {},
  locale: () => "vi-VN",
  ...over,
});

describe("Codex host", () => {
  it("runs core commands through the CDP bridge and keeps core's error kind", async () => {
    const b = bridge();
    const h = codexHost(b, null);
    await h.invoke("work.config.get", { a: 1 });
    expect(b.call).toHaveBeenCalledWith("rpc", { method: "work.config.get", params: { a: 1 } });
    b.call.mockRejectedValueOnce(Object.assign(new Error("no"), { code: -32010, kind: "Forbidden", message: "write is off" }));
    const err = await h.invoke("work.http").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreError);
    expect((err as CoreError).kind).toBe("Forbidden");
  });

  it("follows the page/panel switch of the Codex window live, and asks it to move", () => {
    let mode: "page" | "panel" = "page";
    const subs = new Set<() => void>();
    const toggle = vi.fn(() => {
      mode = mode === "page" ? "panel" : "page";
      subs.forEach((cb) => cb());
    });
    const h = codexHost(bridge({ surface: { mode: () => mode, toggle, onChange: (cb: () => void) => (subs.add(cb), () => subs.delete(cb)) } }), null);
    const seen = vi.fn();
    const off = h.onSurfaceChange!(seen);
    expect(h.surface?.mode).toBe("page");
    h.surface!.toggle();
    expect(toggle).toHaveBeenCalledOnce();
    expect(h.surface?.mode).toBe("panel");
    expect(seen).toHaveBeenCalledOnce();
    off();
    h.surface!.toggle();
    expect(seen).toHaveBeenCalledOnce();
  });

  it("has no surface switch when the injected script offers none", () => {
    expect(codexHost(bridge(), null).surface).toBeUndefined();
  });

  it("inserts into the chat box, and copies when there is none (BR-X04)", async () => {
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    const b = bridge({ addToChat: vi.fn(async () => false) });
    await codexHost(b, null).addToChat?.("hi");
    expect(write).toHaveBeenCalledWith("hi");
  });

  it("hands the views the Codex plugins kept to core once (AC-W07)", async () => {
    const store = new Map([["omp.work.connections", "[{\"id\":\"c\"}]"], ["omp.work.active", "v1"]]);
    const s = { getItem: (k: string) => store.get(k) ?? null } as Storage;
    expect(await codexHost(bridge(), s).legacyWork?.()).toEqual({ connections: [{ id: "c" }], views: null, active: "v1" });
    expect(await codexHost(bridge(), { getItem: () => null } as unknown as Storage).legacyWork?.()).toBeNull();
  });
});

describe("routes in memory", () => {
  it("never touch the host page's URL", () => {
    const before = window.location.href;
    const r = memoryRoutes("#/insight");
    r.go("#/v/a?layout=board", false);
    r.go("#/settings/hosts", true);
    expect(parseRoute(r.get())).toEqual({ page: "settings", tab: "hosts" });
    expect(r.back()).toBe(true);
    expect(parseRoute(r.get()).page).toBe("insight");
    expect(window.location.href).toBe(before);
  });
});

describe("scoped stylesheet", () => {
  it("puts every rule under .sd-scope and narrow-screen rules on the surface width", () => {
    const out: string = scopeCss(`:root { --a: 1 } html, body { height: 100% } * { box-sizing: border-box }
      .x, .y:hover { color: red } @media (prefers-color-scheme: dark) { :root { --a: 2 } }
      @container (max-width: 840px) { .topic { display: flex } }
      @media (max-width: 720px) { .x { display: none } } @keyframes k { from { opacity: 0 } }`);
    expect(out).toContain(".sd-scope { --a: 1 }");
    expect(out).toContain(".sd-scope, .sd-scope { height: 100% }");
    expect(out).toContain(".sd-scope, .sd-scope * {");
    expect(out).toContain(".sd-scope .x, .sd-scope .y:hover {");
    expect(out).toContain("@media (prefers-color-scheme: dark) {\n.sd-scope { --a: 2 }");
    expect(out).toContain("@container sd (max-width: 720px) {\n.sd-scope .x {");
    expect(out).toContain("@container (max-width: 840px) {\n.sd-scope .topic {");
    expect(out).toContain("@keyframes k {");
    expect(out).not.toMatch(/(^|[\s}])(html|body|:root)\b/);
  });
});
