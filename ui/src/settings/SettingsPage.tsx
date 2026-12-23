import type { HostSettings } from "@schema/HostSettings";
import type { View } from "@schema/View";
import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type ConnectionCheck, type CoreApi, type Pong, type WorkDraft, coreApi } from "../core/api";
import { copyThen } from "../host/clipboard";
import { useHost } from "../host/context";
import { CoreError } from "../host/port";
import { useT } from "../i18n";
import { Button, Notice } from "../kit/kit";
import { EditDialog, type EditTarget } from "../work/ui/EditDialog";
import { AgentSection } from "./AgentSection";
import { ConnectionsSection } from "./ConnectionsSection";
import { FilesSection } from "./FilesSection";
import { HostsSection } from "./HostsSection";
import { InsightSection } from "./InsightSection";
import { ViewsSection } from "./ViewsSection";

export type Tab = "connections" | "hosts" | "agent" | "insight" | "views" | "files" | "import" | "about";
const TABS: Tab[] = ["connections", "hosts", "agent", "insight", "views", "files", "import", "about"];

interface Loaded {
  saved: WorkDraft;
  hosts: Record<string, HostSettings>;
  pong: Pong;
}

/**
 * Everything seamdeck keeps in work.json, as in the wireframes: connections and views are read
 * as cards and a table; a change goes through the edit dialog (or one click for order, "opens
 * first" and delete) and is saved by core at once, which checks it first.
 */
export function SettingsPage(props: { tab?: Tab; onTab?: (tab: Tab) => void; onSaved?: () => void }) {
  const t = useT();
  const host = useHost();
  const api: CoreApi = useMemo(() => coreApi(host), [host]);
  const [ownTab, setOwnTab] = useState<Tab>("connections");
  // The import tab exists only in a host that kept views before seamdeck (omp).
  const tabs = TABS.filter((k) => k !== "import" || host.legacyWork);
  const tab = props.tab && tabs.includes(props.tab) ? props.tab : ownTab;
  const setTab = (k: Tab) => (props.onTab ? props.onTab(k) : setOwnTab(k));
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [checks, setChecks] = useState<Map<string, ConnectionCheck>>(new Map());
  const [error, setError] = useState<{ text: string; unauthorized: boolean } | null>(null);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const { onSaved } = props;

  const fail = useCallback(
    (key: "settings.loadFailed" | "settings.saveFailed") => (e: unknown) =>
      setError({
        text: t(key, { message: (e as Error).message }),
        unauthorized: e instanceof CoreError && e.kind === "Unauthorized",
      }),
    [t],
  );

  const load = useCallback(async () => {
    try {
      const [cfg, pong] = await Promise.all([api.getConfig(), api.ping()]);
      setLoaded({ saved: { connections: cfg.connections, views: cfg.views, active: cfg.active ?? null }, hosts: cfg.hosts, pong });
      setError(null);
      api.check().then((rows) => setChecks(new Map(rows.map((r) => [r.id, r]))), () => setChecks(new Map()));
    } catch (e) {
      fail("settings.loadFailed")(e);
    }
  }, [api, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = useCallback(async () => {
    await load();
    onSaved?.();
  }, [load, onSaved]);

  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of loaded?.saved.views ?? []) m.set(v.connId, (m.get(v.connId) ?? 0) + 1);
    return m;
  }, [loaded]);

  if (error && !loaded) {
    return (
      <main className="sd-page">
        <Notice kind="error">{error.unauthorized ? t("error.unauthorized") : error.text}</Notice>
        <Button onClick={() => void load()}>{t("common.retry")}</Button>
      </main>
    );
  }
  if (!loaded) {
    return <main className="sd-page sd-muted">{t("common.loading")}</main>;
  }

  const commitViews = async (views: View[], active: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api.save({ ...loaded.saved, views, active });
      await changed();
    } catch (e) {
      fail("settings.saveFailed")(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="sd-page sd-settings">
      <header className="sd-header">
        {/* Inside the app shell the top bar already names the page. */}
        {props.onTab ? null : <h1>{t("settings.title")}</h1>}
        <div className="sd-tabscroll">
          <nav className="sd-tabs" role="tablist">
            {tabs.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "sd-tab sd-tab-on" : "sd-tab"} onClick={() => setTab(k)}>
                {t(`settings.tabs.${k}`)}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {error ? <Notice kind="error">{error.text}</Notice> : null}

      <div role="tabpanel">
        {tab === "connections" ? (
          <ConnectionsSection connections={loaded.saved.connections} checks={checks} usage={usage} onEdit={(id) => setEditing({ type: "conn", id })} />
        ) : null}
        {tab === "views" ? (
          <ViewsSection
            views={loaded.saved.views}
            connections={loaded.saved.connections}
            active={loaded.saved.active}
            busy={busy}
            onEdit={(id) => setEditing({ type: "view", id })}
            onCommit={(views, active) => void commitViews(views, active)}
          />
        ) : null}
        {tab === "hosts" ? <HostsSection api={api} hosts={loaded.hosts} onChanged={() => void changed()} /> : null}
        {tab === "agent" ? <AgentSection /> : null}
        {tab === "insight" ? <InsightSection api={api} /> : null}
        {tab === "files" ? <FilesSection api={api} /> : null}
        {tab === "import" ? <ImportSection api={api} onImported={() => void changed()} /> : null}
        {tab === "about" ? <About pong={loaded.pong} saved={loaded.saved} /> : null}
      </div>

      {editing ? (
        <EditDialog
          target={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void changed();
          }}
        />
      ) : null}
    </main>
  );
}

function ImportSection({ api, onImported }: { api: CoreApi; onImported: () => void }) {
  const t = useT();
  const host = useHost();
  const [result, setResult] = useState<{ text: string; notes: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const legacy = (await host.legacyWork?.()) ?? null;
      if (!legacy) return setResult({ text: t("import.none"), notes: [] });
      const r = await api.importLegacy(legacy);
      setResult({
        text: r.imported ? t("import.done", { views: r.views ?? 0, connections: r.connections ?? 0 }) : t("import.skipped"),
        notes: r.notes,
      });
      if (r.imported) onImported();
    } catch (e) {
      setResult({ text: (e as Error).message, notes: [] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="sd-card">
      <div className="sd-card-head">
        <span>{t("import.title")}</span>
      </div>
      <p className="sd-hint">{t("import.body")}</p>
      {result ? (
        <Notice kind="info">
          <p>{result.text}</p>
          {result.notes.length ? (
            <ul>
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
      <div className="sd-row-end">
        <Button kind="primary" disabled={busy} onClick={() => void run()}>
          {t("import.run")}
        </Button>
      </div>
    </section>
  );
}

/** Versions answer "is it me or the plugin?"; diagnostics carry no secret (BR-X03). */
function About({ pong, saved }: { pong: Pong; saved: WorkDraft }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const rows: Array<[string, string]> = [
    [t("about.core"), pong.seamdeck],
    [t("about.contract"), pong.version],
    [t("about.host"), pong.host],
    [t("about.transport"), pong.transport],
    [t("about.features"), pong.features.join(", ")],
    [t("about.config"), t("about.configLine", { c: saved.connections.length, v: saved.views.length })],
  ];
  const diagnostics = () =>
    [
      ...rows.map(([k, v]) => `${k}: ${v}`),
      `${t("about.platforms")}: ${[...new Set(saved.connections.map((c) => `${c.platform}/${c.via}`))].join(", ") || "-"}`,
      `UA: ${navigator.userAgent}`,
    ].join("\n");
  return (
    <section className="sd-card">
      <header className="sd-card-head">
        <span>{t("about.versions")}</span>
        <button
          type="button"
          className={copied ? "sd-btn sd-btn-ok" : "sd-btn"}
          onClick={() => void copyThen(diagnostics(), () => setCopied(true))}
        >
          {copied ? <Check className="sd-icon" /> : <Copy className="sd-icon" />}
          {copied ? t("agent.copiedShort") : t("about.copy")}
        </button>
      </header>
      <dl className="sd-about">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="sd-mono">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
