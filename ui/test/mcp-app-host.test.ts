import { describe, expect, it, vi } from "vitest";
import { CoreError } from "../src/host/port";
import { ensureStorage, mcpAppHost, type McpAppBridge, type ToolResult } from "../src/host/mcpApp";

const text = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

function bridge(callTool: McpAppBridge["callTool"]): McpAppBridge & { openLink: ReturnType<typeof vi.fn> } {
  return {
    callTool,
    openLink: vi.fn(async () => undefined),
    locale: () => "vi-VN",
    onLocale: () => () => undefined,
  };
}

describe("mcpAppHost", () => {
  it("sends every core command through the seamdeck_rpc tool and unwraps the result", async () => {
    const callTool = vi.fn(async () => text({ result: { ok: 1 } }));
    const host = mcpAppHost(bridge(callTool), "antigravity", "/work/app");
    await expect(host.invoke("compound.list", { project: "/work/app" })).resolves.toEqual({ ok: 1 });
    expect(callTool).toHaveBeenCalledWith("seamdeck_rpc", { method: "compound.list", params: { project: "/work/app" } });
    await host.invoke("ping");
    expect(callTool).toHaveBeenLastCalledWith("seamdeck_rpc", { method: "ping", params: {} });
  });

  it("is the host id the server runs core as, with the project picker and no chat insert", () => {
    const host = mcpAppHost(bridge(vi.fn()), "antigravity", "/work/app");
    expect(host.id).toBe("antigravity");
    expect(host.capabilities).toEqual({ surfaces: ["page"], composer: "none", projectPicker: true });
    expect(host.addToChat).toBeUndefined();
    expect(host.project()).toBe("/work/app");
    expect(host.locale()).toBe("vi-VN");
  });

  it("sends text to the chat only when the host takes messages, and says it can only send", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const host = mcpAppHost({ ...bridge(vi.fn()), sendMessage }, "claude-desktop", null);
    expect(host.capabilities.composer).toBe("send");
    await host.addToChat?.("the brief");
    expect(sendMessage).toHaveBeenCalledWith("the brief");
  });

  it("puts text in the chat box without sending it when the host keeps drafts", async () => {
    const sendMessage = vi.fn(async () => undefined);
    const draftMessage = vi.fn(async () => undefined);
    const host = mcpAppHost({ ...bridge(vi.fn()), sendMessage, draftMessage }, "codex", null);
    expect(host.capabilities.composer).toBe("insert");
    await host.addToChat?.("the brief");
    expect(draftMessage).toHaveBeenCalledWith("the brief");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("turns a core error into the CoreError the UI switches on", async () => {
    const host = mcpAppHost(
      bridge(async () => ({ ...text({ error: { code: -32001, message: "write is off", data: { kind: "Permission" } } }), isError: true })),
      "antigravity",
      null,
    );
    const failure = await host.invoke("work.cli", {}).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(CoreError);
    expect(failure).toMatchObject({ code: -32001, kind: "Permission", message: "write is off" });
  });

  it("reports a broken bridge, an empty reply and non-JSON text as a Bridge error", async () => {
    const down = mcpAppHost(bridge(async () => Promise.reject(new Error("server closed"))), "antigravity", null);
    await expect(down.invoke("ping")).rejects.toMatchObject({ kind: "Bridge", message: "server closed" });
    const empty = mcpAppHost(bridge(async () => ({ content: [] })), "antigravity", null);
    await expect(empty.invoke("ping")).rejects.toMatchObject({ kind: "Bridge" });
    const junk = mcpAppHost(bridge(async () => ({ content: [{ type: "text", text: "not json" }] })), "antigravity", null);
    await expect(junk.invoke("ping")).rejects.toMatchObject({ kind: "Bridge", message: "not json" });
  });

  it("opens only http(s) links, through the embedding app", () => {
    const b = bridge(vi.fn());
    const host = mcpAppHost(b, "antigravity", null);
    host.openUrl("javascript:alert(1)", true);
    host.openUrl("file:///etc/passwd", false);
    expect(b.openLink).not.toHaveBeenCalled();
    host.openUrl("https://gitlab.example/mr/1", true);
    expect(b.openLink).toHaveBeenCalledWith("https://gitlab.example/mr/1");
  });
});

describe("ensureStorage", () => {
  it("replaces storage that throws with an in-memory one and leaves working storage alone", () => {
    const blocked = {} as Window;
    for (const key of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(blocked, key, {
        configurable: true,
        get() {
          throw new DOMException("denied", "SecurityError");
        },
      });
    }
    ensureStorage(blocked);
    blocked.localStorage.setItem("a", "1");
    expect(blocked.localStorage.getItem("a")).toBe("1");
    expect(blocked.sessionStorage.getItem("a")).toBeNull();
    blocked.localStorage.removeItem("a");
    expect(blocked.localStorage.length).toBe(0);

    const before = window.localStorage;
    ensureStorage(window);
    expect(window.localStorage).toBe(before);
  });
  it("follows the repository the agent names: polls app.info, notifies on a change, stops when unsubscribed", async () => {
    vi.useFakeTimers();
    try {
      let project: string | null = "/work/app";
      const callTool = vi.fn(async () => text({ result: { host: "antigravity", project } }));
      const host = mcpAppHost(bridge(callTool), "antigravity", "/work/app", 1000);
      const changed = vi.fn();
      const off = host.onProjectChange?.(changed) ?? (() => undefined);
      await vi.advanceTimersByTimeAsync(1000);
      expect(changed).not.toHaveBeenCalled();
      expect(host.project()).toBe("/work/app");
      project = "/work/other";
      await vi.advanceTimersByTimeAsync(1000);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(host.project()).toBe("/work/other");
      project = null; // the server knowing nothing never clears the page's repository
      await vi.advanceTimersByTimeAsync(1000);
      expect(host.project()).toBe("/work/other");
      off();
      const calls = callTool.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(callTool.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });
});
