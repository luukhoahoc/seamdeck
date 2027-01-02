import { describe, expect, it, vi } from "vitest";
import { vscodeHost, type VsCodeApi } from "../src/host/vscode";

function createBridge() {
  const postMessage = vi.fn();
  const host = vscodeHost({ postMessage } as VsCodeApi);
  const send = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data }));
  const initialize = (overrides: Record<string, unknown> = {}) => send({
    type: "init", host: "vscode", project: "/repo", locale: "en", mode: "page", hash: "#/insight", ...overrides,
  });
  return { host, postMessage, send, initialize };
}

describe("VS Code HostPort", () => {
  it("routes initialization, core RPC, project updates, and navigation over messages", async () => {
    const { host, postMessage, send, initialize } = createBridge();
    expect(postMessage).toHaveBeenCalledWith({ type: "ready" });
    const result = host.invoke<{ ok: boolean }>("compound.list", { project: "/repo" });
    initialize();
    await Promise.resolve();
    expect(window.location.hash).toBe("#/insight");
    expect(postMessage).toHaveBeenCalledWith({ type: "rpc", id: 1, method: "compound.list", params: { project: "/repo" } });
    send({ type: "reply", id: 1, result: { ok: true } });
    await expect(result).resolves.toEqual({ ok: true });

    let changed = 0;
    host.onProjectChange?.(() => changed++);
    send({ type: "project", project: "/other" });
    expect(host.project()).toBe("/other");
    expect(changed).toBe(1);
    send({ type: "navigate", hash: "#/settings" });
    expect(window.location.hash).toBe("#/settings");
    expect(host.surface?.mode).toBe("page");
    host.surface?.toggle();
    expect(postMessage).toHaveBeenCalledWith({ type: "toggle", hash: "#/settings" });
  });
  it("waits for init and exposes the host identity, project, locale, and surface mode", async () => {
    const { host, initialize } = createBridge();
    expect(host.id).toBe("vscode");
    expect(host.project()).toBeNull();
    initialize({ host: "forked-vscode", project: "/workspace", locale: "vi-VN", mode: "panel" });
    await host.ready;
    expect(host.id).toBe("forked-vscode");
    expect(host.project()).toBe("/workspace");
    expect(host.locale()).toBe("vi-VN");
    expect(host.surface?.mode).toBe("panel");
    expect(host.capabilities.surfaces).toEqual(["pane"]);
  });
  it("preserves core errors and restricts external actions", async () => {
    const { host, postMessage, send, initialize } = createBridge();
    const result = host.invoke("compound.list");
    const rejection = expect(result).rejects.toMatchObject({ code: 17, kind: "ReadOnly", message: "denied" });
    initialize();
    await Promise.resolve();
    send({ type: "reply", id: 1, error: { code: 17, message: "denied", data: { kind: "ReadOnly" } } });
    await rejection;

    host.openUrl("javascript:alert(1)", true);
    host.openUrl("https://example.test", true);
    host.openFile("../secret");
    host.openFile("docs/why/topic.md", 4);
    expect(postMessage).toHaveBeenCalledWith({ type: "openUrl", url: "https://example.test" });
    expect(postMessage).toHaveBeenCalledWith({ type: "openFile", path: "docs/why/topic.md", line: 4 });
    expect(postMessage).not.toHaveBeenCalledWith({ type: "openFile", path: "../secret" });
  });
});
