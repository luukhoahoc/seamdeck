import type { Connection } from "@schema/Connection";
import { Boundary } from "../kit/Boundary";
import type { View } from "@schema/View";
import { GitCompareArrows, FolderPlus, Inbox, Layers, Maximize2, Menu, PackageCheck, PanelLeftClose, PanelLeftOpen, PanelRight, Plus, Search, Settings, ShieldCheck, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Pong, coreApi } from "../core/api";
import { useHost } from "../host/context";
import { modLabel } from "../host/platform";
import { CoreError } from "../host/port";
import { useT } from "../i18n";
import { ClipboardProvider } from "../kit/clipboard";
import { HandProvider } from "../kit/hand";
import { ToastProvider } from "../kit/overlay";
import { PipeGlyph } from "../kit/visual";
import { useBadge } from "../work/load";
import { Mark } from "./Mark";
import { useWhoami } from "../work/ui/useWhoami";
import { EditDialog, type EditTarget } from "../work/ui/EditDialog";
import { SettingsPage, type Tab } from "../settings/SettingsPage";
import { resolve } from "../work/transport";
import { KIND_ICON, State, WorkView } from "../work/ui/WorkView";
import { InsightPage, PickProject, useProject, useProjectPromptDismissed } from "../insight/InsightPage";
import { ChecksPage } from "../insight/ChecksPage";
import { CompoundPage } from "../insight/CompoundPage";
import { useOverview, useQueueCounts } from "../insight/overview";
import { ReleasePage } from "../release/ReleasePage";
import { TODAY_BADGE, TodayPage } from "../today/TodayPage";
import { type Route, pageHref, useRoute, viewHref } from "./route";

const SIDE_KEY = "seamdeck.sidebar";
const NARROW_PX = 760;

/** Whether the sidebar is folded away on a wide screen; the choice survives a reload. */
function useSideFolded(): [boolean, () => void] {
  const [folded, setFolded] = useState(() => {
    try {
      return localStorage.getItem(SIDE_KEY) === "closed";
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setFolded((f) => {
      try {
        localStorage.setItem(SIDE_KEY, f ? "open" : "closed");
      } catch {
        // a frame without storage keeps the choice for this session only
      }
      return !f;
    });
  }, []);
  return [folded, toggle];
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

interface Loaded {
  views: View[];
  connections: Connection[];
  active: string | null;
  pong: Pong;
}

/**
 * The whole app: a sidebar of saved views (Linear), the open view, and Settings. The route lives in
 * the URL hash so reloads and links keep the view, its layout and filters.
 */
export function App() {
  const t = useT();
  const host = useHost();
  // Toasts go to the OS through core, the same for every host (BR-X12).
  const os = useCallback(
    (body: string, kind: "ok" | "error") =>
      host.invoke("os.notify", { body, kind, title: kind === "error" ? t("os.errorTitle") : "seamdeck" }),
    [host, t],
  );
  return (
    <ToastProvider closeLabel={t("common.close")} os={os}>
      <ClipboardProvider>
        <HandProvider>
          <Shell />
        </HandProvider>
      </ClipboardProvider>
    </ToastProvider>
  );
}

function Shell() {
  const t = useT();
  const host = useHost();
  const api = useMemo(() => coreApi(host), [host]);
  const [route, go] = useRoute();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<{ text: string; unauthorized: boolean } | null>(null);
  const [viewQuery, setViewQuery] = useState("");
  const [navOpen, setNavOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [folded, toggleSide] = useSideFolded();
  const [dialog, setDialog] = useState<EditTarget | null>(null);
  const appRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      // First run in a host that kept views before seamdeck: core imports them once (AC-W07).
      const legacy = host.legacyWork ? await host.legacyWork().catch(() => null) : null;
      if (legacy) await api.importLegacy(legacy).catch(() => undefined);
      const [cfg, pong] = await Promise.all([api.getConfig(), api.ping()]);
      setLoaded({ views: cfg.views, connections: cfg.connections, active: cfg.active ?? null, pong });
    } catch (e) {
      setError({ text: (e as Error).message, unauthorized: e instanceof CoreError && e.kind === "Unauthorized" });
    }
  }, [api, host]);
  useEffect(() => {
    void load();
  }, [load]);

  // Home opens the view marked "open first", else Today.
  useEffect(() => {
    if (route.page !== "home" || !loaded) return;
    const first = loaded.views.find((v) => v.id === loaded.active);
    if (first) go(viewHref(first.id), true);
    else if (loaded.connections.length) go("#/today", true);
  }, [route.page, loaded, go]);

  useEffect(() => { setNavOpen(false); setViewQuery(""); }, [route]);

  // The page width, not the window's: a side panel in a wide window is narrow.
  useLayoutEffect(() => {
    const app = appRef.current;
    if (!app) return;
    const measure = () => {
      const width = app.clientWidth;
      if (width) setNarrow(width <= NARROW_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(app);
    return () => observer.disconnect();
  }, [loaded]);

  // Ctrl+B / ⌘+B folds the sidebar (a sheet on a narrow page), unless the user is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "b" || typing(e.target)) return;
      e.preventDefault();
      if (narrow) setNavOpen((o) => !o);
      else toggleSide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSide, narrow]);

  if (error && !loaded)
    return (
      <main className="sd-page">
        <div className="sd-notice sd-notice-error" role="alert">
          <p>{error.unauthorized ? t("error.unauthorized") : t("settings.loadFailed", { message: error.text })}</p>
        </div>
        <button type="button" className="sd-btn" onClick={() => void load()}>
          {t("common.retry")}
        </button>
      </main>
    );
  if (!loaded) return <main className="sd-page sd-muted">{t("common.loading")}</main>;

  const write = loaded.pong.capabilities.write;
  const current = route.page === "view" ? loaded.views.find((v) => v.id === route.id) : undefined;
  const needle = viewQuery.trim().toLowerCase();
  const matches = needle ? loaded.views.filter((v) =>
    [v.name, v.project, v.team].some((value) => value?.toLowerCase().includes(needle)),
  ) : loaded.views;
  const byKind = (["issues", "mrs", "pipelines"] as const)
    .map((k) => [k, matches.filter((v) => v.kind === k)] as const)
    .filter(([, vs]) => vs.length);
  const edit = (type: EditTarget["type"], id: string | null) => setDialog({ type, id });

  // Narrow: a menu button opens the sheet. Wide: a button brings back a folded sidebar.
  const surface = host.surface;
  const surfaceBtn = (cls: string) =>
    surface ? (
      <button
        type="button"
        className={`sd-btn sd-btn-ghost sd-btn-icon ${cls}`}
        title={surface.mode === "page" ? t("nav.surfacePanel") : t("nav.surfacePage")}
        aria-label={surface.mode === "page" ? t("nav.surfacePanel") : t("nav.surfacePage")}
        onClick={surface.toggle}
      >
        {surface.mode === "page" ? <PanelRight className="sd-icon" /> : <Maximize2 className="sd-icon" />}
      </button>
    ) : null;
  const menuBtn = (
    <>
      <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon sd-menu-btn" aria-label={t("nav.menu")} aria-controls="sd-side" onClick={() => setNavOpen(true)}>
        <Menu className="sd-icon" />
      </button>
      <button
        type="button"
        className="sd-btn sd-btn-ghost sd-btn-icon sd-side-show"
        title={`${t("nav.sidebarShow")} (${modLabel()}+B)`}
        aria-label={t("nav.sidebarShow")}
        aria-controls="sd-side"
        aria-expanded={!folded}
        onClick={toggleSide}
      >
        <PanelLeftOpen className="sd-icon" />
      </button>
      {surfaceBtn("sd-surface-head")}
    </>
  );

  return (
    <div ref={appRef} className="sd-app" data-narrow={narrow || undefined} data-nav={navOpen ? "open" : "closed"} data-side={folded ? "folded" : undefined}>
      <nav id="sd-side" className="sd-side" inert={narrow && !navOpen} aria-label={t("nav.views")}>
        <div className="sd-brand">
          <Mark className="sd-brand-mark" />
          <span className="sd-nav-text">seamdeck</span>
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon sd-hide-narrow"
            title={`${t("nav.sidebarHide")} (${modLabel()}+B)`}
            aria-label={t("nav.sidebarHide")}
            aria-controls="sd-side"
            aria-expanded={!folded}
            onClick={toggleSide}
          >
            <PanelLeftClose className="sd-icon" />
          </button>
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon sd-sheet-close"
            title={t("nav.sheetClose")}
            aria-label={t("nav.sheetClose")}
            onClick={() => setNavOpen(false)}
          >
            <PanelLeftClose className="sd-icon" />
          </button>
          {surfaceBtn("")}
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon"
            title={loaded.connections.length ? t("view.new") : t("conn.add")}
            aria-label={loaded.connections.length ? t("view.new") : t("conn.add")}
            onClick={() => edit(loaded.connections.length ? "view" : "conn", null)}
          >
            <Plus className="sd-icon" />
          </button>
        </div>
        {loaded.views.length > 1 ? (
          <label className="sd-search sd-view-finder">
            <Search className="sd-icon" />
            <input type="search" value={viewQuery} aria-label={t("nav.findView")} placeholder={t("nav.findView")}
              onChange={(e) => setViewQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && viewQuery) { e.preventDefault(); setViewQuery(""); }
                if (e.key === "Enter" && !e.nativeEvent.isComposing && needle && matches.length === 1 && matches[0]) {
                  go(viewHref(matches[0].id));
                  setNavOpen(false);
                  setViewQuery("");
                }
              }} />
          </label>
        ) : null}
        <div className="sd-side-scroll">
          {loaded.connections.length ? (
            <div className="sd-side-group">
              <NavToday current={route.page === "today"} />
              {loaded.pong.features?.includes("release") ? (
                <a className="sd-nav" href="#/release" aria-current={route.page === "release" ? "page" : undefined}>
                  <PackageCheck className="sd-icon" />
                  <span className="sd-nav-text">{t("rel.title")}</span>
                </a>
              ) : null}
            </div>
          ) : null}
          {needle && !byKind.length ? <p role="status" className="sd-side-label">{t("filter.none")}</p> : null}
          {loaded.views.length === 0 ? <p className="sd-side-label">{t("nav.noViews")}</p> : null}
          {byKind.map(([kind, views]) => (
            <div key={kind} className="sd-side-group">
              <div className="sd-side-label">{t(`view.kind.${kind}`)}</div>
              {views.map((v) => (
                <SideItem key={v.id} view={v} current={current?.id === v.id} />
              ))}
            </div>
          ))}
          {loaded.pong.features?.includes("compound") ? <CompoundNav route={route} checks={loaded.connections.length > 0 && !!loaded.pong.features?.includes("release")} /> : <InsightNav route={route} />}
          <div className="sd-side-group">
            <div className="sd-side-label">{t("settings.tabs.connections")}</div>
            {loaded.connections.map((c) => (
              <ConnRow key={c.id} conn={c} onEdit={() => edit("conn", c.id)} />
            ))}
            <button type="button" className="sd-nav" onClick={() => edit("conn", null)}>
              <Plus className="sd-icon" />
              <span className="sd-nav-text">{t("conn.add")}</span>
            </button>
          </div>
        </div>
        <div className="sd-side-foot">
          <a className="sd-nav" href="#/settings" aria-current={route.page === "settings" ? "page" : undefined}>
            <SlidersHorizontal className="sd-icon" />
            <span className="sd-nav-text">{t("nav.settings")}</span>
          </a>
          <div className="sd-mode" title={loaded.pong.host}>
            <span className={write ? "sd-dot sd-dot-ok" : "sd-dot"} />
            {`${t("ins.trackAccess")}: ${write ? t("nav.canWrite") : t("nav.readOnly")} · ${loaded.pong.host}`}
          </div>
        </div>
      </nav>
      <div className="sd-scrim" onClick={() => setNavOpen(false)} />

      <main className="sd-main">
        {current || route.page === "insight" || route.page === "today" || route.page === "release" ? null : (
          <header className="sd-topbar">
            {menuBtn}
            <Crumbs route={route} />
          </header>
        )}
        <Boundary
          resetKey={`${route.page}:${route.page === "view" ? route.id : ""}`}
          fallback={(err, reset) => (
            <div className="sd-page">
              <div className="sd-notice sd-notice-error sd-notice-row" role="alert">
                <p>{t("error.crashed", { message: err.message })}</p>
                <button type="button" className="sd-btn" onClick={reset}>
                  {t("common.retry")}
                </button>
              </div>
            </div>
          )}
        >
          <Page route={route} loaded={loaded} write={write} go={go} onSaved={() => void load()} onEdit={edit} lead={menuBtn} />
        </Boundary>
      </main>
      {dialog ? (
        <EditDialog
          key={`${dialog.type}:${dialog.id ?? "new"}`}
          target={dialog}
          onClose={() => setDialog(null)}
          onSaved={(viewId) => {
            setDialog(null);
            void load();
            if (viewId) go(viewHref(viewId));
          }}
        />
      ) : null}
    </div>
  );
}

function NavToday({ current }: { current: boolean }) {
  const t = useT();
  const n = useBadge(TODAY_BADGE)?.count;
  return (
    <a className="sd-nav" href="#/today" aria-current={current ? "page" : undefined}>
      <Inbox className="sd-icon" />
      <span className="sd-nav-text">{t("today.title")}</span>
      {n ? <span className="sd-nav-count">{n}</span> : null}
    </a>
  );
}

/** Recorded decisions keep their own addresses (`cv`, `ci`, `cf`); the bare page is the checks. */
const isNotes = (p: URLSearchParams) => p.has("cv") || p.has("ci") || p.has("cf");

function CompoundNav({ route, checks }: { route: Route; checks: boolean }) {
  const t = useT();
  const on = route.page === "insight";
  const refresh = on && route.params.get("cv") === "refresh";
  const notes = on && !refresh && (!checks || isNotes(route.params));
  return (
    <div className="sd-side-group">
      <div className="sd-side-label">{t("nav.insight")}</div>
      {checks ? (
        <a className="sd-nav" href="#/insight" aria-current={on && !isNotes(route.params) ? "page" : undefined}>
          <GitCompareArrows className="sd-icon" />
          <span className="sd-nav-text">{t("chk.nav")}</span>
        </a>
      ) : null}
      <a className="sd-nav" href="#/insight?cv=timeline" aria-current={notes ? "page" : undefined}>
        <ShieldCheck className="sd-icon" />
        <span className="sd-nav-text">{t("nav.timeline")}</span>
      </a>
      <a className="sd-nav" href="#/insight?cv=refresh" aria-current={refresh ? "page" : undefined}>
        <TriangleAlert className="sd-icon" />
        <span className="sd-nav-text">{t("nav.needsRefresh")}</span>
      </a>
    </div>
  );
}

/** Sidebar for a host still running the legacy core. */
function InsightNav({ route }: { route: Route }) {
  const t = useT();
  const host = useHost();
  const [project, , paths] = useProject();
  useOverview(host, project);
  const topics = useQueueCounts(paths);
  const on = route.page === "insight";
  const attn = on && route.params.get("attn") === "1";
  const nAttn = topics?.filter((x) => x.attention).length ?? 0;
  return (
    <div className="sd-side-group">
      <div className="sd-side-label">{t("nav.insight")}</div>
      <a className="sd-nav" href="#/insight" aria-current={on && !attn ? "page" : undefined}>
        <ShieldCheck className="sd-icon" />
        <span className="sd-nav-text">{t("nav.topics")}</span>
        {topics?.length ? <span className="sd-nav-count">{topics.length}</span> : null}
      </a>
      <a className="sd-nav" href="#/insight?attn=1" aria-current={attn ? "page" : undefined}>
        <TriangleAlert className="sd-icon" />
        <span className="sd-nav-text">{t("nav.attention")}</span>
        {nAttn ? <span className="sd-badge sd-bad">{nAttn}</span> : null}
      </a>
      {!project && host.capabilities.projectPicker ? (
        <a className="sd-nav sd-nav-muted" href="#/insight?pick=1">
          <FolderPlus className="sd-icon" />
          <span className="sd-nav-text">{t("ins.pickProject")}</span>
        </a>
      ) : null}
    </div>
  );
}

/** A view in the sidebar: open issues or MRs as a count, a pipeline view as its last run's status. */
function SideItem({ view, current }: { view: View; current: boolean }) {
  const b = useBadge(view.id);
  const Icon = KIND_ICON[view.kind];
  return (
    <a className="sd-nav" href={viewHref(view.id)} aria-current={current ? "page" : undefined} title={view.project || view.team || view.name}>
      <Icon className="sd-icon" />
      <span className="sd-nav-text">{view.name}</span>
      {b?.status ? <PipeGlyph status={b.status} tone={(b.tone ?? "idle") as "idle"} /> : b?.count != null ? <span className="sd-nav-count">{b.count}</span> : null}
    </a>
  );
}

/** A connection and who it signs in as; a failed sign-in shows here before any view breaks. */
function ConnRow({ conn, onEdit }: { conn: Connection; onEdit: () => void }) {
  const t = useT();
  const { who: me } = useWhoami(conn);
  return (
    <button type="button" className="sd-nav sd-conn" onClick={onEdit} title={me?.error ?? t("conn.editTitle")}>
      <span className={`sd-dot ${me?.error ? "sd-dot-bad" : me?.user ? "sd-dot-ok" : ""}`} />
      <span className="sd-nav-text">{conn.name || conn.platform}</span>
      <span className="sd-nav-count sd-ellipsis">{me?.error ? t("conn.signInFailed") : me?.user ? `@${me.user}` : "…"}</span>
    </button>
  );
}

function Crumbs({ route }: { route: Route }) {
  const t = useT();
  if (route.page === "settings")
    return (
      <div className="sd-crumbs">
        <Settings className="sd-icon" />
        <h1>{t("settings.title")}</h1>
      </div>
    );
  return <div className="sd-crumbs" />;
}

function ProjectPromptBanner() {
  const t = useT();
  const host = useHost();
  const [project] = useProject();
  const [dismissed, dismiss] = useProjectPromptDismissed();
  if (!host.capabilities.projectPicker || project || dismissed) return null;
  return (
    <div className="sd-notice sd-notice-info sd-notice-row sd-inset sd-project-prompt" role="region" aria-label={t("ins.pickProject")}>
      <FolderPlus className="sd-icon" />
      <p>{t("ins.projectPromptBody")}</p>
      <div className="sd-project-prompt-actions">
        <a className="sd-btn sd-btn-primary" href="#/insight?pick=1">{t("ins.pickProject")}</a>
        <button type="button" className="sd-btn sd-btn-ghost" onClick={dismiss}>{t("ins.projectPromptLater")}</button>
      </div>
    </div>
  );
}

function Page(props: {
  route: Route;
  loaded: Loaded;
  write: boolean;
  go: (href: string, replace?: boolean) => void;
  onSaved: () => void;
  onEdit: (type: EditTarget["type"], id: string | null) => void;
  lead: ReactNode;
}) {
  const t = useT();
  const { route, loaded, go } = props;
  const promptBanner = route.page === "insight" || route.page === "settings" ? null : <ProjectPromptBanner />;
  const page = route.page;
  const pageParams = page === "today" || page === "release" || page === "insight" ? route.params : null;
  // Stable while the route stands still: pages key their effects on it.
  const setPageParams = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      if (pageParams && (page === "today" || page === "release" || page === "insight")) go(pageHref(page, pageParams, patch), replace);
    },
    [page, pageParams, go],
  );

  if (route.page === "settings")
    return (
      <div className="sd-content">
        <SettingsPage tab={(route.tab as Tab | null) ?? "connections"} onTab={(k) => go(`#/settings/${k}`, true)} onSaved={props.onSaved} />
      </div>
    );

  if (route.page === "insight") {
    const params = route.params;
    const setInsParams = setPageParams;
    if (loaded.pong.features?.includes("compound")) {
      if (params.get("pick") === "1")
        return (
          <>
            <header className="sd-topbar">{props.lead}</header>
            <PickProject onDone={(path) => setInsParams(path ? { pick: null, repo: path } : { pick: null })} />
          </>
        );
      if (!isNotes(params) && loaded.connections.length && loaded.pong.features?.includes("release"))
        return <ChecksPage connections={loaded.connections} views={loaded.views} write={props.write} compound params={params} setParams={setInsParams} lead={props.lead} />;
      return <CompoundPage params={params} setParams={setInsParams} lead={props.lead} canWrite={props.write} />;
    }
    return <InsightPage params={params} setParams={setInsParams} lead={props.lead} canDelete={loaded.pong.capabilities.insightDelete} />;
  }

  const shared = {
    connections: loaded.connections,
    views: loaded.views,
    write: props.write,
    compound: loaded.pong.features?.includes("compound") ?? false,
    setParams: setPageParams,
    lead: props.lead,
  };
  if (route.page === "today" && loaded.connections.length) return <TodayPage {...shared} params={route.params} banner={promptBanner} />;
  if (route.page === "release" && loaded.connections.length) return <ReleasePage {...shared} params={route.params} onAddConnection={() => props.onEdit("conn", null)} />;

  if (route.page !== "view" || loaded.views.length === 0) {
    const hasConn = loaded.connections.length > 0;
    return (
      <>
        {promptBanner}
        <State icon={<Layers className="sd-icon" />} title={hasConn ? t("home.titleView") : t("home.title")} text={hasConn ? t("home.bodyView") : t("home.body")}>
          <button type="button" className="sd-btn sd-btn-primary" onClick={() => props.onEdit(hasConn ? "view" : "conn", null)}>
            {hasConn ? t("view.new") : t("conn.add")}
          </button>
        </State>
      </>
    );
  }

  const view = loaded.views.find((v) => v.id === route.id);
  const target = resolve(view, loaded.connections);
  if (!view || !target)
    return (
      <>
        <header className="sd-topbar">{props.lead}</header>
        <State icon={<Layers className="sd-icon" />} title={view ? view.name : t("view.missing")} text={view ? t("view.noConnection") : undefined}>
          {view ? (
            <button type="button" className="sd-btn" onClick={() => props.onEdit("view", view.id)}>
              {t("view.edit")}
            </button>
          ) : null}
        </State>
      </>
    );

  const setParams = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(route.params);
    for (const [k, v] of Object.entries(patch)) if (v == null || v === "") next.delete(k);
    else next.set(k, v);
    go(viewHref(view.id, next), replace);
  };

  return (
    <WorkView
      key={view.id}
      view={view}
      views={loaded.views}
      connections={loaded.connections}
      target={target}
      write={props.write}
      compound={loaded.pong.features?.includes("compound") ?? false}
      params={route.params}
      setParams={setParams}
      lead={props.lead}
      banner={promptBanner}
      go={go}
      onEditView={(id) => props.onEdit("view", id)}
    />
  );
}
