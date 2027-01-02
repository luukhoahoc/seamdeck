import { FolderOpen } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type FoundProject, coreApi } from "../core/api";
import { useHost } from "../host/context";
import { useT } from "../i18n";

/** Which repositories the pages read: the host's open project first, then the ones picked here. */
const PROJECT_KEY = "seamdeck.insight.pinned";
const projectListeners = new Set<() => void>();
const subscribeProjects = (cb: () => void) => {
  projectListeners.add(cb);
  return () => { projectListeners.delete(cb); };
};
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

/** Whether the user dismissed the startup prompt to pick a project. */
export function useProjectPromptDismissed(): [boolean, () => void] {
  const dismissed = useSyncExternalStore(subscribePrompt, readPromptDismissed);
  return [dismissed, dismissProjectPrompt];
}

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

/** Rows shown before "show more": the path box below stays on screen. */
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

/** The folder picker on its own, `onDone` gets the folder, or null on cancel. */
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
