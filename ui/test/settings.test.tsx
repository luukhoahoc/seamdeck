import type { Connection } from "@schema/Connection";
import type { HostSettings } from "@schema/HostSettings";
import type { View } from "@schema/View";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostProvider } from "../src/host/context";
import { CoreError, type HostPort } from "../src/host/port";
import { I18nProvider, createT } from "../src/i18n";
import { en } from "../src/i18n/en";
import { vi as viCatalog } from "../src/i18n/vi";
import { SettingsPage } from "../src/settings/SettingsPage";
import { resetWhoami } from "../src/work/ui/useWhoami";

afterEach(() => {
  cleanup();
  resetWhoami();
});

/** A fake core: keeps work.json in memory, applies the two rules the tests need. */
function fakeHost(seed: { connections?: Connection[]; views?: View[]; hosts?: Record<string, HostSettings> } = {}) {
  const state = {
    connections: seed.connections ?? [],
    views: seed.views ?? [],
    active: null as string | null,
    hosts: seed.hosts ?? {},
    audit: [] as Array<Record<string, unknown>>,
  };
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const problems = (d: { connections: Connection[]; views: View[] }) => {
    const out: string[] = [];
    for (const c of d.connections) {
      if (!c.name.trim()) out.push("a connection needs a name");
      if (c.via === "token" && !/^[A-Z_][A-Z0-9_]*$/.test(c.tokenEnv)) out.push(`connection "${c.name}": name the environment variable`);
    }
    for (const v of d.views) if (v.kind === "pipelines" && v.scope === "group") out.push(`view "${v.name}": pipelines need one project`);
    return out;
  };
  const host: HostPort = {
    id: "web",
    capabilities: { surfaces: ["page"], composer: "none" },
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, params });
      const r = ((): unknown => {
        switch (method) {
          case "ping":
            return { version: "1.0.0", seamdeck: "0.1.0", host: "web", transport: "web", features: ["work", "insight"], capabilities: { write: false } };
          case "work.config.get":
            return { connections: state.connections, views: state.views, active: state.active, hosts: state.hosts };
          case "work.config.set": {
            const d = params as unknown as { connections: Connection[]; views: View[]; active: string | null; dryRun?: boolean };
            const p = problems(d);
            if (d.dryRun) return { saved: false, problems: p };
            if (p.length) throw new CoreError(-32602, "InvalidParams", p.join("; "));
            Object.assign(state, { connections: d.connections, views: d.views, active: d.active });
            return { saved: true };
          }
          case "work.host.set": {
            const id = params.host as string;
            const h = { ...(state.hosts[id] ?? { write: false }) };
            if (typeof params.write === "boolean") h.write = params.write;
            state.hosts = { ...state.hosts, [id]: h };
            state.audit.push({ at: 1796963000, by: "web", host: id, ...h });
            return { host: id, ...h };
          }
          case "work.check":
            return { connections: state.connections.map((c) => ({ id: c.id, ready: c.via === "cli", problem: c.via === "cli" ? null : `${c.tokenEnv} is not set` })) };
          case "work.audit.list":
            return { entries: state.audit };
          case "work.cli": {
            const path = (params.args as string[]).find((a) => a.includes("/labels?")) ?? "";
            if (!path) return { output: "[]" };
            const names = ["STATUS::TODO", "STATUS::DOING", "STATUS::REVIEW", "bug", "frontend"];
            return { output: JSON.stringify(path.includes("page=1") ? names.map((name) => ({ name, color: "#336699" })) : []) };
          }
          default:
            throw new CoreError(-32601, "MethodNotFound", method);
        }
      })();
      return r as T;
    },
    openUrl: () => undefined,
    project: () => null,
    locale: () => "en",
  };
  return { host, state, calls };
}

function renderPage(host: HostPort, locale = "en", tab?: "connections" | "views" | "hosts" | "agent" | "about") {
  return render(
    <HostProvider host={host}>
      <I18nProvider locale={locale}>
        <SettingsPage {...(tab ? { tab } : {})} />
      </I18nProvider>
    </HostProvider>,
  );
}

const gitlab: Connection = { id: "c1", name: "Work GitLab", platform: "gitlab", via: "cli", host: "gitlab.example.com", tokenEnv: "" };

describe("i18n (AC-X08)", () => {
  it("falls back to English for a missing key, never shows the key", () => {
    const t = createT("vi-VN");
    expect(t("common.save")).toBe("Lưu");
    // The catalogs are complete; take a key out to see the per-key fallback.
    const kept = viCatalog["view.kind.issues"];
    delete viCatalog["view.kind.issues"];
    try {
      expect(t("view.kind.issues")).toBe(en["view.kind.issues"]);
    } finally {
      viCatalog["view.kind.issues"] = kept;
    }
    expect(createT("fr")("common.save")).toBe("Save");
    expect(t("conn.host.hint", { default: "gitlab.com" })).toContain("gitlab.com");
  });

  it("every Vietnamese key exists in English", () => {
    for (const k of Object.keys(viCatalog)) expect(Object.keys(en)).toContain(k);
  });
});

describe("Settings page", () => {
  it("adds a connection in the dialog, shows core's problems once typed, then the card says why sign-in fails", async () => {
    const { host, state } = fakeHost();
    renderPage(host);
    fireEvent.click(await screen.findByRole("button", { name: "Add connection" }));
    const dialog = await screen.findByRole("dialog", { name: "Add connection" });
    const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    // not a submit button: the OpenChamber panel's sandbox blocks form submission (no allow-forms)
    expect(save.type).toBe("button");
    // a blank form is not an error yet; Save stays off until core is happy
    await waitFor(() => expect(save.disabled).toBe(true));
    expect(within(dialog).queryByText(/needs a name/)).toBeNull();

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Work GitLab" } });
    fireEvent.change(within(dialog).getByLabelText("Sign-in"), { target: { value: "token" } });
    fireEvent.change(within(dialog).getByLabelText("Token variable"), { target: { value: "glpat-abc" } });
    expect(await within(dialog).findByText(/name the environment variable/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Token variable"), { target: { value: "GITLAB_TOKEN" } });
    await waitFor(() => expect(within(dialog).queryByText(/name the environment variable/)).toBeNull());
    await waitFor(() => expect(save.disabled).toBe(false));

    await act(async () => fireEvent.click(save));
    await waitFor(() => expect(state.connections).toHaveLength(1));
    expect(state.connections[0]).toMatchObject({ name: "Work GitLab", via: "token", tokenEnv: "GITLAB_TOKEN" });
    // the card: how it signs in, in words, and why it fails, with a way to test again
    const card = await screen.findByRole("region", { name: "Work GitLab" });
    expect(await within(card).findByText("GITLAB_TOKEN is not set")).toBeTruthy();
    expect(within(card).getByText(/sign-in failed/i)).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Test again" })).toBeTruthy();
    expect(within(card).getByText("0 views")).toBeTruthy();
  });

  it("Linear offers only token sign-in and no host field", async () => {
    const { host } = fakeHost();
    renderPage(host);
    fireEvent.click(await screen.findByRole("button", { name: "Add connection" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Platform"), { target: { value: "linear" } });
    const via = within(dialog).getByLabelText("Sign-in") as HTMLSelectElement;
    expect([...via.options].map((o) => o.value)).toEqual(["token"]);
    expect(within(dialog).queryByLabelText("Host")).toBeNull();
  });

  it("views: pipelines never offer group scope; GitHub names its kinds and has no group; Linear has issues only", async () => {
    const github: Connection = { id: "c2", name: "GH", platform: "github", via: "cli", host: "", tokenEnv: "" };
    const linear: Connection = { id: "c3", name: "LN", platform: "linear", via: "token", host: "", tokenEnv: "LINEAR_API_KEY" };
    const { host } = fakeHost({ connections: [gitlab, github, linear] });
    renderPage(host, "en", "views");
    fireEvent.click(await screen.findByRole("button", { name: "Add view" }));
    const dialog = await screen.findByRole("dialog");
    const kind = (await within(dialog).findByLabelText("Shows")) as HTMLSelectElement;
    expect([...kind.options].map((o) => o.value)).toEqual(["issues", "mrs", "pipelines"]);
    fireEvent.change(kind, { target: { value: "pipelines" } });
    expect(within(dialog).queryByLabelText("Scope")).toBeNull();
    expect(within(dialog).getByLabelText("Branch")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Connection"), { target: { value: "c2" } });
    const kind2 = within(dialog).getByLabelText("Shows") as HTMLSelectElement;
    expect([...kind2.options].map((o) => o.text)).toEqual(["Issues", "Pull request", "Actions run"]);
    expect(kind2.value).toBe("pipelines");
    fireEvent.change(kind2, { target: { value: "mrs" } });
    expect(within(dialog).queryByLabelText("Scope")).toBeNull();
    expect([...(within(dialog).getByLabelText("Whose") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["mine", "review", "team", "all"]);
    fireEvent.change(within(dialog).getByLabelText("Connection"), { target: { value: "c3" } });
    const kind3 = within(dialog).getByLabelText("Shows") as HTMLSelectElement;
    expect([...kind3.options].map((o) => o.value)).toEqual(["issues"]);
    expect(kind3.disabled).toBe(true);
  });

  it("board columns: picked from the tracker's labels, a whole scope at once, reordered, unknown names kept", async () => {
    const v: View = { id: "v1", connId: "c1", name: "Team", kind: "issues", project: "g/p", scope: "project", who: "all", members: "", columns: "", team: "", branch: "" };
    const { host, state } = fakeHost({ connections: [gitlab], views: [v] });
    renderPage(host, "en", "views");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Team" }));
    const dialog = await screen.findByRole("dialog");
    const box = (await within(dialog).findByRole("combobox", { name: "Board columns (labels, in order)" })) as HTMLInputElement;
    await waitFor(() => expect(box.placeholder).toContain("5 labels"));
    // filter, then pick with the keyboard
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "front" } });
    expect(within(within(dialog).getByRole("listbox")).getAllByRole("option").map((o) => o.textContent)).toEqual(["frontend"]);
    fireEvent.keyDown(box, { key: "Enter" });
    // a whole scope in one click, in the tracker's order
    fireEvent.click(within(dialog).getByRole("button", { name: /STATUS/ }));
    const order = () => within(within(dialog).getByRole("list", { name: "Column order" })).getAllByRole("listitem").map((li) => li.querySelector(".sd-colpick-name")?.textContent);
    expect(order()).toEqual(["frontend", "STATUS::TODO", "STATUS::DOING", "STATUS::REVIEW"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Move up: STATUS::TODO" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove: frontend" }));
    // a name the tracker does not know is kept, and flagged
    fireEvent.change(box, { target: { value: "QA::READY" } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(within(dialog).getByText("not in tracker")).toBeTruthy();
    expect(order()).toEqual(["STATUS::TODO", "STATUS::DOING", "STATUS::REVIEW", "QA::READY"]);
    const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    await act(async () => fireEvent.click(save));
    await waitFor(() => expect(state.views[0]?.columns).toBe("STATUS::TODO, STATUS::DOING, STATUS::REVIEW, QA::READY"));
  });

  it("views table: order, opens-first and remove save at once; remove asks once", async () => {
    const v = (id: string, name: string): View => ({ id, connId: "c1", name, kind: "issues", project: "g/p", scope: "project", who: "all", members: "", columns: "", team: "", branch: "" });
    const { host, state } = fakeHost({ connections: [gitlab], views: [v("v1", "Team"), v("v2", "Bugs")] });
    renderPage(host, "en", "views");
    const table = await screen.findByRole("table");
    expect(within(table).getAllByText("g/p")).toHaveLength(2);
    await act(async () => fireEvent.click(within(table).getAllByRole("button", { name: "Move down" })[0]!));
    await waitFor(() => expect(state.views.map((x) => x.id)).toEqual(["v2", "v1"]));
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Open Team first" })));
    await waitFor(() => expect(state.active).toBe("v1"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Bugs" }));
    expect(state.views).toHaveLength(2);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Really remove" })));
    await waitFor(() => expect(state.views.map((x) => x.id)).toEqual(["v1"]));
    expect(state.active).toBe("v1");
  });

  it("hosts: turning write on asks first and goes through work.host.set; off does not ask", async () => {
    const { host, state, calls } = fakeHost();
    renderPage(host, "en", "hosts");
    const sw = (await screen.findByRole("switch", { name: "codex: Change the tracker" })) as HTMLInputElement;
    fireEvent.click(sw);
    expect(calls.some((c) => c.method === "work.host.set")).toBe(false);
    const ask = await screen.findByRole("alertdialog", { name: "Let Codex desktop change tickets?" });
    expect(within(ask).getByText(/codex will be able to change issues/)).toBeTruthy();
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "Turn on" })));
    await waitFor(() => expect(state.hosts.codex?.write).toBe(true));
    expect(calls.filter((c) => c.method === "work.config.set")).toHaveLength(0);
    expect(await screen.findByText(/web set codex to write On/)).toBeTruthy();

    const on = screen.getByRole("switch", { name: "codex: Change the tracker" }) as HTMLInputElement;
    await waitFor(() => expect(on.checked).toBe(true));
    await act(async () => fireEvent.click(on));
    await waitFor(() => expect(state.hosts.codex?.write).toBe(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("marks the running host and renders in Vietnamese", async () => {
    const { host } = fakeHost();
    renderPage(host, "vi", "hosts");
    const card = await screen.findByRole("region", { name: "web (ứng dụng này)" });
    expect(screen.getByRole("tab", { name: "Kết nối" })).toBeTruthy();
    expect(within(card).getByText("Thay đổi tracker")).toBeTruthy();
  });

  it("agent context lists the MCP tools and gives each harness its config", async () => {
    const { host } = fakeHost();
    renderPage(host, "en", "agent");
    expect(await screen.findByText("seamdeck_why")).toBeTruthy();
    expect(screen.getByText("seamdeck_record")).toBeTruthy();
    const claude = screen.getByRole("region", { name: "Claude Code" });
    fireEvent.click(within(claude).getByRole("button", { name: "Show config" }));
    expect(within(claude).getByText(/"command": "seamdeck"/)).toBeTruthy();
  });

  it("an unauthorized tab says how to get access", async () => {
    const host: HostPort = {
      ...fakeHost().host,
      invoke: () => Promise.reject(new CoreError(401, "Unauthorized", "missing token")),
    };
    renderPage(host);
    expect(await screen.findByText(/Open the link that `seamdeck web` printed/)).toBeTruthy();
  });
});
