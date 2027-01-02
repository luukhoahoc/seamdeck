import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App";
import { copyText, copyThen, setClipboardAssist } from "../src/host/clipboard";
import { HostProvider } from "../src/host/context";
import type { HostPort } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import { ClipboardProvider } from "../src/kit/clipboard";
import { resetWorkCache } from "../src/work/load";

const flush = () => act(async () => await new Promise((r) => setTimeout(r, 0)));

function host(id: string, invoke: HostPort["invoke"]): HostPort {
  return {
    id,
    capabilities: { surfaces: ["page"], composer: "none" },
    invoke,
    openUrl: () => undefined,
    project: () => null,
    locale: () => "en",
  };
}

function blockClipboard() {
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async () => {
        throw new DOMException("Write permission denied.", "NotAllowedError");
      },
    },
    configurable: true,
  });
  Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "execCommand");
  localStorage.clear();
});

describe("BR-X14: copying works on every OS, also in a frame without clipboard-write", () => {
  beforeEach(blockClipboard);

  it("asks core to copy when the frame cannot, and says so only when it worked", async () => {
    const invoke = vi.fn(async () => ({ copied: true }) as never);
    render(
      <HostProvider host={host("antigravity", invoke)}>
        <I18nProvider locale="en">
          <ClipboardProvider>
            <span />
          </ClipboardProvider>
        </I18nProvider>
      </HostProvider>,
    );
    const ok = vi.fn();
    await copyThen("the brief\nline two", ok);
    expect(invoke).toHaveBeenCalledWith("os.copy", { text: "the brief\nline two" });
    expect(ok).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the text selected for a manual copy when core cannot copy either, and never says Copied", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("no clipboard tool worked");
    });
    render(
      <HostProvider host={host("antigravity", invoke as HostPort["invoke"])}>
        <I18nProvider locale="en">
          <ClipboardProvider>
            <span />
          </ClipboardProvider>
        </I18nProvider>
      </HostProvider>,
    );
    const ok = vi.fn();
    await act(async () => copyThen("copy me by hand", ok));
    expect(ok).not.toHaveBeenCalled();
    const box = screen.getByRole("dialog").querySelector("textarea") as HTMLTextAreaElement;
    expect(box.value).toBe("copy me by hand");
    expect(box.readOnly).toBe(true);
    expect(screen.getByText(/press (Ctrl|⌘)\+C to copy it/)).toBeTruthy();
    fireEvent.click(screen.getByText("Done"));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the web host never copies on the server (its browser may be on another machine)", async () => {
    const invoke = vi.fn(async () => ({ copied: true }) as never);
    render(
      <HostProvider host={host("web", invoke)}>
        <I18nProvider locale="en">
          <ClipboardProvider>
            <span />
          </ClipboardProvider>
        </I18nProvider>
      </HostProvider>,
    );
    await act(async () => void (await copyText("x")));
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("without any assist it still rejects with the original error", async () => {
    await expect(copyText("x")).rejects.toThrow("Write permission denied.");
  });

  it("an assist is removed when its provider goes away", async () => {
    const off = setClipboardAssist({ os: async () => undefined });
    off();
    await expect(copyText("x")).rejects.toThrow();
  });
});

describe("sidebar toggle", () => {
  const views = [] as unknown[];
  const appHost = (): HostPort =>
    host("web", (async (method: string) => {
      if (method === "ping") return { version: "1.0.0", seamdeck: "0.1.0", host: "web", transport: "web", features: ["work"], capabilities: { write: false } };
      if (method === "work.config.get") return { connections: [], views, active: null, hosts: {} };
      return {};
    }) as HostPort["invoke"]);

  beforeEach(() => {
    window.location.hash = "";
    resetWorkCache();
  });

  const mount = async () => {
    const { container } = render(
      <HostProvider host={appHost()}>
        <I18nProvider locale="en">
          <App />
        </I18nProvider>
      </HostProvider>,
    );
    await waitFor(() => expect(container.querySelector(".sd-app")).toBeTruthy());
    return container.querySelector(".sd-app") as HTMLElement;
  };

  it("the button in the sidebar folds it and the one in the header brings it back", async () => {
    const app = await mount();
    expect(app.dataset.side).toBeUndefined();
    fireEvent.click(screen.getByLabelText("Hide sidebar"));
    expect(app.dataset.side).toBe("folded");
    expect(localStorage.getItem("seamdeck.sidebar")).toBe("closed");
    fireEvent.click(screen.getByLabelText("Show sidebar"));
    expect(app.dataset.side).toBeUndefined();
    expect(localStorage.getItem("seamdeck.sidebar")).toBe("open");
  });

  it("Ctrl+B and ⌘+B both toggle, except while typing", async () => {
    const app = await mount();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(app.dataset.side).toBe("folded");
    fireEvent.keyDown(window, { key: "B", metaKey: true });
    expect(app.dataset.side).toBeUndefined();
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "b", ctrlKey: true });
    expect(app.dataset.side).toBeUndefined();
    input.remove();
  });

  it("remembers a folded sidebar across a reload", async () => {
    localStorage.setItem("seamdeck.sidebar", "closed");
    const app = await mount();
    expect(app.dataset.side).toBe("folded");
  });

  it("a narrow page (side panel) opens the sidebar as a sheet that has its own close button", async () => {
    const app = await mount();
    fireEvent.click(screen.getByLabelText("Menu"));
    expect(app.dataset.nav).toBe("open");
    fireEvent.click(screen.getByLabelText("Close menu"));
    expect(app.dataset.nav).toBe("closed");
  });

  it("a host that has a side panel gets a button that moves the page there, and back", async () => {
    const toggle = vi.fn();
    const h = { ...appHost(), surface: { mode: "page" as const, toggle } };
    const { container } = render(
      <HostProvider host={h}>
        <I18nProvider locale="en">
          <App />
        </I18nProvider>
      </HostProvider>,
    );
    await waitFor(() => expect(container.querySelector(".sd-app")).toBeTruthy());
    fireEvent.click(screen.getAllByLabelText("Open as side panel")[0] as HTMLElement);
    expect(toggle).toHaveBeenCalledOnce();
    cleanup();
    const back = { ...appHost(), surface: { mode: "panel" as const, toggle } };
    render(
      <HostProvider host={back}>
        <I18nProvider locale="en">
          <App />
        </I18nProvider>
      </HostProvider>,
    );
    await waitFor(() => expect(screen.getAllByLabelText("Open as full page").length).toBeGreaterThan(0));
  });

  it("a host without a side panel shows no such button", async () => {
    await mount();
    expect(screen.queryByLabelText("Open as side panel")).toBeNull();
  });
});
