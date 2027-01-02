import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import {
  ChevronDown,
  CircleAlert,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHost } from "../../host/context";
import { CoreError } from "../../host/port";
import { useT, uiLocale } from "../../i18n";
import { MenuItem, Popover, useNotify } from "../../kit/overlay";
import { LabelColors } from "../../kit/visual";
import { columnMeta } from "../board";
import { labelColors } from "../extra";
import { ConflictError, type Ticket } from "../issues";
import {
  FRESH_MS,
  type Loaded,
  cachedList,
  loadList,
  needsOneProject,
  replaceListItem,
} from "../load";
import { type Issue, readIssue, readMr, trackerUrl } from "../model";
import { type Mr, type Pipeline, reviewClient } from "../review";
import { type ListCacheMode, type Target, resolve, runner } from "../transport";
import { useProject } from "../../insight/InsightPage";
import { proofIndex } from "../../insight/ProofChip";
import { type TopicSummary, useOverview } from "../../insight/overview";
import { refKey } from "../../insight/model";
import { ItemPane, issueRefs, mrRefs } from "./ItemPane";
import { PipelineDrawer } from "./ReviewDrawers";
import { RunPipeline } from "./pipelineControls";
import { DetailMode, errText } from "./drawer";
import {
  IssuesView,
  MrsView,
  type Params,
  PipelinesView,
  type SetParams,
} from "./views";

export const KIND_ICON: Record<View["kind"], LucideIcon> = {
  issues: CircleDot,
  mrs: GitPullRequest,
  pipelines: Workflow,
};

/** Refresh the view on screen every two minutes while the page is visible. */
const EVERY = 120_000;

/**
 * One saved view: issues as list, board or timeline; merge requests or pipelines as lists. Filters,
 * grouping, the open item and the full-page detail live in the URL. Write controls render only when
 * this host may write (AC-W02).
 */
export function WorkView(props: {
  view: View;
  views: View[];
  connections: Connection[];
  target: Target;
  write: boolean;
  compound?: boolean;
  params: Params;
  setParams: SetParams;
  lead: ReactNode;
  banner?: ReactNode;
  onEditView: (id: string | null) => void;
  go: (href: string) => void;
}) {
  const t = useT();
  const host = useHost();
  const notify = useNotify();
  const { view, params, setParams } = props;
  // The page builds a fresh target on every route change (opening an item, a filter); keep the
  // same object while its content is the same, or every click would reload the whole list.
  const targetKey = JSON.stringify(props.target);
  const target = useMemo(() => props.target, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useMemo(() => runner(host), [host]);
  // Proof chips on rows and cards come from the sidebar's topic summary: no read per row.
  const [project] = useProject();
  const ov = useOverview(host, props.compound ? null : project);
  const proofs = useMemo(() => proofIndex(ov?.topics), [ov]);
  const issueProof = useCallback(
    (x: Issue) => firstHit(proofs, issueRefs(x)),
    [proofs],
  );
  const mrProof = useCallback((m: Mr) => firstHit(proofs, mrRefs(m)), [proofs]);
  const review = useMemo(() => reviewClient(target, run), [target, run]);
  const [data, setData] = useState<Loaded | null>(
    () => cachedList(target)?.data ?? null,
  );
  const [at, setAt] = useState(() => cachedList(target)?.at ?? 0);
  const [error, setError] = useState<{
    text: string;
    unauthorized: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [colors, setColors] = useState<Map<string, string>>(new Map());
  const searchRef = useRef<HTMLInputElement>(null);
  const oneProject = needsOneProject(target);

  const seq = useRef(0);
  const activeTarget = useRef<Target | null>(null);
  const load = useCallback(async (mode: ListCacheMode = "refresh") => {
    if (oneProject) return;
    const my = ++seq.current;
    const isCurrent = () => my === seq.current;
    setLoading(true);
    try {
      await loadList(target, host, mode, isCurrent, (c) => {
        setData(c.data);
        setAt(c.at ?? 0);
        setError(null);
      });
    } catch (e) {
      if (isCurrent())
        setError({
          text: errText(e),
          unauthorized: e instanceof CoreError && e.kind === "Unauthorized",
        });
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [target, host, oneProject]);

  // Back to a view: its last list shows at once; refetch behind it only if it is not fresh.
  useEffect(() => {
    activeTarget.current = target;
    const c = cachedList(target);
    setData(c?.data ?? null);
    setAt(c?.at ?? 0);
    setError(null);
    setLoading(false);
    if (!c) void load("prefer");
    else if (c.at == null || Date.now() - c.at > FRESH_MS) void load();
    const h = setInterval(
      () => document.visibilityState === "visible" && void load(),
      EVERY,
    );
    return () => {
      activeTarget.current = null;
      ++seq.current;
      clearInterval(h);
    };
  }, [load, target]);

  // Label colours, as the tracker defines them; none on failure.
  useEffect(() => {
    if (view.kind === "pipelines") return;
    let live = true;
    labelColors(target, run).then(
      (m) => live && setColors(m),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [target, run, view.kind]);

  // Once this view is in, fill the other views' sidebar badges, one at a time.
  const loaded = !!data;
  useEffect(() => {
    if (!loaded) return;
    let stop = false;
    void (async () => {
      for (const v of props.views) {
        if (stop) return;
        if (v.id === view.id) continue;
        const r = resolve(v, props.connections);
        if (!r || needsOneProject(r)) continue;
        const c = cachedList(r);
        if (c?.at != null) continue;
        try {
          await loadList(r, host, c ? "refresh" : "prefer", () => !stop);
        } catch {
          // shown when that view is opened
        }
      }
    })();
    return () => {
      stop = true;
    };
  }, [loaded, host, view.id, props.views, props.connections]);

  // ── search (URL, debounced) ──
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => setQ(params.get("q") ?? ""), [view.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = setTimeout(
      () => q !== (params.get("q") ?? "") && setParams({ q: q || null }, true),
      200,
    );
    return () => clearTimeout(h);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── items for display ──
  const issueItems = useMemo<Issue[]>(
    () =>
      data?.kind === "issues"
        ? data.items.map((x) =>
            readIssue(x, target.platform, (c) => columnMeta(c).label),
          )
        : [],
    [data, target.platform],
  );
  const mrItems = useMemo(
    () => (data?.kind === "mrs" ? data.items.map(readMr) : []),
    [data],
  );
  const showRepo =
    target.scope === "group" || new Set(issueItems.map((i) => i.repo)).size > 1;

  type Item = Ticket | Mr | Pipeline;
  const replace = (x: Item) => {
    const c = replaceListItem(target, x);
    if (!c || activeTarget.current !== target) return;
    ++seq.current;
    setData(c.data);
    setAt(c.at ?? 0);
    setLoading(false);
  };

  const move = async (x: Ticket, column: string) => {
    if (data?.kind !== "issues") return;
    setBusy((b) => new Set(b).add(x.id));
    try {
      const moved = await data.move(x, column);
      replace(moved);
      notify(
        t("board.moved", { key: x.key, column: columnMeta(column).label }),
      );
    } catch (e) {
      if (e instanceof ConflictError) replace(e.latest);
      notify(
        t("board.moveFailed", {
          key: x.key,
          message:
            e instanceof ConflictError ? t("drawer.conflict") : errText(e),
        }),
        "error",
      );
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(x.id);
        return n;
      });
    }
  };

  const openId = params.get("open");
  const open = useCallback(
    (id: string | null) => setParams({ open: id }),
    [setParams],
  );
  const close = useCallback(() => open(null), [open]);
  const opened = openId
    ? (data?.items as Item[] | undefined)?.find((x) => x.id === openId)
    : undefined;
  const expanded = params.get("full") === "1";
  const detailMode = useMemo(
    () => ({
      expanded,
      toggle: () => setParams({ full: expanded ? null : "1" }, true),
    }),
    [expanded, setParams],
  );
  const [todayTick, setTodayTick] = useState(0);

  const url = trackerUrl(target);
  const KindIcon = KIND_ICON[view.kind];
  const sub = [
    target.project || target.team,
    view.who !== "all" ? t(`view.who.${view.who as "mine"}`) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const header = (
    <header className="sd-topbar sd-viewhead">
      {props.lead}
      <Popover
        className="sd-viewpick"
        button={({ open: o, toggle }) => (
          <button
            type="button"
            className="sd-viewname"
            aria-expanded={o}
            aria-haspopup="menu"
            onClick={toggle}
          >
            <KindIcon className="sd-icon sd-muted" />
            <h1>{view.name}</h1>
            <ChevronDown className="sd-icon sd-icon-xs sd-muted" />
          </button>
        )}
      >
        {(closeMenu) => (
          <>
            {props.views.map((v) => {
              const I = KIND_ICON[v.kind];
              return (
                <MenuItem
                  key={v.id}
                  icon={<I className="sd-icon sd-muted" />}
                  checked={v.id === view.id}
                  onClick={() => (
                    closeMenu(),
                    props.go(`#/v/${encodeURIComponent(v.id)}`)
                  )}
                >
                  {v.name}
                </MenuItem>
              );
            })}
            <div className="sd-menu-foot">
              <button
                type="button"
                className="sd-pop-item"
                onClick={() => (closeMenu(), props.onEditView(null))}
              >
                <Plus className="sd-icon" />
                <span className="sd-nav-text">{t("view.new")}</span>
              </button>
            </div>
          </>
        )}
      </Popover>
      {sub ? (
        <span className="sd-muted sd-ellipsis sd-hide-narrow sd-viewsub">
          {sub}
        </span>
      ) : null}
      <span className="sd-toolbar-gap" />
      <label className="sd-search">
        <Search className="sd-icon" />
        <span className="sd-visually-hidden">{t("filter.search")}</span>
        <input
          ref={searchRef}
          type="search"
          value={q}
          placeholder={t(`filter.search.${view.kind}`)}
          onChange={(e) => setQ(e.target.value)}
        />
        <kbd className="sd-kbd sd-hide-narrow">/</kbd>
      </label>
      <span
        className="sd-muted sd-num sd-hide-narrow sd-synced"
        title={
          loading
            ? t("view.syncing")
            : at
              ? new Date(at).toLocaleString(uiLocale())
              : undefined
        }
      >
        {loading ? t("view.syncing") : at ? t("view.synced") : ""}
      </span>
      {props.write && review.ci && data?.kind === "pipelines" && !oneProject ? (
        <RunPipeline
          control={review.ci}
          project={target.project}
          initialRef={target.branch}
          refs={[...new Set(data.items.map((x) => x.ref).filter((ref) => !ref.startsWith("!")))]}
          onStarted={(pipeline) => void load().then(() => open(pipeline.id))}
        />
      ) : null}
      <button
        type="button"
        className="sd-btn sd-btn-ghost sd-btn-icon"
        title={t("view.refresh")}
        aria-label={t("view.refresh")}
        disabled={loading}
        onClick={() => void load()}
      >
        <RefreshCw className={loading ? "sd-icon sd-spin" : "sd-icon"} />
      </button>
      {url ? (
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon"
          title={t("view.openTracker")}
          aria-label={t("view.openTracker")}
          onClick={() => host.openUrl(url, true)}
        >
          <ExternalLink className="sd-icon" />
        </button>
      ) : null}
      <button
        type="button"
        className="sd-btn sd-btn-ghost sd-btn-icon"
        title={t("view.edit")}
        aria-label={t("view.edit")}
        onClick={() => props.onEditView(view.id)}
      >
        <Pencil className="sd-icon" />
      </button>
    </header>
  );

  const vp = {
    view,
    params,
    setParams,
    query: params.get("q") ?? "",
    openId,
    onOpen: open as (id: string) => void,
    onEscape: close,
    searchRef,
  };
  const today =
    view.kind === "issues" && params.get("layout") === "timeline" ? (
      <button
        type="button"
        className="sd-btn"
        onClick={() => setTodayTick((n) => n + 1)}
      >
        {t("tl.today")}
      </button>
    ) : null;

  let body: ReactNode;
  if (oneProject) {
    body = (
      <State
        icon={<CircleAlert className="sd-icon" />}
        title={view.name}
        text={t("view.problem.pipelinesGroup")}
      >
        <button
          type="button"
          className="sd-btn"
          onClick={() => props.onEditView(view.id)}
        >
          <Settings2 className="sd-icon" />
          {t("view.edit")}
        </button>
      </State>
    );
  } else if (error && !data) {
    body = (
      <State
        icon={<CircleAlert className="sd-icon sd-tone-bad" />}
        title={t("view.loadFailed", { name: view.name })}
        text={error.unauthorized ? t("error.unauthorized") : error.text}
      >
        <button type="button" className="sd-btn" onClick={() => void load()}>
          {t("common.retry")}
        </button>
      </State>
    );
  } else if (!data) {
    body = <Skeleton />;
  } else if (data.kind === "issues") {
    body = (
      <IssuesView
        {...vp}
        items={issueItems}
        columns={data.columns}
        write={props.write}
        busy={busy}
        todayTick={todayTick}
        showRepo={showRepo}
        onMove={(x, c) => void move(x, c)}
        proof={issueProof}
        hostName={host.id}
      >
        {today}
      </IssuesView>
    );
  } else if (data.kind === "mrs") {
    body = <MrsView {...vp} items={mrItems} proof={mrProof} />;
  } else {
    body = <PipelinesView {...vp} items={data.items} />;
  }

  const labelNames = (data && data.kind !== "pipelines" ? data.items : []).flatMap((x) => x.labels);
  const pane = {
    target,
    write: props.write,
    compound: props.compound ?? false,
    onChange: replace,
    onClose: close,
  };
  const detail =
    opened && data?.kind === "issues" ? (
      <ItemPane
        {...pane}
        item={{ kind: "issue", ticket: opened as Ticket }}
        columns={data.columns}
        knownLabels={[...new Set(labelNames)]}
        onMove={move}
      />
    ) : opened && data?.kind === "mrs" ? (
      <ItemPane
        {...pane}
        item={{ kind: "mr", mr: opened as Mr }}
        columns={[]}
        knownLabels={[...new Set([...colors.keys(), ...labelNames])]}
      />
    ) : opened && data?.kind === "pipelines" ? (
      <PipelineDrawer
        pipeline={opened as Pipeline}
        client={review}
        write={props.write}
        onChange={replace}
        onClose={close}
      />
    ) : null;

  return (
    <>
      <LabelColors.Provider value={colors}>
        <DetailMode.Provider value={detailMode}>
          {header}
          {props.banner}
          {error && data ? (
            <div
              className="sd-notice sd-notice-error sd-notice-row sd-inset"
              role="alert"
            >
              <p>
                {t("view.loadFailed", { name: view.name })}: {error.text}
              </p>
              <button
                type="button"
                className="sd-btn"
                onClick={() => void load()}
              >
                {t("common.retry")}
              </button>
            </div>
          ) : null}
          <div
            className="sd-work"
            data-detail={detail ? (expanded ? "full" : "side") : undefined}
            aria-busy={loading}
          >
            <div className="sd-pane">{body}</div>
            {detail}
          </div>
        </DetailMode.Provider>
      </LabelColors.Provider>
    </>
  );
}

export function State(props: {
  icon: ReactNode;
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="sd-content">
      <div className="sd-state">
        <span className="sd-state-icon">{props.icon}</span>
        <h2>{props.title}</h2>
        {props.text ? <p>{props.text}</p> : null}
        {props.children}
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="sd-content">
      <div className="sd-list" aria-hidden="true">
        {Array.from({ length: 14 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
          <div key={i} className="sd-row">
            <span className="sd-skeleton sd-sk-dot" />
            <span className="sd-row-main">
              <span
                className="sd-skeleton sd-sk-line"
                style={{ width: `${40 + ((i * 17) % 40)}%` }}
              />
              <span className="sd-skeleton sd-sk-meta" />
            </span>
            <span className="sd-skeleton sd-sk-side" />
          </div>
        ))}
      </div>
    </div>
  );
}

const firstHit = (m: Map<string, TopicSummary>, refs: string[]) => {
  for (const r of refs) {
    const s = m.get(refKey(r));
    if (s) return s;
  }
  return null;
};
