import type { Check } from "@schema/Check";
import type { Decision } from "@schema/Decision";
import type { Insight } from "@schema/Insight";
import type { OpenItem } from "@schema/OpenItem";
import {
  BookOpen,
  Bot,
  CircleHelp,
  ExternalLink,
  Files,
  Info,
  Link2,
  Lock,
  Play,
  User,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Download,
  FileText,
  FolderOpen,
  GitCommitHorizontal,
  Layers3,
  ListChecks,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  RefreshCw,
  Scale,
  Search,
  Server,
  Trash2,
  TriangleAlert,
  BarChart3,
  Route,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type FoundProject, coreApi } from "../core/api";
import { copyThen } from "../host/clipboard";
import { useHost } from "../host/context";
import { FlowStrip } from "./FlowStrip";
import { useAsk } from "./ask";
import { INTL, TranslateProvider, useT } from "../i18n";
import { FlowsTab } from "./FlowsTab";
import { useInsightT } from "./language";
import { Affects, More, leadLines } from "./Prose";
import {
  Confirm,
  FilterMenu,
  MenuItem,
  MenuTitle,
  Popover,
  Tabs,
  useNotify,
} from "../kit/overlay";
import { ago } from "../work/board";
import { DiagramCard } from "./Diagram";
import {
  type TopicSummary,
  lastWrite,
  refreshOverview,
  useOverview,
  useProjectQueue,
} from "./overview";
import {
  BRIEF_WORDS,
  type Env,
  LAYERS,
  type Proof,
  type ReadResult,
  type Shown,
  type StaleResult,
  type TopicFile,
  actorName,
  blockers,
  briefWords,
  checklist,
  count,
  has,
  insightApi,
  live,
  loadEnvs,
  missingEvidence,
  reportCsv,
  reportMarkdown,
  refKey,
  saveEnvs,
  shortSha,
  shown,
  signature,
  supersededBy,
} from "./model";

/** AC-I09: a file the agent writes shows up in at most 5 s. */
const POLL = 4000;
const PROJECT_KEY = "seamdeck.insight.pinned";
const projectListeners = new Set<() => void>();
const subscribeProjects = (cb: () => void) => {
  projectListeners.add(cb);
  return () => { projectListeners.delete(cb); };
};
const projectName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
let volatileProjects: string | null = null;
function savedProjects() {
  try { return volatileProjects ?? localStorage.getItem(PROJECT_KEY) ?? "[]"; }
  catch { return volatileProjects ?? "[]"; }
}
function saveProjects(paths: string[]) {
  const data = JSON.stringify([...new Set(paths)]);
  try { localStorage.setItem(PROJECT_KEY, data); volatileProjects = null; }
  catch { volatileProjects = data; }
  projectListeners.forEach((notify) => notify());
}

const PROJECT_PROMPT_KEY = "seamdeck.insight.projectPromptDismissed";
const promptListeners = new Set<() => void>();
const subscribePrompt = (cb: () => void) => {
  promptListeners.add(cb);
  return () => { promptListeners.delete(cb); };
};
let volatilePromptDismissed = false;
function readPromptDismissed(): boolean {
  try { return volatilePromptDismissed || localStorage.getItem(PROJECT_PROMPT_KEY) === "1"; }
  catch { return volatilePromptDismissed; }
}
function dismissProjectPrompt() {
  volatilePromptDismissed = true;
  try { localStorage.setItem(PROJECT_PROMPT_KEY, "1"); }
  catch { /* ignore storage errors in restricted frames */ }
  promptListeners.forEach((notify) => notify());
}

/** Whether the user dismissed the startup prompt to pick an Insight project. */
export function useProjectPromptDismissed(): [boolean, () => void] {
  const dismissed = useSyncExternalStore(subscribePrompt, readPromptDismissed);
  return [dismissed, dismissProjectPrompt];
}

export type InsTab =
  "brief" | "checks" | "flows" | "open" | "decisions" | "map" | "charts";
const TABS: InsTab[] = [
  "brief",
  "checks",
  "flows",
  "open",
  "decisions",
  "map",
  "charts",
];
const isTab = (s: string | null): s is InsTab =>
  !!s && (TABS as string[]).includes(s);

export const topicTitle = (t: TopicFile): string => {
  const slug = t.dir.split("/").pop() ?? t.dir;
  const s = slug.replace(/[-_]+/g, " ").trim();
  return s ? s[0]?.toUpperCase() + s.slice(1) : t.insight.topic;
};

const isUrl = (s: string) => /^https?:\/\//i.test(s);
const fmtDay = (iso: string, locale: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(locale, { day: "numeric", month: "short" });
};
const fmtDate = (locale: string, iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
};

const ignoreProjectChanges = () => () => undefined;

export function useProject(): [
  string | null,
  (p: string | null) => void,
  string[],
] {
  const host = useHost();
  const getProject = useCallback(() => host.project(), [host]);
  const openProject = useSyncExternalStore(
    host.onProjectChange ?? ignoreProjectChanges,
    getProject,
  );
  const saved = useSyncExternalStore(subscribeProjects, savedProjects);
  const projects = useMemo(() => {
    if (!host.capabilities.projectPicker) return openProject ? [openProject] : [];
    let pinned: string[] = [];
    try {
      const list: unknown = JSON.parse(saved);
      if (Array.isArray(list)) pinned = list.filter((x) => typeof x === "string" && x);
    } catch { /* Ignore invalid preferences. */ }
    return [...new Set([...(openProject ? [openProject] : []), ...pinned])];
  }, [host, openProject, saved]);
  const pick = useCallback((path: string | null) => {
    saveProjects(path ? [path, ...projects] : projects.slice(1));
  }, [projects]);
  return [projects[0] ?? null, pick, projects];
}

/** The last read per project, kept across page switches. */
const lastRead = new Map<string, ReadResult>();
export const resetInsightCache = () => lastRead.clear();

/** The Insight page: topics of one project, each as Brief, Checks, Open items, Decisions and Map. */
export function InsightPage(props: {
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  lead: ReactNode;
  canDelete: boolean;
}) {
  const [current, , recent] = useProject();
  // Never resolve an untrusted URL as a new local project.
  const selected = props.params.get("repo");
  const project = selected && recent.includes(selected) ? selected : current;
  const multi = recent.length > 1 && !props.params.has("topic") && (!selected || !recent.includes(selected));
  return <ProjectPage key={project ?? ""} {...props} project={project} recent={recent} multi={multi} />;
}

function ProjectPage(props: Parameters<typeof InsightPage>[0] & {
  project: string | null;
  recent: string[];
  multi: boolean;
}) {
  const t = useInsightT();
  const host = useHost();
  const { project, recent, multi } = props;
  const select = (repo: string | null) => props.setParams({
    repo, pick: null, topic: null, tab: null, item: null, q: null, st: null,
    flag: null, layer: null, topicsQ: null, risk: null, attn: null,
  });
  const api = useMemo(
    () => (project ? insightApi(host, project) : null),
    [host, project],
  );
  const [res, setRes] = useState<ReadResult | null>(() =>
    project ? (lastRead.get(project) ?? null) : null,
  );
  const addProjects = (paths: string[], incomplete: boolean) => {
    saveProjects([...recent.filter((p) => p !== host.project()), ...paths]);
    props.setParams({ pick: null, topic: null, repo: paths.length === 1 ? paths[0]! : null,
      partial: incomplete ? "1" : null, topicsQ: null, risk: null, attn: null, tab: null,
      item: null, q: null, flag: null, st: null, layer: null, combined: null });
  };
  const picker = useFolderPicker(addProjects);
  const queue = useProjectQueue(host, multi ? recent : NO_PROJECTS);
  const [err, setErr] = useState<string | null>(null);
  const [stamp, setStamp] = useState("");
  const sig = useRef(res ? signature(res) : "");
  const serverStamp = useRef<string | null>(null);

  const tick = useCallback(async (force = false) => {
    if (!api) return;
    try {
      const st = await api.stamp().catch(() => null);
      if (!force && sig.current && st && st.stamp === serverStamp.current) {
        setErr(null);
        return;
      }
      if (st) serverStamp.current = st.stamp;
      const r = await api.read();
      if (project)
        void refreshOverview(host, project, r).catch(() => undefined);
      const s = signature(r);
      if (project) lastRead.set(project, r);
      if (s !== sig.current) {
        sig.current = s;
        setRes(r);
        setStamp(String(Date.now()));
      }
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [api, host, project]);

  // Back to Insight: the last read shows at once while a fresh one runs.
  useEffect(() => {
    const last = project ? lastRead.get(project) : undefined;
    sig.current = last ? signature(last) : "";
    serverStamp.current = null;
    setRes(last ?? null);
    setErr(null);
    void tick(true);
    const h = setInterval(
      () => document.visibilityState === "visible" && void tick(false),
      POLL,
    );
    const offRev = host.onRevisionChange?.(() => void tick(true));
    return () => {
      clearInterval(h);
      offRev?.();
    };
  }, [tick, host]);

  const topics = res?.topics ?? [];
  const slug = props.params.get("topic");
  const owner = props.params.get("repo");
  const topic = slug && (!owner || owner === project) ? topics.find((x) => x.dir === slug) : undefined;
  const attn = props.params.get("attn") === "1";

  let body: ReactNode;
  if (!project || props.params.get("pick") === "1") {
    body = (
      <ProjectPicker
        recent={recent}
        current={project}
        cancel={() => props.setParams({ pick: null })}
        onPick={addProjects}
      />
    );
  } else if (!res && !multi) {
    body = err ? (
      <div className="sd-content">
        <div className="sd-state">
          <span className="sd-state-icon">
            <CircleAlert className="sd-icon sd-tone-bad" />
          </span>
          <h2>{t("ins.loadFailed")}</h2>
          <p>{err}</p>
          <button
            type="button"
            className="sd-btn"
            onClick={() => props.setParams({ pick: "1" })}
          >
            {t("ins.pickProject")}
          </button>
        </div>
      </div>
    ) : (
      <div className="sd-content">
        <div className="sd-skeleton sd-skeleton-block" />
      </div>
    );
  } else if (!multi && res && !topics.length && !res.errors.length) {
    body = (
      <div className="sd-content">
        <div className="sd-state">
          <span className="sd-state-icon">
            <BookOpen className="sd-icon" />
          </span>
          <h2>{t("ins.none")}</h2>
          <p>{t("ins.noneHint", { dir: res.root })}</p>
          <ErrorCards res={res} />
        </div>
      </div>
    );
  } else if (!topic) {
    body = (
      <TopicsList
        queue={multi ? queue : null}
        project={project}
        attn={attn}
        query={props.params.get("topicsQ") ?? ""}
        risk={props.params.get("risk") ?? ""}
        update={(patch) => props.setParams(patch, true)}
        open={(dir, owner) =>
          props.setParams({ repo: owner, combined: multi ? "1" : null, topic: dir, tab: null, q: null, layer: null, flag: null, st: null, item: null })
        }
      />
    );
  } else if (api && res) {
    body = (
      <Dossier
        key={topic.dir}
        api={api}
        project={project}
        topic={topic}
        res={res}
        stamp={stamp}
        params={props.params}
        setParams={props.setParams}
        canDelete={props.canDelete}
        onDeleted={() => void tick()}
      />
    );
  }

  return (
    <TranslateProvider t={t}>
      <header className="sd-topbar sd-viewhead">
        {props.lead}
        <div className="sd-crumbs">
          <span className="sd-muted">{t("nav.insight")}</span>
          <ChevronRight className="sd-icon sd-icon-xs sd-muted" />
          {topic ? (
            <button
              type="button"
              className="sd-crumb-link"
              onClick={() =>
                props.setParams({
                  topic: null,
                  repo: props.params.has("combined") ? null : props.params.get("repo"),
                  combined: null,
                  tab: null,
                  item: null,
                  q: null,
                  st: null,
                  flag: null,
                })
              }
            >
              {attn ? t("nav.attention") : t("nav.topics")}
            </button>
          ) : (
            <h1>{attn ? t("nav.attention") : t("nav.topics")}</h1>
          )}
          {topic ? (
            <ChevronRight className="sd-icon sd-icon-xs sd-muted" />
          ) : null}
        </div>
        {topic && topics.length ? (
          <>
            <Popover
              className="sd-viewpick"
              button={({ open, toggle }) => (
                <button
                  type="button"
                  className="sd-viewname"
                  aria-expanded={open}
                  aria-haspopup="menu"
                  title={t("ins.switchTopic")}
                  onClick={toggle}
                >
                  <span className="sd-ellipsis">{topicTitle(topic)}</span>
                  <ChevronDown className="sd-icon sd-icon-xs sd-muted" />
                </button>
              )}
            >
              {(close) => (
                <>
                  <MenuTitle>{t("ins.topicsHere")}</MenuTitle>
                  {topics.map((x) => {
                    const n = count(live(x.insight));
                    return (
                      <MenuItem
                        key={x.dir}
                        checked={x.dir === topic.dir}
                        hint={`${n.pass}/${n.total}`}
                        onClick={() => (
                          close(),
                          props.setParams({ topic: x.dir, tab: null, q: null })
                        )}
                      >
                        {topicTitle(x)}
                      </MenuItem>
                    );
                  })}
                </>
              )}
            </Popover>
          </>
        ) : null}
        <span className="sd-toolbar-gap" />
        {project ? (
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-ins-project"
            title={project}
            onClick={() => props.setParams({ pick: "1" })}
            disabled={!host.capabilities.projectPicker && !!host.project()}
            aria-label={t("ins.pickProject")}
          >
            <FolderOpen className="sd-icon" />
            <span className="sd-ellipsis">
              {multi ? t("ins.allProjects") : projectName(project)}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon"
          aria-label={t("view.refresh")}
          title={t("view.refresh")}
          onClick={() => multi ? queue.reload() : ((sig.current = ""), void tick())}
        >
          <RefreshCw className="sd-icon" />
        </button>
      </header>
      {host.capabilities.projectPicker && project && !props.params.has("pick") && !topic ? (
        <div className="sd-projects">
          {recent.length > 1 ? (
            <select className="sd-input" aria-label={t("ins.allProjects")} value={multi ? "" : project}
              onChange={(e) => select(e.target.value || null)}>
              <option value="">{t("ins.allProjects")} ({recent.length})</option>
              {recent.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          ) : null}
          <button type="button" className="sd-btn" disabled={picker.busy} onClick={() => void picker.open()}>
            <FolderOpen className="sd-icon" />{picker.busy ? t("ins.scanning") : t("ins.addFolder")}
          </button>
          {picker.error ? <span role="alert">{picker.error}</span> : null}
        </div>
      ) : null}
      {props.params.has("partial") ? <p className="sd-notice sd-notice-warn" role="status">{t("ins.partial")}</p> : null}
      {res && err && !multi ? (
        <div className="sd-notice sd-notice-error sd-inset" role="alert">
          <p>{err}</p>
        </div>
      ) : null}
      {body}
    </TranslateProvider>
  );
}

/** Rows shown before "show more": the path box below stays on screen. */
const NO_PROJECTS: string[] = [];
const PICKER_ROWS = 6;
const SOURCE_LABEL: Record<string, string> = {
  antigravity: "Antigravity",
  "claude-code": "Claude Code",
  codex: "Codex",
};

function useFolderPicker(onPick: (paths: string[], partial: boolean) => void, showPath?: (p: string) => void) {
  const t = useT();
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const open = async (path?: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const api = coreApi(host);
      const folder = path ?? await api.pickDir(t("ins.pickProject"));
      if (!folder || !mounted.current) return;
      showPath?.(folder);
      const result = await api.nested(folder);
      if (mounted.current) onPick(result.roots?.length ? result.roots : [folder], result.partial ?? false);
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return { busy, error, open };
}

/** The folder picker on its own, for pages outside Insight. `onDone` gets the folder, or null on cancel. */
export function PickProject({ onDone }: { onDone: (path: string | null) => void }) {
  const host = useHost();
  const [current, , recent] = useProject();
  return (
    <ProjectPicker
      recent={recent}
      current={current}
      cancel={() => onDone(null)}
      onPick={(paths) => {
        // The one just chosen comes first, so every page follows it.
        saveProjects([...paths, ...recent.filter((p) => p !== host.project() && !paths.includes(p))]);
        onDone(paths[0] ?? null);
      }}
    />
  );
}

function ProjectPicker(props: {
  recent: string[];
  current: string | null;
  onPick: (paths: string[], partial: boolean) => void;
  cancel: () => void;
}) {
  const t = useT();
  const host = useHost();
  const [v, setV] = useState(props.current ?? "");
  const { busy, error, open } = useFolderPicker(props.onPick, setV);
  // `undefined` while asking, `[]` when no harness knows a repository (or the host cannot say).
  const [found, setFound] = useState<FoundProject[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    coreApi(host)
      .projects()
      .then((r) => live && setFound(r))
      .catch(() => live && setFound([]));
    return () => {
      live = false;
    };
  }, [host]);
  const [all, setAll] = useState(false);
  const shown = all ? (found ?? []) : (found ?? []).slice(0, PICKER_ROWS);

  return (
    <div className="sd-content">
      <form
        className="sd-state sd-ins-pick"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) void open(v.trim());
        }}
      >
        <span className="sd-state-icon">
          <FolderOpen className="sd-icon" />
        </span>
        <h2>{t("ins.pickProject")}</h2>
        <p>{t("ins.pickHint")}</p>
        <div className="sd-project-actions">
          <button type="button" className="sd-btn sd-btn-primary" disabled={busy} onClick={() => void open()}>
            <FolderOpen className="sd-icon" />{t("ins.addFolder")}
          </button>
          {props.current ? <button type="button" className="sd-btn" disabled={busy} onClick={() => void open(props.current!)}>{t("ins.scanAgain")}</button> : null}
          {props.current ? <button type="button" className="sd-btn sd-btn-ghost" onClick={props.cancel}>{t("common.cancel")}</button> : null}
        </div>
        {busy ? <p role="status">{t("ins.scanning")}</p> : null}
        {error ? <p role="alert" className="sd-notice sd-notice-error">{error}</p> : null}
        {props.recent.length ? (
          <ul className="sd-ins-found" aria-label={t("ins.allProjects")}>
            {props.recent.map((p) => (
              <li className="sd-project-entry" key={p}>
                <button type="button" className="sd-linkbtn sd-mono" disabled={busy} onClick={() => props.onPick([p], false)}>{p}</button>
                {p !== host.project() ? <button type="button" className="sd-btn sd-btn-ghost" disabled={busy}
                  aria-label={t("ins.removeProject", { path: p })} title={t("ins.removeProject", { path: p })}
                  onClick={() => saveProjects(props.recent.filter((x) => x !== p && x !== host.project()))}>×</button> : null}
              </li>
            ))}
          </ul>
        ) : null}
        <details className="sd-project-manual" open={!!error}>
          <summary>{t("ins.projectPath")}</summary>
        <div className="sd-ins-pick-row">
          <input
            className="sd-input sd-mono"
            value={v}
            placeholder="/home/me/code/app"
            aria-label={t("ins.projectPath")}
            onChange={(e) => setV(e.target.value)}
            disabled={busy}
          />
          <button
            type="submit"
            className="sd-btn sd-btn-primary"
            disabled={!v.trim().startsWith("/") && !/^[a-z]:\\/i.test(v.trim())}
          >
            {t("ins.open")}
          </button>
        </div>
        </details>
        {found?.length ? (
          <>
            <p className="sd-ins-other">{t("ins.pickFound")}</p>
            <ul className="sd-ins-found" aria-label={t("ins.pickFound")}>
              {shown.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    className="sd-ins-found-row"
                    aria-current={f.path === props.current ? "true" : undefined}
                    disabled={busy}
                    onClick={() => void open(f.path)}
                  >
                    <span className="sd-ins-found-name">
                      {f.worktree ? `${f.name} (${t("ins.worktree")})` : f.name}
                    </span>
                    <span
                      className={
                        f.topics
                          ? "sd-ins-found-topics is-on"
                          : "sd-ins-found-topics"
                      }
                    >
                      {!f.topics
                        ? t("ins.noTopics")
                        : t(f.topics === 1 ? "ins.topicOne" : "ins.topicMany", {
                            n: f.topics,
                          })}
                    </span>
                    <span className="sd-ins-found-path sd-mono" title={f.path}>
                      {f.path}
                    </span>
                    <span className="sd-ins-found-src">
                      {f.sources.map((s) => SOURCE_LABEL[s] ?? s).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {found.length > shown.length ? (
              <button
                type="button"
                className="sd-linkbtn"
                onClick={() => setAll(true)}
              >
                {t("ins.showMore", { n: found.length - shown.length })}
              </button>
            ) : null}
          </>
        ) : (
          <p className="sd-ins-other">
            {found === undefined ? t("ins.pickLooking") : null}
          </p>
        )}
      </form>
    </div>
  );
}

/** Entry to Insight: one row per topic, worst first; "Needs attention" keeps only those with work. */
function TopicsList({
  project,
  queue,
  attn,
  query: q,
  risk,
  update,
  open,
}: {
  attn: boolean;
  query: string;
  risk: string;
  update: (patch: Record<string, string | null>) => void;
  project: string;
  queue: ReturnType<typeof useProjectQueue> | null;
  open: (dir: string, owner: string) => void;
}) {
  const t = useT();
  const host = useHost();
  const ask = useAsk();
  const single = useOverview(host, queue ? null : project);
  const ov = queue ?? single;
  if (!ov)
    return (
      <div className="sd-content">
        <div className="sd-skeleton sd-skeleton-block" />
      </div>
    );
  const needle = q.trim().toLowerCase();
  const items = queue ? queue.topics : single?.topics.map((x) => ({ ...x, project, root: single.root })) ?? [];
  const matches = items.filter(
    (x) =>
      (!attn || x.attention) &&
      (!needle ||
        `${x.project} ${x.id} ${x.dir} ${x.dir.replace(/[-_]+/g, " ")} ${x.refs.join(" ")}`.toLowerCase().includes(needle)),
  );
  const filters = [
    { key: "", label: t("filter.all"), rows: matches },
    { key: "fail", label: t("ins.col.failing"), rows: matches.filter((x) => x.fail) },
    { key: "recheck", label: t("ins.col.recheck"), rows: matches.filter((x) => x.recheck) },
    { key: "blocked", label: t("ins.col.blockers"), rows: matches.filter((x) => x.blockers) },
    { key: "unknown", label: t("ins.unknownAge"), rows: matches.filter((x) => x.recheck === null) },
  ];
  const active = filters.find((f) => f.key === risk) ?? filters[0]!;
  const rows = active.rows;
  const title = (x: TopicSummary) =>
    topicTitle({ dir: x.dir, insight: { topic: x.id } } as TopicFile);
  return (
    <div className="sd-content">
      <div className="sd-pagehead">
        <div>
          <h2>{attn ? t("nav.attention") : t("nav.topics")}</h2>
          <p>
            {attn ? t("ins.attnIntro") : t("ins.topicsIntro", { dir: single?.root ?? "docs/insights" })}
          </p>
        </div>
        <label className="sd-search">
          <Search className="sd-icon" />
          <input
            type="search"
            value={q}
            placeholder={t("ins.filterTopics")}
            aria-label={t("ins.filterTopics")}
            onChange={(e) => update({ topicsQ: e.target.value })}
          />
        </label>
      </div>
      <div className="sd-toolbar sd-topics-bar">
        <div className="sd-queue" role="group" aria-label={t("nav.topics")}>
          {filters.map((f) => f.key === "unknown" && !f.rows.length && active !== f ? null : (
            <button key={f.key} type="button" aria-pressed={active === f} onClick={() => update({ risk: f.key })}>
              {f.label} <span>{f.rows.length}</span>
            </button>
          ))}
        </div>
        <span className="sd-toolbar-gap" />
        <span className="sd-hint" role="status">
          {t("ins.topicsSorted", { n: rows.length })}
        </span>
      </div>
      <div className="sd-pad sd-topics">
        {queue?.loading ? <p role="status">{t("common.loading")}</p> : null}
        {queue?.failed.map((p) => <p key={p} className="sd-notice sd-notice-error" role="alert">{t("ins.loadFailed")}: {p}</p>)}
        {ov.errors.length ? (
          <ErrorCards res={{ root: single?.root ?? "docs/insights", topics: [], errors: ov.errors }} />
        ) : null}
        {rows.length ? (
          <div className="sd-ct">
            <table className="sd-dt sd-queue-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>{t("ins.col.topic")}</th>
                  <th>{t("ins.col.proof")}</th>
                  <th className="sd-hide-narrow">{t("ins.col.failing")}</th>
                  <th className="sd-hide-narrow">{t("ins.col.recheck")}</th>
                  <th className="sd-hide-narrow">{t("ins.col.blockers")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr
                    key={JSON.stringify([x.project, x.dir])}
                    className="sd-topic-row"
                    onClick={() => open(x.dir, x.project)}
                  >
                    <td>
                      <span className="sd-tag sd-mono">{x.id}</span>
                    </td>
                    <td>
                      <div className="sd-dt-cell">
                        <button
                          type="button"
                          className="sd-topic-open"
                          onClick={(e) => (e.stopPropagation(), open(x.dir, x.project))}
                        >
                          {title(x)}
                        </button>
                        <span className="sd-muted">
                          {[
                            queue ? x.project : "",
                            x.refs.join(" · ") || t("ins.noRefs"),
                            x.last ? ago(x.last.at, Date.now(), INTL[t.locale]) : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="sd-topic-proof">
                        <ProofBar n={x.counts} small />
                        <span className="sd-muted">
                          {t("ins.nOfPass", {
                            n: x.counts.pass,
                            m: x.counts.total,
                          })}
                        </span>
                      </div>
                    </td>
                    <td className="sd-hide-narrow">
                      {x.fail ? (
                        <span className="sd-tag sd-tag-bad">
                          <CircleX className="sd-icon" />
                          {t("ins.nFailing", { n: x.fail })}
                        </span>
                      ) : (
                        <span className="sd-faint">0</span>
                      )}
                    </td>
                    <td className="sd-hide-narrow" data-unknown={x.recheck === null || undefined}>
                      {x.recheck ? (
                        <span className="sd-tag sd-tag-warn">
                          <RefreshCw className="sd-icon" />
                          {t("ins.nRecheck", { n: x.recheck })}
                        </span>
                      ) : (
                        <span className="sd-faint">
                          {x.recheck === null ? t("ins.unknownAge") : 0}
                        </span>
                      )}
                    </td>
                    <td className="sd-hide-narrow">
                      {x.blockers ? (
                        <span className="sd-tag sd-tag-warn">
                          <Lock className="sd-icon" />
                          {t("ins.nBlockers", { n: x.blockers })}
                        </span>
                      ) : (
                        <span className="sd-faint">0</span>
                      )}
                    </td>
                    <td className="sd-r">
                      <button
                        type="button"
                        className="sd-btn sd-btn-ghost sd-btn-icon"
                        aria-label={t("drawer.addToChat")}
                        title={t("drawer.addToChat")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void ask(x.project, { topic: x.id, ask: "mention" });
                        }}
                      >
                        <MessageSquarePlus className="sd-icon" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="sd-state">
            {queue?.loading || queue?.failed.length ? null : needle || risk ? (
              <>
                <Search className="sd-icon" />
                <h2>{t("filter.emptyHint")}</h2>
                <button type="button" className="sd-btn" onClick={() => update({ topicsQ: null, risk: null })}>
                  {t("filter.clear")}
                </button>
              </>
            ) : ov.errors.length ? null : (
              <><CircleCheck className="sd-icon" /><h2>{attn ? t("ins.attnNone") : t("ins.none")}</h2></>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorCards({ res }: { res: ReadResult }) {
  const t = useT();
  if (!res.errors.length) return null;
  return (
    <details className="sd-ins-errors">
      <summary>
        <TriangleAlert className="sd-icon sd-tone-bad" />
        <span>{t("ins.badFiles", { n: res.errors.length })}</span>
        <ChevronRight className="sd-icon sd-icon-xs sd-caret" />
      </summary>
      <ul>
        {res.errors.map((e) => (
          <li key={e.file}>
            <code>{e.file}</code>
            <ul>
              {e.diagnostics.map((d) => (
                <li key={`${d.pointer}${d.message}`}>
                  <span className="sd-muted">{d.pointer || d.rule}</span>{" "}
                  {d.message}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ── One topic ────────────────────────────────────────────────────────────
function Dossier(props: {
  api: ReturnType<typeof insightApi>;
  project: string;
  topic: TopicFile;
  res: ReadResult;
  stamp: string;
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const t = useInsightT(props.topic.insight.language);
  const notify = useNotify();
  const host = useHost();
  const { topic, api } = props;
  const ins = topic.insight;
  const checks = useMemo(() => live(ins), [ins]);
  const n = count(checks);
  const openItems = ins.open_items.filter((o) => o.status === "open");
  const tabParam = props.params.get("tab");
  const tab: InsTab =
    isTab(tabParam) && tabParam !== "brief" ? tabParam : "checks";
  const setTab = (x: InsTab, item?: string) =>
    props.setParams(
      { tab: x === "checks" ? null : x, item: item ?? null },
      true,
    );
  const focus = props.params.get("item");

  const [stale, setStale] = useState<StaleResult | null>(null);
  useEffect(() => {
    let alive = true;
    api.stale(ins.topic).then(
      (s) => alive && setStale(s),
      () => alive && setStale(null),
    );
    return () => {
      alive = false;
    };
  }, [api, ins.topic, props.stamp]);
  const staleIds = useMemo(
    () => new Map((stale?.checks ?? []).map((r) => [r.id, r])),
    [stale],
  );

  const [envs, setEnvs] = useState(() => loadEnvs(props.project));
  const env = envs.list.find((e) => e.name === envs.pick) ?? null;
  const updateEnvs = (v: { list: Env[]; pick: string }) => {
    saveEnvs(props.project, v);
    setEnvs(loadEnvs(props.project));
  };
  const [asking, setAsking] = useState(false);
  const last = lastWrite(ins);
  const st = props.params.get("st")?.split(",").filter(Boolean) ?? [];
  const pickSt = (k: Shown) =>
    props.setParams(
      { tab: null, st: st.length === 1 && st[0] === k ? null : k },
      true,
    );
  const retired = ins.checks.length - checks.length;
  const hints: Record<InsTab, string> = {
    brief: "",
    checks: t("ins.hint.checks"),
    flows: t("ins.hint.flows"),
    open: t("ins.hint.open"),
    decisions: t("ins.hint.decisions"),
    map: t("ins.hint.map"),
    charts: t("ins.hint.charts"),
  };

  return (
    <TranslateProvider t={t}>
    <div className="sd-content">
      <div className="sd-ins sd-topic">
        <header className="sd-thead">
          <div className="sd-thead-main">
            <div className="sd-thead-meta sd-thead-refs">
              <code className="sd-tag">{ins.topic}</code>
              {ins.refs.map((r) => {
                const url = /^https?:\/\//i.test(r) ? r : null;
                const other = props.res.topics.find(
                  (t) =>
                    t.insight.topic !== ins.topic &&
                    t.insight.refs.some((x) => refKey(x) === refKey(r)),
                );
                return (
                  <button
                    key={r}
                    type="button"
                    className="sd-chk-link"
                    title={
                      url
                        ? t("ins.openRef")
                        : other
                          ? t("ins.openRefTopic", { topic: other.insight.topic })
                          : t("ins.openRefNone")
                    }
                    onClick={() => {
                      if (url) host.openUrl(url, true);
                      else if (other)
                        props.setParams({ topic: other.insight.topic }, true);
                    }}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
            <h2>{topicTitle(topic)}</h2>
            <div className="sd-thead-meta">
              {last ? (
                <span className="sd-who-line" title={fmtDate(INTL[t.locale], last.at)}>
                  {last.agent ? (
                    <Bot className="sd-icon sd-icon-xs" />
                  ) : (
                    <User className="sd-icon sd-icon-xs" />
                  )}
                  {t("ins.lastBy", { who: last.who, when: ago(last.at, Date.now(), INTL[t.locale]) })}
                </span>
              ) : null}
              {stale?.head ? (
                <span>
                  HEAD <span className="sd-id">{shortSha(stale.head)}</span>
                </span>
              ) : stale ? (
                <span>{t("ins.noGit")}</span>
              ) : null}
            </div>
          </div>
          <div className="sd-thead-actions">
            {props.canDelete ? (
              <button
                type="button"
                className="sd-btn sd-btn-ghost sd-btn-icon"
                aria-label={t("ins.delete")}
                title={t("ins.delete")}
                onClick={() => setAsking(true)}
              >
                <Trash2 className="sd-icon" />
              </button>
            ) : null}
          </div>
        </header>
        <FlowStrip key={topic.dir} api={api} project={props.project} topic={topic} stamp={props.stamp} />
        <div className="sd-proofrow">
          <ProofBar n={n} />
          <div className="sd-legend">
            {(["pass", "fail", "not_verified"] as const).map((k) =>
              n[k] ? (
                <button
                  key={k}
                  type="button"
                  className={st.includes(k) ? "sd-lg is-on" : "sd-lg"}
                  aria-pressed={st.includes(k)}
                  onClick={() => pickSt(k)}
                >
                  <CheckGlyph s={k} label={t(`ins.st.${k}`)} />
                  <span>{t(`ins.st.${k}`)}</span>
                  <b>{n[k]}</b>
                </button>
              ) : null,
            )}
            {retired ? (
              <span className="sd-count">
                {t("ins.retiredN", { n: retired })}
              </span>
            ) : null}
          </div>
        </div>
        <Attention
          fail={n.fail}
          stale={stale}
          blockers={openItems.filter((o) => o.kind === "blocker").length}
          onShow={() =>
            props.setParams({ tab: null, flag: "attn", st: null }, true)
          }
          onStale={() =>
            props.setParams({ tab: null, flag: "stale", st: null }, true)
          }
        />
        {topic.warnings.length ? (
          <details className="sd-ins-warn sd-inset">
            <summary>
              <TriangleAlert className="sd-icon sd-tone-warn" />
              <span>{t("ins.warnings", { n: topic.warnings.length })}</span>
              <ChevronRight className="sd-icon sd-icon-xs sd-caret" />
            </summary>
            <ul>
              {topic.warnings.map((w) => (
                <li key={`${w.pointer}${w.message}`}>
                  <span className="sd-muted">{w.rule}</span> {w.message}
                  {w.pointer ? (
                    <code className="sd-muted"> {w.pointer}</code>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <div className="sd-inset">
          <ErrorCards res={props.res} />
        </div>
        <div className="sd-lensbar">
          <div
            className="sd-lens"
            role="tablist"
            aria-label={t("ins.sections")}
          >
            {(
              [
                [
                  "checks",
                  t("ins.tab.checks"),
                  checks.length,
                  <ListChecks key="i" className="sd-icon" />,
                ],
                ...(ins.flows?.length
                  ? [["flows", t("ins.tab.flows"), ins.flows.length, <Route key="i" className="sd-icon" />] as const]
                  : []),
                [
                  "open",
                  t("ins.tab.open"),
                  openItems.length,
                  <CircleAlert key="i" className="sd-icon" />,
                ],
                [
                  "decisions",
                  t("ins.tab.decisions"),
                  ins.decisions.length,
                  <Scale key="i" className="sd-icon" />,
                ],
                [
                  "map",
                  t("ins.tab.map"),
                  topic.diagrams.length,
                  <Network key="i" className="sd-icon" />,
                ],
                [
                  "charts",
                  t("ins.tab.charts"),
                  topic.charts.length,
                  <BarChart3 key="i" className="sd-icon" />,
                ],
              ] as const
            ).map(([k, label, c, icon]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                aria-pressed={tab === k}
                onClick={() => setTab(k)}
              >
                {icon}
                {label}
                <span className="sd-count">{c}</span>
              </button>
            ))}
          </div>
          <span className="sd-hint">{hints[tab]}</span>
        </div>
        {tab === "checks" ? (
          <div className="sd-cols">
            <div className="sd-col-main">
              <BriefCard ins={ins} />
              <ChecksTab
                ins={ins}
                proof={topic.proof}
                checks={checks}
                staleIds={staleIds}
                head={stale?.head ?? null}
                project={props.project}
                env={env}
                envs={envs}
                setEnvs={updateEnvs}
                focus={focus}
                params={props.params}
                setParams={props.setParams}
                goOpen={(id) => setTab("open", id)}
              />
            </div>
            <aside className="sd-rail" aria-label={t("ins.rail")}>
              <RailOpen
                ins={ins}
                goOpen={(id) => setTab("open", id)}
                goCheck={(id) =>
                  props.setParams(
                    { tab: null, item: id, q: null, st: null, flag: null },
                    true,
                  )
                }
              />
              <RailDecisions
                ins={ins}
                goDecision={(id) => setTab("decisions", id)}
              />
              <RailMap topic={topic} goMap={(f) => setTab("map", f)} />
            </aside>
          </div>
        ) : (
          <div className="sd-pad">
            {tab === "flows" ? <FlowsTab flows={ins.flows ?? []} /> : null}
            {tab === "open" ? (
              <OpenTab
                ins={ins}
                project={props.project}
                focus={focus}
                goCheck={(id) => props.setParams({ tab: null, item: id }, true)}
              />
            ) : null}
            {tab === "decisions" ? (
              <DecisionsTab
                ins={ins}
                focus={focus}
                goDecision={(id) => setTab("decisions", id)}
              />
            ) : null}
            {tab === "map" ? (
              <MapTab
                api={api}
                topic={topic}
                stamp={props.stamp}
                focus={focus}
              />
            ) : null}
            {tab === "charts" ? (
              <ChartsTab
                api={api}
                topic={topic}
                stamp={props.stamp}
                focus={focus}
              />
            ) : null}
          </div>
        )}
        <Confirm
          open={asking}
          title={t("ins.deleteTitle", { topic: topicTitle(topic) })}
          confirmLabel={t("common.remove")}
          cancelLabel={t("common.cancel")}
          kind="danger"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            api.remove(topic.file).then(
              () => {
                notify(t("ins.deleted", { file: topic.file }));
                props.setParams({ topic: null, tab: null });
                props.onDeleted();
              },
              (e) => notify((e as Error).message, "error"),
            );
          }}
        >
          <p>{t("ins.deleteBody", { file: topic.file })}</p>
        </Confirm>
      </div>
    </div>
    </TranslateProvider>
  );
}

// ── Check glyphs: the shape says the state, not only the colour (from the wireframes) ──
const CS: Record<Shown | "retired", { cls: string; svg: ReactNode }> = {
  pass: {
    cls: "cs-ok",
    svg: (
      <>
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path
          d="m4.9 8.2 2 2 4.1-4.5"
          fill="none"
          stroke="var(--sd-bg)"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  fail: {
    cls: "cs-fail",
    svg: (
      <>
        <rect
          x="2.2"
          y="2.2"
          width="11.6"
          height="11.6"
          rx="2.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </>
    ),
  },
  not_verified: {
    cls: "cs-nv",
    svg: (
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="2.1 2.1"
      />
    ),
  },
  retired: {
    cls: "cs-nv",
    svg: (
      <>
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path d="M4 12 12 4" stroke="currentColor" strokeWidth="1.5" />
      </>
    ),
  },
};
export function CheckGlyph({
  s,
  label,
}: {
  s: Shown | "retired";
  label: string;
}) {
  return (
    <span
      className={`sd-cs ${CS[s].cls}`}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {CS[s].svg}
      </svg>
    </span>
  );
}
/** Kept for callers outside the page (MR and issue drawers). */
export const StatusDot = ({ s, title }: { s: Shown; title?: string }) => (
  <CheckGlyph s={s} label={title ?? s} />
);

function ProofBar({
  n,
  small,
}: {
  n: { total: number; pass: number; fail: number; not_verified: number };
  small?: boolean;
}) {
  const t = useT();
  const parts = [
    ["pass", "p-ok"],
    ["fail", "p-fail"],
    ["not_verified", "p-nv"],
  ] as const;
  return (
    <div
      className={small ? "sd-prog sd-prog-sm" : "sd-prog"}
      role="img"
      aria-label={t("ins.statsChecks", {
        pass: n.pass,
        fail: n.fail,
        nv: n.not_verified,
      })}
    >
      {parts.map(([k, cls]) =>
        n[k] ? (
          <i key={k} className={cls} style={{ "--n": n[k] } as CSSProperties} />
        ) : null,
      )}
    </div>
  );
}

/** One line for what needs a look: failures, checks older than the code, blockers. */
function Attention(props: {
  fail: number;
  stale: StaleResult | null;
  blockers: number;
  onShow: () => void;
  onStale: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rows = props.stale?.checks.filter((r) => r.stale === true) ?? [];
  if (!props.fail && !rows.length && !props.blockers) return null;
  const files = [...new Set(rows.flatMap((r) => r.changed))];
  const parts: ReactNode[] = [];
  if (props.fail)
    parts.push(<span key="f">{t("ins.attnFail", { n: props.fail })}</span>);
  if (rows.length)
    parts.push(
      <button
        key="s"
        type="button"
        className="sd-linkbtn"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {t("ins.attnStale", { n: rows.length })}
      </button>,
    );
  if (props.blockers)
    parts.push(
      <span key="b">{t("ins.attnBlock", { n: props.blockers })}</span>,
    );
  return (
    <div className="sd-inset sd-attn">
      <div className="sd-banner sd-banner-warn" role="status">
        <TriangleAlert className="sd-icon" />
        <p>
          {parts.flatMap((p, i) => (i ? [" · ", p] : [p]))}
          {rows.length && props.stale?.head ? (
            <span className="sd-muted">
              {" "}
              {t("ins.nowAt", { head: shortSha(props.stale.head) })}
            </span>
          ) : null}
        </p>
        <button type="button" className="sd-btn" onClick={props.onShow}>
          {t("ins.showThese")}
        </button>
      </div>
      {open && rows.length ? (
        <div className="sd-ins-stale-body">
          <ul>
            {rows.map((r) => (
              <li key={r.id}>
                <code>{r.id}</code> <span className="sd-muted">{r.reason}</span>
              </li>
            ))}
          </ul>
          {files.length ? (
            <p className="sd-muted">
              {t("ins.changedFiles")}: {files.slice(0, 12).join(", ")}
              {files.length > 12 ? ` +${files.length - 12}` : ""}
            </p>
          ) : null}
          <button type="button" className="sd-btn" onClick={props.onStale}>
            {t("ins.showStale")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ── Brief ────────────────────────────────────────────────────────────────
function BriefCard({ ins }: { ins: Insight }) {
  const t = useT();
  const host = useHost();
  const [open, setOpen] = useState(true);
  const b = ins.brief;
  const w = briefWords(ins);
  const list = (title: string, items?: string[]) =>
    items?.length ? (
      <div>
        <div className="sd-hint">{title}</div>
        <ul className="sd-bullets">
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </div>
    ) : null;
  return (
    <section className="sd-card sd-brief" aria-label={t("ins.tab.brief")}>
      <div className="sd-card-head">
        <span>{t("ins.tab.brief")}</span>
        <span className="sd-hint">{t("ins.briefHint")}</span>
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon"
          aria-expanded={open}
          aria-label={open ? t("ins.collapse") : t("ins.expand")}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? (
            <ChevronUp className="sd-icon" />
          ) : (
            <ChevronDown className="sd-icon" />
          )}
        </button>
      </div>
      <p className="sd-ins-lead">{b.goal}</p>
      {open ? (
        <>
          {w > BRIEF_WORDS ? (
            <p className="sd-notice sd-notice-warn">
              {t("ins.briefLong", { n: w, max: BRIEF_WORDS })}
            </p>
          ) : null}
          <div className="sd-brief-grid">
            {b.actors?.length || b.sources?.length ? (
              <dl className="sd-kvs">
                {b.actors?.length ? (
                  <>
                    <dt>{t("ins.actors")}</dt>
                    <dd className="sd-brief-tags">
                      {b.actors.map((a) => (
                        <span key={a} className="sd-tag">
                          {a}
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
                {b.sources?.length ? (
                  <>
                    <dt>{t("ins.sources")}</dt>
                    <dd>
                      {b.sources.map((x) =>
                        isUrl(x) ? (
                          <button
                            key={x}
                            type="button"
                            className="sd-ev sd-linkbtn"
                            onClick={() => host.openUrl(x, true)}
                          >
                            <ExternalLink className="sd-icon" />
                            {x.replace(/^https?:\/\//, "")}
                          </button>
                        ) : (
                          <code key={x}>{x}</code>
                        ),
                      )}
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {list(t("ins.inScope"), b.in_scope)}
            {list(t("ins.outScope"), b.out_of_scope)}
          </div>
        </>
      ) : null}
    </section>
  );
}

// ── Rail: what blocks, what was decided, the pictures ─────────────────────
const KIND_ICON: Record<string, typeof Lock> = {
  blocker: Lock,
  question: CircleHelp,
  assumption: Info,
  risk: TriangleAlert,
};
export function OiRow({
  o,
  goCheck,
  onOpen,
  focus,
}: {
  o: OpenItem;
  goCheck?: (id: string) => void;
  onOpen?: () => void;
  focus?: boolean;
}) {
  const t = useT();
  const done = o.status === "resolved";
  const [title, rest] = leadLines(o.text);
  const Icon = done ? CircleCheck : (KIND_ICON[o.kind] ?? CircleHelp);
  return (
    <div
      id={`sd-oi-${o.id}`}
      className={done ? "sd-oi is-resolved" : "sd-oi"}
      data-focus={focus || undefined}
    >
      <span
        className={`sd-cs ${done ? "cs-ok" : o.kind === "blocker" ? "cs-blk" : "cs-nv"}`}
      >
        <Icon
          className="sd-icon"
          aria-label={done ? t("ins.resolved") : o.kind}
        />
      </span>
      <div className="sd-oi-text">
        {onOpen ? (
          <button type="button" className="sd-oi-title" onClick={onOpen}>
            {title}
          </button>
        ) : (
          <span>{title}</span>
        )}
        <More text={rest} />
        <div className="sd-oi-meta">
          <span className="sd-id">{o.id}</span>
          <span className="sd-tag">{o.kind}</span>
          {!done && o.blocks?.length ? (
            <>
              <span>{t("ins.blocks").toLowerCase()}</span>
              {o.blocks.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="sd-chk-link"
                  onClick={() => goCheck?.(id)}
                >
                  {id}
                </button>
              ))}
            </>
          ) : null}
        </div>
        {done ? (
          o.resolution ? (
            <span className="sd-oi-res sd-prewrap">
              <ChevronRight className="sd-icon sd-icon-xs" /> {o.resolution}
            </span>
          ) : (
            <span className="sd-tone-bad">{t("ins.noResolution")}</span>
          )
        ) : null}
      </div>
      <span className="sd-owner">{o.owner}</span>
    </div>
  );
}

function RailOpen({
  ins,
  goOpen,
  goCheck,
}: {
  ins: Insight;
  goOpen: (id: string) => void;
  goCheck: (id: string) => void;
}) {
  const t = useT();
  const open = ins.open_items.filter((o) => o.status === "open");
  const done = ins.open_items.length - open.length;
  const shown = [...open]
    .sort((a, b) => Number(b.kind === "blocker") - Number(a.kind === "blocker"))
    .slice(0, 4);
  return (
    <section aria-label={t("ins.tab.open")}>
      <h3 className="sd-h">
        {t("ins.tab.open")}
        <span className="sd-count">
          {t("ins.openCount", { open: open.length, done })}
        </span>
        <span className="sd-spacer" />
        {ins.open_items.length ? (
          <button
            type="button"
            className="sd-linkbtn"
            onClick={() => goOpen("")}
          >
            {t("ins.seeAll")}
          </button>
        ) : null}
      </h3>
      {shown.length ? (
        <div className="sd-card sd-card-flush">
          {shown.map((o) => (
            <OiRow
              key={o.id}
              o={o}
              goCheck={goCheck}
              onOpen={() => goOpen(o.id)}
            />
          ))}
        </div>
      ) : (
        <p className="sd-hint">{t("ins.noOpen")}</p>
      )}
    </section>
  );
}

export function DecRow({
  d,
  next,
  goDecision,
  focus,
}: {
  d: Decision;
  next?: Decision;
  goDecision: (id: string) => void;
  focus?: boolean;
}) {
  const t = useT();
  const host = useHost();
  const [decision, rest] = leadLines(d.decision);
  return (
    <div
      id={`sd-dec-${d.id}`}
      className={next ? "sd-dec is-superseded" : "sd-dec"}
      data-old={next ? true : undefined}
      data-focus={focus || undefined}
    >
      <span className="sd-dec-id">{d.id}</span>
      <div className="sd-dec-main">
        <span>{decision}</span>
        <span className="sd-dec-why sd-prewrap">{d.why}</span>
        <More text={rest} />
        {d.quote ? <blockquote className="sd-quote sd-prewrap">“{d.quote}”</blockquote> : null}
        {d.affects ? <Affects items={d.affects} /> : null}
        <div className="sd-dec-meta">
          <span className="sd-who-line">
            {d.by?.kind === "agent" ? (
              <Bot className="sd-icon sd-icon-xs" />
            ) : (
              <User className="sd-icon sd-icon-xs" />
            )}
            {actorName(d.by)}
          </span>
          <time dateTime={d.at} title={fmtDate(INTL[t.locale], d.at)}>
            {fmtDay(d.at, INTL[t.locale])}
          </time>
          {d.supersedes ? (
            <button
              type="button"
              className="sd-tag sd-tag-link"
              onClick={() => goDecision(d.supersedes as string)}
            >
              <RefreshCw className="sd-icon" />
              {t("ins.replaces")} {d.supersedes}
            </button>
          ) : null}
          {next ? (
            <button
              type="button"
              className="sd-tag sd-tag-link"
              onClick={() => goDecision(next.id)}
            >
              <ChevronRight className="sd-icon" />
              {t("ins.replacedBy")} {next.id}
            </button>
          ) : null}
          {(d.sources ?? []).map((x) =>
            isUrl(x) ? (
              <button
                key={x}
                type="button"
                className="sd-ev sd-linkbtn"
                onClick={() => host.openUrl(x, true)}
              >
                <Link2 className="sd-icon" />
                {t("ins.source")}
              </button>
            ) : (
              <code key={x}>{x}</code>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

function RailDecisions({
  ins,
  goDecision,
}: {
  ins: Insight;
  goDecision: (id: string) => void;
}) {
  const t = useT();
  const by = useMemo(() => supersededBy(ins), [ins]);
  const list = [...ins.decisions]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 3);
  return (
    <section aria-label={t("ins.tab.decisions")}>
      <h3 className="sd-h">
        {t("ins.tab.decisions")}
        <span className="sd-count">{ins.decisions.length}</span>
        <span className="sd-spacer" />
        {ins.decisions.length > list.length ? (
          <button
            type="button"
            className="sd-linkbtn"
            onClick={() => goDecision("")}
          >
            {t("ins.seeAll")}
          </button>
        ) : null}
      </h3>
      {list.length ? (
        <div className="sd-card sd-card-flush">
          {list.map((d) => (
            <DecRow
              key={d.id}
              d={d}
              next={by.get(d.id)}
              goDecision={goDecision}
            />
          ))}
        </div>
      ) : (
        <p className="sd-hint">{t("ins.noDecisions")}</p>
      )}
    </section>
  );
}

function RailMap({
  topic,
  goMap,
}: {
  topic: TopicFile;
  goMap: (f: string) => void;
}) {
  const t = useT();
  if (!topic.diagrams.length) return null;
  return (
    <section aria-label={t("ins.tab.map")}>
      <h3 className="sd-h">
        {t("ins.tab.map")}
        <span className="sd-count">{topic.diagrams.length}</span>
      </h3>
      <div className="sd-card sd-card-flush sd-maplist">
        {topic.diagrams.slice(0, 6).map((f) => (
          <button key={f} type="button" onClick={() => goMap(f)}>
            <Network className="sd-icon sd-muted" />
            <span className="sd-ellipsis">{f.replace(/\.[^.]+$/, "")}</span>
            <span className="sd-muted">{f.match(/\.[^.]+$/)?.[0] ?? ""}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ── Checks ───────────────────────────────────────────────────────────────
function EnvPicker(props: {
  envs: { list: Env[]; pick: string };
  setEnvs: (v: { list: Env[]; pick: string }) => void;
}) {
  const t = useT();
  const [form, setForm] = useState<Env | null>(null);
  const cur = props.envs.list.find((e) => e.name === props.envs.pick);
  return (
    <Popover
      align="end"
      button={({ open, toggle }) => (
        <button
          type="button"
          className={cur ? "sd-chip sd-chip-on" : "sd-chip"}
          aria-expanded={open}
          title={t("ins.envHint")}
          onClick={toggle}
        >
          <Server className="sd-icon" />
          <span className="sd-chip-text">{cur ? cur.name : t("ins.env")}</span>
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuTitle>{t("ins.envTitle")}</MenuTitle>
          <MenuItem
            checked={!cur}
            onClick={() => (
              props.setEnvs({ ...props.envs, pick: "" }),
              close()
            )}
          >
            {t("ins.envNone")}
          </MenuItem>
          {props.envs.list.map((e) => (
            <MenuItem
              key={e.name}
              checked={cur?.name === e.name}
              hint={e.url}
              onClick={() => (
                props.setEnvs({ ...props.envs, pick: e.name }),
                close()
              )}
            >
              {e.name}
            </MenuItem>
          ))}
          {form ? (
            <form
              className="sd-ins-envform"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (!form.name.trim()) return;
                const e = {
                  name: form.name.trim(),
                  url: form.url?.trim(),
                  account: form.account?.trim(),
                };
                props.setEnvs({
                  list: [
                    ...props.envs.list.filter((x) => x.name !== e.name),
                    e,
                  ],
                  pick: e.name,
                });
                setForm(null);
                close();
              }}
            >
              <input
                className="sd-input"
                required
                autoFocus
                placeholder={t("ins.envName")}
                aria-label={t("ins.envName")}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
              <input
                className="sd-input sd-mono"
                placeholder="https://"
                aria-label={t("ins.envUrl")}
                value={form.url ?? ""}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
              <input
                className="sd-input"
                placeholder={t("ins.envAccount")}
                aria-label={t("ins.envAccount")}
                value={form.account ?? ""}
                onChange={(e) => setForm({ ...form, account: e.target.value })}
              />
              <p className="sd-muted">{t("ins.envNote")}</p>
              <div className="sd-row-end">
                <button
                  type="button"
                  className="sd-btn"
                  onClick={() => setForm(null)}
                >
                  {t("common.cancel")}
                </button>
                <button type="submit" className="sd-btn sd-btn-primary">
                  {t("common.save")}
                </button>
              </div>
            </form>
          ) : (
            <div className="sd-menu-foot">
              <button
                type="button"
                className="sd-pop-item"
                onClick={() => setForm({ name: "", url: "", account: "" })}
              >
                <span className="sd-nav-text">{t("ins.envAdd")}</span>
              </button>
              {cur ? (
                <button
                  type="button"
                  className="sd-pop-item"
                  onClick={() => (
                    props.setEnvs({
                      list: props.envs.list.filter((x) => x.name !== cur.name),
                      pick: "",
                    }),
                    close()
                  )}
                >
                  <span className="sd-nav-text">
                    {t("ins.envRemove", { name: cur.name })}
                  </span>
                </button>
              ) : null}
            </div>
          )}
        </>
      )}
    </Popover>
  );
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function MoreMenu({
  items,
}: {
  items: Array<{ icon: ReactNode; label: string; run: () => void } | false>;
}) {
  const t = useT();
  return (
    <Popover
      align="end"
      button={({ open, toggle }) => (
        <button
          type="button"
          className="sd-btn sd-btn-icon"
          aria-expanded={open}
          aria-label={t("ins.more")}
          title={t("ins.more")}
          onClick={toggle}
        >
          <MoreHorizontal className="sd-icon" />
        </button>
      )}
    >
      {(close) =>
        items.filter(Boolean).map((it) =>
          it ? (
            <MenuItem
              key={it.label}
              icon={it.icon}
              onClick={() => (close(), it.run())}
            >
              {it.label}
            </MenuItem>
          ) : null,
        )
      }
    </Popover>
  );
}

function ChecksTab(props: {
  ins: Insight;
  proof?: Record<string, Proof>;
  checks: Check[];
  staleIds: Map<
    string,
    { stale: boolean | null; reason: string; changed: string[] }
  >;
  head: string | null;
  project: string;
  env: Env | null;
  envs: { list: Env[]; pick: string };
  setEnvs: (v: { list: Env[]; pick: string }) => void;
  focus: string | null;
  params: URLSearchParams;
  setParams: (p: Record<string, string | null>, replace?: boolean) => void;
  goOpen: (id: string) => void;
}) {
  const t = useT();
  const notify = useNotify();
  const ask = useAsk();
  const { ins, checks, params, setParams } = props;
  const q = (params.get("q") ?? "").trim().toLowerCase();
  const list = (k: string) => params.get(k)?.split(",").filter(Boolean) ?? [];
  const st = list("st");
  const layer = list("layer");
  const flag = params.get("flag");
  const blocked = useMemo(() => blockers(ins), [ins]);
  const isStale = (c: Check) => props.staleIds.get(c.id)?.stale === true;
  const nStale = checks.filter(isStale).length;
  const nMissing = checks.filter(missingEvidence).length;
  const nBlocked = checks.filter((c) => blocked.has(c.id)).length;
  const rows = checks.filter(
    (c) =>
      (!st.length || st.includes(shown(c))) &&
      (!layer.length || layer.includes(c.layer)) &&
      (flag !== "stale" || isStale(c)) &&
      (flag !== "missing" || missingEvidence(c)) &&
      (flag !== "blocked" || blocked.has(c.id)) &&
      (flag !== "attn" ||
        shown(c) === "fail" ||
        isStale(c) ||
        blocked.has(c.id)) &&
      has(q, c.id, c.text, c.how, c.automated),
  );
  // Worst first, as in the wireframes: what failed, what is blocked, what is older than the code.
  const rank = (c: Check) =>
    shown(c) === "fail"
      ? 0
      : blocked.has(c.id)
        ? 1
        : isStale(c)
          ? 2
          : shown(c) === "not_verified"
            ? 3
            : 4;
  const sorted = [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) || LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer),
  );
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(props.focus ? [props.focus] : []),
  );
  useEffect(() => {
    if (props.focus) {
      setOpen((s) => new Set(s).add(props.focus as string));
      setTimeout(
        () =>
          document
            .getElementById(`sd-chk-${props.focus}`)
            ?.scrollIntoView({ block: "center" }),
        0,
      );
    }
  }, [props.focus]);
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const opts = (vals: string[], label: (v: string) => string) =>
    [...new Set(vals)].map((v) => ({
      value: v,
      label: label(v),
      count: vals.filter((x) => x === v).length,
    }));
  const setList = (k: string) => (v: string[]) =>
    setParams({ [k]: v.length ? v.join(",") : null }, true);
  const flagChip = (k: string, n: number, icon: ReactNode, label: string) =>
    n > 0 || flag === k ? (
      <button
        type="button"
        className={flag === k ? "sd-chip sd-chip-on" : "sd-chip"}
        aria-pressed={flag === k}
        onClick={() => setParams({ flag: flag === k ? null : k }, true)}
      >
        {icon}
        <span className="sd-chip-text">{label}</span>
        <span className="sd-seg-count">{n}</span>
      </button>
    ) : null;
  const toVerify = rows.filter((c) => shown(c) !== "pass" || isStale(c));
  const copy = (text: string) =>
    copyThen(
      text,
      () => notify(t("drawer.copied")),
      (message) => notify(t("drawer.failed", { message }), "error"),
    );

  if (!checks.length)
    return (
      <div className="sd-ins-pane">
        <p className="sd-muted">{t("ins.noChecks")}</p>
        <button
          type="button"
          className="sd-btn"
          onClick={() => void ask(props.project, { topic: ins.topic, ask: "write_checks" })}
        >
          <MessageSquarePlus className="sd-icon" />
          {t("ins.askWrite")}
        </button>
      </div>
    );

  return (
    <div className="sd-ins-pane">
      <div className="sd-checkhead">
        <h3 className="sd-h">
          {t("ins.tab.checks")}
          <span className="sd-count">
            {t("filter.nOfM", { n: rows.length, m: checks.length })}
          </span>
        </h3>
        <span className="sd-ins-right">
          <EnvPicker envs={props.envs} setEnvs={props.setEnvs} />
          {toVerify.length ? (
            <button
              type="button"
              className={ins.delivery ? "sd-btn" : "sd-btn sd-btn-primary"}
              title={t("ins.handHint")}
              onClick={() => void ask(props.project, { topic: ins.topic, ask: "verify", ids: toVerify.map((c) => c.id), env: props.env })}
            >
              <MessageSquarePlus className="sd-icon" />
              {t("ins.askVerify", { n: toVerify.length })}
            </button>
          ) : null}
          <MoreMenu
            items={[
              {
                icon: <ListChecks className="sd-icon" />,
                label: t("ins.copyChecklist", { n: rows.length }),
                run: () => void copy(checklist(ins.topic, rows, undefined, t)),
              },
              {
                icon: <FileText className="sd-icon" />,
                label: t("ins.copyReport", { n: rows.length }),
                run: () =>
                  void copy(
                    reportMarkdown(ins.topic, rows, {
                      commit: props.head,
                      env: props.env?.name,
                      t,
                    }),
                  ),
              },
              {
                icon: <Download className="sd-icon" />,
                label: t("ins.downloadCsv"),
                run: () =>
                  download(
                    `${ins.topic}-checks.csv`,
                    reportCsv(rows, t),
                    "text/csv;charset=utf-8",
                  ),
              },
              {
                icon: <MessageSquarePlus className="sd-icon" />,
                label: t("ins.askWrite"),
                run: () => void ask(props.project, { topic: ins.topic, ask: "write_checks" }),
              },
            ]}
          />
        </span>
      </div>
      <div className="sd-ins-filters">
        <label className="sd-search">
          <Search className="sd-icon" />
          <input
            type="search"
            value={params.get("q") ?? ""}
            placeholder={t("ins.searchChecks")}
            aria-label={t("ins.searchChecks")}
            onChange={(e) => setParams({ q: e.target.value || null }, true)}
          />
        </label>
        <FilterMenu
          icon={<CircleDashed className="sd-icon" />}
          label={t("ins.status")}
          options={opts(checks.map(shown), (v) => t(`ins.st.${v as Shown}`))}
          selected={st}
          onChange={setList("st")}
          findPlaceholder={t("filter.find")}
          emptyText={t("filter.none")}
          clearLabel={t("filter.clearOne")}
        />
        <FilterMenu
          icon={<Layers3 className="sd-icon" />}
          label={t("ins.layer")}
          options={opts(
            checks.map((c) => c.layer),
            (v) => v.toUpperCase(),
          )}
          selected={layer}
          onChange={setList("layer")}
          findPlaceholder={t("filter.find")}
          emptyText={t("filter.none")}
          clearLabel={t("filter.clearOne")}
        />
        {flagChip(
          "stale",
          nStale,
          <GitCommitHorizontal className="sd-icon" />,
          t("ins.flag.stale"),
        )}
        {flagChip(
          "missing",
          nMissing,
          <TriangleAlert className="sd-icon" />,
          t("ins.flag.missing"),
        )}
        {flagChip(
          "blocked",
          nBlocked,
          <CircleAlert className="sd-icon" />,
          t("ins.flag.blocked"),
        )}
        {flag === "attn"
          ? flagChip(
              "attn",
              rows.length,
              <TriangleAlert className="sd-icon" />,
              t("ins.flag.attn"),
            )
          : null}
      </div>
      {rows.length ? (
        <div
          className="sd-ct sd-ct-noqc"
          role="table"
          aria-label={t("ins.tab.checks")}
        >
          <div className="sd-cr sd-ch" role="row">
            <span
              className="sd-c-glyph"
              role="columnheader"
              aria-label={t("ins.status")}
            />
            <span className="sd-c-id" role="columnheader">
              ID
            </span>
            <span role="columnheader">{t("ins.col.check")}</span>
            <span className="sd-c-layer" role="columnheader">
              {t("ins.layer")}
            </span>
            <span className="sd-c-how" role="columnheader">
              {t("ins.col.how")}
            </span>
            <span className="sd-c-dev" role="columnheader">
              {t("ins.col.by")}
            </span>
            <span className="sd-c-ev" role="columnheader">
              {t("ins.evidence")}
            </span>
          </div>
          {sorted.map((c) => (
            <CheckRow
              key={c.id}
              c={c}
              proof={props.proof?.[c.id]}
              q={q}
              open={open.has(c.id)}
              focus={props.focus === c.id}
              onToggle={() => toggle(c.id)}
              stale={props.staleIds.get(c.id)}
              blockers={blocked.get(c.id) ?? []}
              goOpen={props.goOpen}
            />
          ))}
        </div>
      ) : null}
      {!rows.length ? (
        <p className="sd-muted sd-ins-none">{t("filter.emptyHint")}</p>
      ) : null}
    </div>
  );
}

function Mark({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts = text.split(
    new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"),
  );
  return (
    <>{parts.map((p, i) => (i % 2 ? <mark key={`${i}${p}`}>{p}</mark> : p))}</>
  );
}

const PROOF_ICON = { ci: ShieldCheck, run: Terminal, claimed: Bot, contradicted: TriangleAlert };

export function CheckRow(props: {
  c: Check;
  q?: string;
  open: boolean;
  focus?: boolean;
  onToggle: () => void;
  stale?: { stale: boolean | null; reason: string; changed: string[] };
  staleLabel?: string;
  proof?: Proof;
  blockers?: OpenItem[];
  goOpen?: (id: string) => void;
}) {
  const t = useT();
  const host = useHost();
  const { c } = props;
  const s = shown(c);
  const isStale = props.stale?.stale === true;
  const agent = c.by?.kind === "agent";
  // A receipt only ever qualifies a pass; a person's pass keeps its own wording.
  const proof = s === "pass" && props.proof !== "person" ? props.proof : undefined;
  const verdict =
    s === "not_verified" ? null : proof ? t(`ins.proof.${proof}`) : t(`ins.by.${agent ? "agent" : "dev"}.${s}`);
  const Who = proof ? PROOF_ICON[proof] : agent ? Bot : User;
  const who = [proof ? t(`ins.proof.hint.${proof}`) : "", c.by ? actorName(c.by) : ""].filter(Boolean).join(" · ");
  const toggleKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      props.onToggle();
    }
  };
  return (
    <>
      <div
        id={`sd-chk-${c.id}`}
        className="sd-cr"
        role="row"
        tabIndex={0}
        aria-expanded={props.open}
        aria-label={`${c.id} ${c.text}`}
        aria-current={props.focus || undefined}
        data-open={props.open || undefined}
        onClick={props.onToggle}
        onKeyDown={toggleKey}
      >
        <span className="sd-c-glyph" role="cell">
          <CheckGlyph s={s} label={t(`ins.st.${s}`)} />
        </span>
        <span className="sd-c-id sd-id" role="cell">
          {c.id}
        </span>
        <div className="sd-cr-text" role="cell">
          <span>
            <Mark text={c.text} q={props.q ?? ""} />
          </span>
          <span className="sd-cr-sub">
            <span className="sd-id sd-only-narrow">{c.id}</span>
            {props.blockers?.length ? (
              <span className="sd-tag sd-tag-warn">
                <Lock className="sd-icon" />
                {t("ins.blockedBy", { id: props.blockers[0]?.id ?? "" })}
              </span>
            ) : null}
            {c.automated ? (
              <span className="sd-tag" title={c.automated}>
                <Play className="sd-icon" />
                {c.automated.split("/").pop()}
              </span>
            ) : null}
            {c.covers?.length ? (
              <span className="sd-tag sd-tag-dash" title={c.covers.join(", ")}>
                <Files className="sd-icon" />
                {t("ins.coversShort", { glob: c.covers[0] ?? "" })}
                {c.covers.length > 1 ? ` +${c.covers.length - 1}` : ""}
              </span>
            ) : null}
          </span>
        </div>
        <span className="sd-c-layer" role="cell">
          <span className="sd-tag">{c.layer}</span>
        </span>
        <span className="sd-c-how sd-muted" role="cell" title={c.how}>
          {c.how}
        </span>
        <div className="sd-vd sd-c-dev" role="cell">
          {verdict ? (
            <span
              className={proof === "contradicted" ? "sd-vd-top sd-tone-warn" : "sd-vd-top"}
              title={who || undefined}
            >
              <Who className="sd-icon sd-icon-xs sd-who" />
              {verdict}
            </span>
          ) : (
            <span className="sd-vd-top sd-vd-none">
              {t("ins.st.not_verified")}
            </span>
          )}
          {c.commit || c.checked_at ? (
            <span className="sd-vd-sub">
              {[
                c.commit ? shortSha(c.commit) : "",
                c.checked_at ? ago(c.checked_at, Date.now(), INTL[t.locale]) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
          {isStale ? (
            <span className="sd-stale" title={props.stale?.reason}>
              <RefreshCw className="sd-icon" />
              {props.staleLabel ?? t("ins.recheck")}
            </span>
          ) : null}
        </div>
        <span className="sd-c-ev" role="cell">
          {c.evidence.length ? (
            <span className="sd-ev">
              <Link2 className="sd-icon" />
              {c.evidence.length}
            </span>
          ) : missingEvidence(c) ? (
            <span className="sd-tag sd-tag-warn">{t("ins.noEvidence")}</span>
          ) : (
            <span className="sd-vd-none">—</span>
          )}
        </span>
      </div>
      {props.open ? (
        <div className="sd-cr-body" role="row">
          <dl className="sd-ins-dl">
            <dt>{t("ins.status")}</dt>
            <dd>
              {t(`ins.st.${s}`)}
              {missingEvidence(c) ? (
                <span className="sd-tone-warn"> · {t("ins.missingWhy")}</span>
              ) : null}
            </dd>
            {c.how ? (
              <>
                <dt>{t("ins.col.how")}</dt>
                <dd className="sd-prewrap">{c.how}</dd>
              </>
            ) : null}
            {c.checked_at ? (
              <>
                <dt>{t("ins.checkedAt")}</dt>
                <dd>
                  {fmtDate(INTL[t.locale], c.checked_at)}
                  {c.by
                    ? ` · ${actorName(c.by)}${c.by.kind === "agent" ? ` (${t("ins.agent")})` : ""}`
                    : ""}
                </dd>
              </>
            ) : null}
            {c.commit ? (
              <>
                <dt>{t("ins.commit")}</dt>
                <dd>
                  <code>{shortSha(c.commit)}</code>
                  {props.stale?.reason ? (
                    <span className={isStale ? "sd-tone-warn" : "sd-muted"}>
                      {" "}
                      · {props.stale.reason}
                    </span>
                  ) : null}
                </dd>
              </>
            ) : null}
            {c.covers?.length ? (
              <>
                <dt>{t("ins.covers")}</dt>
                <dd className="sd-mono">{c.covers.join(", ")}</dd>
              </>
            ) : null}
            {c.automated ? (
              <>
                <dt>{t("ins.automated")}</dt>
                <dd>
                  <code>{c.automated}</code>
                </dd>
              </>
            ) : null}
            {c.evidence.length ? (
              <>
                <dt>{t("ins.evidence")}</dt>
                <dd className="sd-ins-evidence">
                  {c.evidence.map((e) =>
                    isUrl(e) ? (
                      <button
                        key={e}
                        type="button"
                        className="sd-linkbtn"
                        onClick={() => host.openUrl(e, true)}
                      >
                        {e}
                      </button>
                    ) : host.openWorkspaceFile && host.project() && /^[\w./-]+\.[a-z0-9]+(?::\d+)?$/i.test(e.trim()) ? (
                      <button
                        key={e}
                        type="button"
                        className="sd-linkbtn"
                        onClick={() => {
                          const clean = e.trim().replace(/:\d+$/, "");
                          const root = host.project()!;
                          const abs = clean.startsWith("/") ? clean : `${root.replace(/\/$/, "")}/${clean}`;
                          void host.openWorkspaceFile?.(abs);
                        }}
                      >
                        <code>{e}</code>
                      </button>
                    ) : (
                      <code key={e}>{e}</code>
                    ),
                  )}
                </dd>
              </>
            ) : null}
          </dl>
          {isStale && props.stale?.changed.length ? (
            <p className="sd-muted">
              {t("ins.changedFiles")}:{" "}
              {props.stale.changed.slice(0, 8).join(", ")}
            </p>
          ) : null}
          {props.blockers?.length ? (
            <div className="sd-card sd-card-flush">
              {props.blockers.map((o) => (
                <OiRow key={o.id} o={o} onOpen={() => props.goOpen?.(o.id)} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

// ── Open items ───────────────────────────────────────────────────────────
function OpenTab({
  ins,
  project,
  focus,
  goCheck,
}: {
  ins: Insight;
  project: string;
  focus: string | null;
  goCheck: (id: string) => void;
}) {
  const t = useT();
  const ask = useAsk();
  const [status, setStatus] = useState<"open" | "resolved" | "all">("open");
  const [kind, setKind] = useState<string[]>([]);
  const [owner, setOwner] = useState<string[]>([]);
  useEffect(() => {
    if (focus) {
      setStatus("all");
      setTimeout(
        () =>
          document
            .getElementById(`sd-oi-${focus}`)
            ?.scrollIntoView({ block: "center" }),
        0,
      );
    }
  }, [focus]);
  const items = ins.open_items.filter(
    (o) =>
      (status === "all" || o.status === status) &&
      (!kind.length || kind.includes(o.kind)) &&
      (!owner.length || owner.includes(o.owner)),
  );
  const opts = (vals: string[]) =>
    [...new Set(vals)].map((v) => ({
      value: v,
      label: v,
      count: vals.filter((x) => x === v).length,
    }));
  const nOpen = ins.open_items.filter((o) => o.status === "open").length;
  const openNow = items.filter((o) => o.status === "open");
  if (!ins.open_items.length)
    return <p className="sd-ins-pane sd-muted">{t("ins.noOpen")}</p>;
  return (
    <div className="sd-ins-pane">
      <div className="sd-ins-filters">
        <Tabs
          label={t("filter.state")}
          value={status}
          onChange={setStatus}
          options={[
            { value: "open", label: t("filter.open"), count: nOpen },
            {
              value: "resolved",
              label: t("ins.resolved"),
              count: ins.open_items.length - nOpen,
            },
            {
              value: "all",
              label: t("filter.all"),
              count: ins.open_items.length,
            },
          ]}
        />
        <FilterMenu
          icon={<CircleAlert className="sd-icon" />}
          label={t("ins.kind")}
          options={opts(ins.open_items.map((o) => o.kind))}
          selected={kind}
          onChange={setKind}
          findPlaceholder={t("filter.find")}
          emptyText={t("filter.none")}
          clearLabel={t("filter.clearOne")}
        />
        <FilterMenu
          icon={<Scale className="sd-icon" />}
          label={t("ins.owner")}
          options={opts(ins.open_items.map((o) => o.owner))}
          selected={owner}
          onChange={setOwner}
          findPlaceholder={t("filter.find")}
          emptyText={t("filter.none")}
          clearLabel={t("filter.clearOne")}
        />
        <span className="sd-toolbar-gap" />
        {openNow.length ? (
          <button
            type="button"
            className="sd-btn"
            title={t("ins.handHint")}
            onClick={() =>
              void ask(project, { topic: ins.topic, ask: "open_items", ids: openNow.map((x) => x.id) })
            }
          >
            <MessageSquarePlus className="sd-icon" />
            {t("ins.askOpen", { n: openNow.length })}
          </button>
        ) : null}
      </div>
      {items.length ? (
        <div className="sd-card sd-card-flush">
          {items.map((o) => (
            <OiRow key={o.id} o={o} goCheck={goCheck} focus={focus === o.id} />
          ))}
        </div>
      ) : null}
      {!items.length ? (
        <p className="sd-muted sd-ins-none">{t("filter.emptyHint")}</p>
      ) : null}
    </div>
  );
}

// ── Decisions ────────────────────────────────────────────────────────────
function DecisionsTab({
  ins,
  focus,
  goDecision,
}: {
  ins: Insight;
  focus: string | null;
  goDecision: (id: string) => void;
}) {
  const t = useT();
  const by = useMemo(() => supersededBy(ins), [ins]);
  const list = [...ins.decisions].sort((a, b) => b.at.localeCompare(a.at));
  useEffect(() => {
    if (focus)
      document
        .getElementById(`sd-dec-${focus}`)
        ?.scrollIntoView({ block: "center" });
  }, [focus]);
  if (!list.length)
    return <p className="sd-ins-pane sd-muted">{t("ins.noDecisions")}</p>;
  return (
    <div className="sd-ins-pane">
      <div className="sd-card sd-card-flush">
        {list.map((d) => (
          <DecRow
            key={d.id}
            d={d}
            next={by.get(d.id)}
            goDecision={goDecision}
            focus={focus === d.id}
          />
        ))}
      </div>
    </div>
  );
}

// ── Map ──────────────────────────────────────────────────────────────────
function MapTab({
  api,
  topic,
  stamp,
  focus,
}: {
  api: ReturnType<typeof insightApi>;
  topic: TopicFile;
  stamp: string;
  focus: string | null;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(focus ? [focus] : topic.diagrams.slice(0, 1)),
  );
  const needle = q.trim().toLowerCase();
  const shown = topic.diagrams.filter((f) => has(needle, f));
  const allOpen = shown.length > 0 && shown.every((f) => open.has(f));
  if (!topic.diagrams.length)
    return (
      <div className="sd-ins-pane">
        <p className="sd-muted">
          <Network className="sd-icon" />{" "}
          {t("ins.noDiagrams", { dir: `${topic.dir}/diagrams/` })}
        </p>
      </div>
    );
  return (
    <div className="sd-ins-pane">
      <div className="sd-ins-filters">
        {topic.diagrams.length > 1 ? (
          <label className="sd-search">
            <Search className="sd-icon" />
            <input
              type="search"
              value={q}
              placeholder={t("ins.searchDiagrams", {
                n: topic.diagrams.length,
              })}
              aria-label={t("ins.searchDiagrams", { n: topic.diagrams.length })}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        ) : null}
        <span className="sd-toolbar-gap" />
        <button
          type="button"
          className="sd-btn"
          onClick={() => setOpen(allOpen ? new Set() : new Set(shown))}
        >
          {allOpen ? t("ins.collapseAll") : t("ins.expandAll")}
        </button>
      </div>
      {topic.diagramsOmitted ? (
        <p className="sd-notice sd-notice-warn">
          {t("ins.diagramsOmitted", { n: topic.diagramsOmitted })}
        </p>
      ) : null}
      {shown.map((f) => (
        <DiagramCard
          key={f}
          api={api}
          path={`${topic.dir}/diagrams/${f}`}
          stamp={stamp}
          open={open.has(f)}
          onToggle={() =>
            setOpen((s) => {
              const n = new Set(s);
              n.has(f) ? n.delete(f) : n.add(f);
              return n;
            })
          }
        />
      ))}
      {!shown.length ? (
        <p className="sd-muted sd-ins-none">{t("filter.emptyHint")}</p>
      ) : null}
    </div>
  );
}

// ── Charts ─────────────────────────────────────────────────────────────────
function ChartsTab({
  api,
  topic,
  stamp,
  focus,
}: {
  api: ReturnType<typeof insightApi>;
  topic: TopicFile;
  stamp: string;
  focus: string | null;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(focus ? [focus] : topic.charts.slice(0, 1)),
  );
  const needle = q.trim().toLowerCase();
  const shown = topic.charts.filter((f) => has(needle, f));
  const allOpen = shown.length > 0 && shown.every((f) => open.has(f));
  if (!topic.charts.length)
    return (
      <div className="sd-ins-pane">
        <p className="sd-muted">
          <BarChart3 className="sd-icon" />{" "}
          {t("ins.noCharts", { dir: `${topic.dir}/charts/` })}
        </p>
      </div>
    );
  return (
    <div className="sd-ins-pane">
      <div className="sd-ins-filters">
        {topic.charts.length > 1 ? (
          <label className="sd-search">
            <Search className="sd-icon" />
            <input
              type="search"
              value={q}
              placeholder={t("ins.searchCharts", { n: topic.charts.length })}
              aria-label={t("ins.searchCharts", { n: topic.charts.length })}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        ) : null}
        <span className="sd-toolbar-gap" />
        <button
          type="button"
          className="sd-btn"
          onClick={() => setOpen(allOpen ? new Set() : new Set(shown))}
        >
          {allOpen ? t("ins.collapseAll") : t("ins.expandAll")}
        </button>
      </div>
      {topic.chartsOmitted ? (
        <p className="sd-notice sd-notice-warn">
          {t("ins.chartsOmitted", { n: topic.chartsOmitted })}
        </p>
      ) : null}
      {shown.map((f) => (
        <DiagramCard
          key={f}
          api={api}
          path={`${topic.dir}/charts/${f}`}
          stamp={stamp}
          open={open.has(f)}
          onToggle={() =>
            setOpen((s) => {
              const n = new Set(s);
              n.has(f) ? n.delete(f) : n.add(f);
              return n;
            })
          }
        />
      ))}
      {!shown.length ? (
        <p className="sd-muted sd-ins-none">{t("filter.emptyHint")}</p>
      ) : null}
    </div>
  );
}
