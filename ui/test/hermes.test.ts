import { describe, expect, it, vi } from "vitest";
import { hermesHost } from "../src/host/hermes";

function bridge() {
  return {
    request: vi.fn(async ({ id }: { id: number }) => ({ id, result: { host: "hermes" } }) as unknown),
    project: () => "/fixture/repo",
    onProject: vi.fn(() => () => undefined),
    locale: () => "vi-VN",
    onLocale: vi.fn(() => () => undefined),
    insert: vi.fn(async (_text: string) => true),
    open: vi.fn(),
  };
}

describe("Hermes HostPort", () => {
  it("forwards JSON-RPC; project and locale are supplied by the host", async () => {
    const sdk = bridge();
    const port = hermesHost(sdk);
    expect(port.capabilities).toEqual({ surfaces: ["page"], composer: "insert", projectPicker: true });
    expect(port.project()).toBe("/fixture/repo");
    expect(port.locale()).toBe("vi-VN");
    await expect(port.invoke("ping")).resolves.toEqual({ host: "hermes" });
    expect(sdk.request).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, method: "ping", params: {} });
  });

  it("preserves the core error kind and rejects a crossed reply", async () => {
    const sdk = bridge();
    sdk.request.mockResolvedValueOnce({ id: 1, error: { code: -32003, data: { kind: "PermissionError" }, message: "Read only" } });
    sdk.request.mockResolvedValueOnce({ id: 1, result: "not yours" });
    const port = hermesHost(sdk);
    await expect(port.invoke("work.http")).rejects.toMatchObject({ kind: "PermissionError", message: "Read only" });
    await expect(port.invoke("ping")).rejects.toMatchObject({ kind: "Bridge" });
  });

  it("inserts a draft and fails explicitly if no chat can take it", async () => {
    const sdk = bridge();
    const port = hermesHost(sdk);
    await port.addToChat?.("Ship fixture #1");
    expect(sdk.insert).toHaveBeenCalledExactlyOnceWith("Ship fixture #1");
    sdk.insert.mockResolvedValueOnce(false);
    await expect(port.addToChat?.("draft only")).rejects.toMatchObject({ kind: "ComposerUnavailable" });
  });
});
