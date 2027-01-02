import { ArrowRight, BookOpen, GitBranch, Layers3, Network, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { coreApi } from "../core/api";
import { copyThen } from "../host/clipboard";
import { useHost } from "../host/context";
import { useProject } from "../core/project";
import "./compound.css";

const VIEWS = [
  { id: "timeline", label: "Timeline", Icon: BookOpen },
  { id: "arch", label: "Architecture", Icon: Layers3 },
  { id: "graph", label: "Graph", Icon: Network },
  { id: "path", label: "Path", Icon: GitBranch },
  { id: "refresh", label: "Needs refresh", Icon: RefreshCw },
] as const;
type View = (typeof VIEWS)[number]["id"];
const STATUS = {
  verified: "Verified", candidate: "Candidate", suspect: "Needs recheck", broken: "Missing anchor",
  superseded: "Superseded", conflict: "Conflicting records",
} as const;
type Status = keyof typeof STATUS;
interface Entry {
  record: {
    id: string;
    at: string;
    observed_commit: string | null;
    draft: {
      kind: "decision" | "lesson";
      title: string;
      why: string;
      applies: string;
      not_applies: string;
      evidence: string;
      reference: string;
      anchors: { path: string }[];
    };
  };
  status: Status;
  reason: string | null;
}
interface Reading {
  entries: Entry[];
  legacy_found: boolean;
}
interface Link { from: string; to: string; reason: string }
interface Answer { text: string; seeds: string[]; links: Link[] }
interface Module {
  path: string;
  files: string[];
  fan_in: number;
  fan_out: number;
  layers: string[][];
  communities?: string[][];
  hubs: [string, number][];
  rules: [string, string][];
}
interface Architecture { modules: Module[]; cycles: string[][]; text: string; skipped_files: number }
interface Props {
  params: URLSearchParams;
  setParams: (patch: Record<string, string | null>, replace?: boolean) => void;
  lead: ReactNode;
  canWrite: boolean;
}

type Loading<T> = { value: T | null; error: string; waiting: boolean };
const initial = { value: null, error: "", waiting: true };
const basename = (path: string) => path.split("/").at(-1) || path;
const retryMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const shellArg = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

function State({ title, children, retry }: { title: string; children?: ReactNode; retry?: () => void }) {
  return <div className="sd-compound-state" role={retry ? "alert" : "status"}>
    <h2>{title}</h2>{children}
    {retry && <button className="sd-btn" type="button" onClick={retry}>Try again</button>}
  </div>;
}

function StatusLabel({ status }: { status: Status }) {
  return <span className="sd-compound-status" data-status={status}>{STATUS[status]}</span>;
}

function Details({ entry, onFile, copy, canWrite }: {
  entry: Entry; onFile: (path: string) => void; copy: (value: string) => void; canWrite: boolean;
}) {
  const { record, status, reason } = entry;
  const { draft } = record;
  return <aside className="sd-compound-detail">
    <div className="sd-compound-meta"><code>{record.id}</code><StatusLabel status={status}/></div>
    <h2>{draft.title}</h2>
    <p>{draft.why}</p>
    {reason && <p className="sd-compound-notice">{reason}</p>}
    <dl>
      <dt>Applies</dt><dd>{draft.applies}</dd>
      <dt>Does not apply</dt><dd>{draft.not_applies}</dd>
      <dt>Evidence</dt><dd>{draft.evidence}</dd>
      <dt>Issue or reference</dt><dd>{draft.reference}</dd>
      {record.observed_commit && <><dt>Observed at</dt><dd><code>{record.observed_commit}</code></dd></>}
    </dl>
    <h3>Anchors</h3>
    <ul className="sd-compound-nodes">{draft.anchors.map((anchor, i) => <li key={`${anchor.path}:${i}`}>
      <button className="sd-btn" type="button" onClick={() => onFile(anchor.path)}><code>{anchor.path}</code></button>
    </li>)}</ul>
    <div className="sd-compound-actions">
      <button className="sd-btn" type="button" onClick={() => copy(record.id)}>Copy ID</button>
      {canWrite && <button className="sd-btn" type="button" onClick={() => copy(
        `Inspect ${record.id} with seamdeck show. Recheck the anchors and evidence at the current checkout. Record a scoped revision only if warranted. Do not change any other record.`,
      )}>Copy refresh prompt</button>}
    </div>
  </aside>;
}

function LinkMap({ links, seeds, ordered, paused, active }: { links: Link[]; seeds: string[]; ordered: boolean; paused: boolean; active: number | null }) {
  const files = [...new Set([...seeds, ...links.flatMap(({ from, to }) => [from, to])])];
  const height = 280;
  const positions = new Map(files.map((file, index) => {
    if (ordered) return [file, { x: 36 + ((files.length - 1 - index) * 528) / Math.max(1, files.length - 1), y: index % 2 === 0 ? 98 : 180 }];
    if (index === 0) return [file, { x: 300, y: 140 }];
    const angle = ((index - 1) * Math.PI * 2) / Math.max(1, files.length - 1) - Math.PI / 2;
    return [file, { x: 300 + 225 * Math.cos(angle), y: 140 + 101 * Math.sin(angle) }];
  }));
  if (ordered) {
    const orderedFiles = [seeds[0], ...links.map(({ to }) => to)];
    orderedFiles.forEach((file, index) => {
      if (file) positions.set(file, { x: 36 + index * 528 / Math.max(1, orderedFiles.length - 1), y: index % 2 ? 172 : 105 });
    });
  }
  const edges = links.map(({ from, to, reason }, index) => {
    const start = positions.get(from)!;
    const end = positions.get(to)!;
    const middle = (start.x + end.x) / 2;
    const path = `M ${start.x} ${start.y} C ${middle} ${start.y}, ${middle} ${end.y}, ${end.x} ${end.y}`;
    const kind = reason.startsWith("changed together") || reason.startsWith("same folder") ? "hint" : "witness";
    return <path key={`${from}:${to}:${index}`} d={path} data-type={kind} data-active={active === index} pathLength="1"/>;
  });
  return <svg className="sd-compound-linkmap" viewBox={`0 0 600 ${height}`} aria-hidden="true" data-paused={paused} data-ordered={ordered}>
    {edges}
    {files.map((file, index) => {
      const at = positions.get(file)!;
      return <g key={file} className="sd-compound-graph-node" transform={`translate(${at.x},${at.y})`}>
        <circle r={index === 0 ? 9 : 6} data-root={index === 0}/>
        <text y={at.y > 220 ? -12 : 20} textAnchor={at.x < 90 ? "start" : at.x > 510 ? "end" : "middle"}>{basename(file).slice(0,24)}</text>
      </g>;
    })}
  </svg>;
}

function usePathPlayback(size: number) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const active = Math.min(step, Math.max(0, size - 1));
  useEffect(() => {
    if (!playing || size === 0) return;
    if (active === size - 1) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setStep((n) => n + 1), 600);
    return () => window.clearTimeout(timer);
  }, [active, playing, size]);
  const move = (direction: number) => {
    setPlaying(false);
    setStep((n) => Math.min(Math.max(n + direction, 0), size - 1));
  };
  const toggle = () => {
    if (playing) { setPlaying(false); return; }
    if (active === size - 1) setStep(0);
    setPlaying(true);
  };
  return { active, playing, move, toggle };
}

function ReadingRoute({ answer, ordered, onNode }: {
  answer: Answer; ordered: boolean; onNode: (file: string) => void;
}) {
  const Tag = ordered ? "ol" : "ul";
  const [still, setStill] = useState(false);
  const playback = usePathPlayback(ordered ? answer.links.length : 0);
  return <>
    {answer.seeds[0] && <div className="sd-compound-origin"><Network size={16} aria-hidden="true"/><code>{answer.seeds[0]}</code></div>}
    {answer.links.length > 0 && <>
      {ordered ? <div className="sd-compound-actions sd-compound-motion" aria-label="Route playback">
        <button className="sd-btn" type="button" disabled={playback.active === 0} onClick={() => playback.move(-1)}>Previous step</button>
        <button className="sd-btn sd-compound-run" type="button" disabled={answer.links.length < 2} onClick={playback.toggle}>{playback.playing ? "Pause route" : "Play route"}</button>
        <button className="sd-btn" type="button" disabled={playback.active === answer.links.length - 1} onClick={() => playback.move(1)}>Next step</button>
        <span role="status">Step {playback.active + 1} of {answer.links.length}</span>
      </div> : <div className="sd-compound-actions sd-compound-motion sd-compound-graph-motion">
        <button className="sd-btn" type="button" onClick={() => setStill(!still)}>{still ? "Resume motion" : "Pause motion"}</button>
      </div>}
      <LinkMap links={answer.links} seeds={answer.seeds} ordered={ordered} paused={still} active={ordered ? playback.active : null}/>
    </>}
    {answer.links.length > 0 && <Tag className="sd-compound-walk" data-paused={still} data-ordered={ordered}>
      {answer.links.map((link, index) => <li key={`${link.from}:${link.to}:${index}`} aria-current={ordered && playback.active === index ? "step" : undefined}>
        <span className="sd-compound-hop" aria-hidden="true">{ordered ? index + 1 : <ArrowRight size={15}/>}</span>
        <div><p>{link.reason}</p><button className="sd-btn" type="button" title={link.to} onClick={() => onNode(link.to)}>
          <code>{basename(link.to)}</code><span>{link.to}</span>
        </button></div>
      </li>)}
    </Tag>}
  </>;
}

function GraphView({ project, ordered, focus, onFocus, copy }: {
  project: string; ordered: boolean; focus: string; onFocus: (file: string) => void; copy: (value: string) => void;
}) {
  const host = useHost();
  const [from, setFrom] = useState(focus);
  const [to, setTo] = useState("");
  const [trail, setTrail] = useState<string[]>([]);
  const [query, setQuery] = useState(focus);
  const [result, setResult] = useState<Loading<Answer>>({ value: null, error: "", waiting: false });
  const [answered, setAnswered] = useState<{ from: string; to?: string } | null>(null);
  const revision = useRef(0);
  const run = (source: string, target = "") => {
    if (!source || (ordered && !target)) return;
    const request = ++revision.current;
    setResult((old) => ({ ...old, waiting: true, error: "" }));
    const params = ordered ? { project, from: source, to: target } : { project, selectors: [source] };
    void host.invoke<Answer>(ordered ? "compound.path" : "compound.why", params).then(
      (value) => {
        if (request !== revision.current) return;
        setAnswered({ from: source, to: ordered ? target : undefined });
        setResult({ value, error: "", waiting: false });
      },
      (error: unknown) => {
        if (request === revision.current) setResult({ value: null, error: retryMessage(error), waiting: false });
      },
    );
  };
  useEffect(() => {
    if (!focus || ordered) return;
    const request = ++revision.current;
    setResult((old) => ({ ...old, waiting: true, error: "" }));
    void host.invoke<Answer>("compound.why", { project, selectors: [focus] }).then(
      (value) => {
        if (request !== revision.current) return;
        setAnswered({ from: focus });
        setResult({ value, error: "", waiting: false });
      },
      (error: unknown) => {
        if (request === revision.current) setResult({ value: null, error: retryMessage(error), waiting: false });
      },
    );
    return () => { if (request === revision.current) revision.current += 1; };
  }, [focus, host, ordered, project]);
  const submit = (event: FormEvent) => { event.preventDefault(); run(ordered ? from.trim() : query.trim(), to.trim()); };
  const select = (file: string) => {
    if (!ordered && result.value?.seeds[0]) setTrail([...trail, result.value.seeds[0]].slice(-4));
    onFocus(file);
    if (!ordered) setQuery(file);
  };
  const command = answered?.to
    ? `seamdeck path -- ${shellArg(answered.from)} ${shellArg(answered.to)}`
    : `seamdeck why -- ${shellArg(answered?.from ?? "")}`;
  return <div className="sd-compound-split">
    <section>
      <form className="sd-compound-query" onSubmit={submit}>
        {ordered ? <>
          <label>From<input value={from} onChange={(event) => setFrom(event.currentTarget.value)} required placeholder="src/feature/view.tsx"/></label>
          <label>To<input value={to} onChange={(event) => setTo(event.currentTarget.value)} required placeholder="src/feature/model.ts"/></label>
        </> : <label>File, issue, or keyword<input value={query} onChange={(event) => setQuery(event.currentTarget.value)} required placeholder="Search the code graph"/></label>}
        <button type="submit" className="sd-btn sd-btn-primary" disabled={result.waiting}>{ordered ? "Find path" : "Show links"}</button>
      </form>
      {trail.length > 0 && <nav className="sd-compound-trail" aria-label="Recent graph files">{trail.map((file, i) => <button key={`${file}:${i}`} className="sd-btn" type="button" onClick={() => select(file)}>{basename(file)}</button>)}</nav>}
      {result.waiting && <State title="Reading the graph"/>}
      {result.error && <State title="Could not read the graph" retry={() => run(ordered ? from : query, to)}><p>{result.error}</p></State>}
      {!result.waiting && !result.error && !result.value && <State title={ordered ? "Choose two files" : "Choose where to start"}>
        <p>{ordered ? "See the relations that connect one indexed file to another." : "See what a file imports and where it is referenced."}</p>
      </State>}
      {result.value && <ReadingRoute key={ordered ? result.value.text : "navigation"} answer={result.value} ordered={ordered} onNode={select}/>}
    </section>
    <aside className="sd-compound-detail">
      <h2>What the agent reads</h2>
      {result.value ? <><pre tabIndex={0}>{result.value.text}</pre><p className="sd-compound-meta">{new TextEncoder().encode(result.value.text).byteLength} bytes</p>
        <button type="button" className="sd-btn" disabled={result.waiting} onClick={() => copy(command)}>Copy command</button></> : <p>Run a query to see its answer.</p>}
    </aside>
  </div>;
}

function ArchitectureView({ project, onFile, onRule }: { project: string; onFile: (file: string) => void; onRule: (id: string) => void }) {
  const host = useHost();
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Loading<Architecture>>(initial);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let closed = false;
    void host.invoke<Architecture>("compound.arch", { project }).then(
      (value) => { if (!closed) setData({ value, error: "", waiting: false }); },
      (error: unknown) => { if (!closed) setData({ value: null, error: retryMessage(error), waiting: false }); },
    );
    return () => { closed = true; };
  }, [host, project, refresh]);
  if (data.waiting) return <State title="Reading module boundaries"/>;
  if (data.error) return <State title="Could not read the architecture" retry={() => { setData(initial); setRefresh(refresh + 1); }}><p>{data.error}</p></State>;
  if (!data.value?.modules.length) return <State title="No indexed modules"/>;
  const module = data.value.modules.find(({ path }) => path === selected) ?? data.value.modules[0]!;
  const cycles = data.value.cycles.filter((cycle) => cycle.some((path) => module.files.includes(path)));
  return <div className="sd-compound-split">
    <section className="sd-compound-results" aria-label="Modules">
      {data.value.modules.map((item) => <button type="button" className="sd-compound-row" key={item.path} aria-pressed={item.path === module.path} onClick={() => setSelected(item.path)}>
        <code>{item.path}</code><small>{item.files.length} files · {item.fan_in} in / {item.fan_out} out · {item.layers.length} layers</small>
      </button>)}
    </section>
    <aside className="sd-compound-detail"><h2>{module.path}</h2>
      {cycles.length > 0 && <p className="sd-compound-notice">{cycles.length} dependency {cycles.length === 1 ? "cycle" : "cycles"} in this module.</p>}
      {data.value.skipped_files > 0 && <p className="sd-compound-meta">{data.value.skipped_files} files could not be parsed.</p>}
      <h3>Dependency layers</h3>
      <ol className="sd-compound-layers">{module.layers.map((layer, index) => <li key={index}>
        <details open={index === 0}><summary>Layer {index + 1} · {layer.length} files</summary>
          <ul className="sd-compound-nodes">{layer.map((file) => <li key={file}><button type="button" className="sd-btn" onClick={() => onFile(file)}><code>{file}</code></button></li>)}</ul>
        </details>
      </li>)}</ol>
      {module.hubs.length > 0 && <><h3>Frequently imported</h3><ul>{module.hubs.map(([file, count]) => <li key={file}><code>{file}</code> · {count}</li>)}</ul></>}
      {!!module.communities?.length && <><h3>Related file groups</h3><ol className="sd-compound-layers">
        {module.communities.map((group) => <li key={group[0]}><details><summary>{basename(group[0] ?? module.path)} · {group.length} files</summary>
          <ul className="sd-compound-nodes">{group.map((file) => <li key={file}><button className="sd-btn" type="button" onClick={() => onFile(file)}><code>{file}</code></button></li>)}</ul>
        </details></li>)}
      </ol></>}
      <h3>Verified decisions and lessons</h3>
      {module.rules.length ? <ul className="sd-compound-nodes">{module.rules.map(([id, title]) => <li key={id}><button type="button" className="sd-btn" onClick={() => onRule(id)}>{title} <code>{id}</code></button></li>)}</ul> : <p>No verified records for this module.</p>}
    </aside>
  </div>;
}

function Workspace({ project, view, params, setParams, canWrite }: Omit<Props, "lead"> & { project: string; view: View }) {
  const host = useHost();
  const [reload, setReload] = useState(0);
  const [read, setRead] = useState<Loading<Reading>>(initial);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let stopped = false;
    void host.invoke<Reading>("compound.list", { project }).then(
      (value) => { if (!stopped) setRead({ value, error: "", waiting: false }); },
      (error: unknown) => { if (!stopped) setRead({ value: null, error: retryMessage(error), waiting: false }); },
    );
    return () => { stopped = true; };
  }, [host, project, reload]);
  useEffect(() => host.onRevisionChange?.(() => setReload((value) => value + 1)), [host]);
  const retry = () => { setRead(initial); setReload((value) => value + 1); };
  const copy = (value: string) => { void copyThen(value, () => setFeedback("Copied"), setFeedback); };
  const onFile = (file: string) => setParams({ cv: "graph", cf: file });
  const onRule = (id: string) => setParams({ cv: "timeline", ci: id, cq: null, ck: null, cs: null });
  const q = params.get("cq") ?? "";
  const kind = params.get("ck") ?? "all";
  const status = params.get("cs") ?? "all";
  const entries = (read.value?.entries ?? []).filter(({ status: state, record }) => {
    if (view === "refresh" && (state === "verified" || state === "superseded")) return false;
    if (kind !== "all" && kind !== record.draft.kind) return false;
    if (status !== "all" && status !== state) return false;
    return [record.id,record.draft.title,record.draft.reference,...record.draft.anchors.map((anchor) => anchor.path)]
      .some((value) => value.toLowerCase().includes(q.trim().toLowerCase()));
  });
  const selected = entries.find(({ record }) => record.id === params.get("ci")) ?? entries[0];
  return <>
    {!canWrite && <p className="sd-compound-banner">This host can read and copy. Writes are off.</p>}
    {read.value?.legacy_found && <div className="sd-compound-banner sd-compound-actions">
      <span>Old Insight files are still in this repository. Seamdeck has not changed them.</span>
      <button className="sd-btn" type="button" onClick={() => copy("seamdeck migrate")}>Copy migration preview command</button>
    </div>}
    {feedback && <p className="sd-compound-banner" role="status">{feedback}</p>}
    {view === "arch" && <ArchitectureView project={project} onFile={onFile} onRule={onRule}/>}
    {(view === "graph" || view === "path") && <GraphView key={view} project={project} ordered={view === "path"} focus={params.get("cf") ?? ""} onFocus={onFile} copy={copy}/>}
    {(view === "timeline" || view === "refresh") && <>
      <section className="sd-compound-query" aria-label="Record filters">
        <label>Search records<input type="search" value={q} onChange={(event) => setParams({ cq: event.currentTarget.value, ci: null }, true)} placeholder="Issue, ID, file or words"/></label>
        <label>Type<select value={kind} onChange={(event) => setParams({ ck: event.currentTarget.value, ci: null })}>
          <option value="all">All types</option><option value="decision">Decisions</option><option value="lesson">Lessons</option>
        </select></label>
        <label>Status<select value={status} onChange={(event) => setParams({ cs: event.currentTarget.value, ci: null })}>
          <option value="all">All statuses</option>{Object.entries(STATUS).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      </section>
      {read.waiting && <State title="Reading records"/>}
      {read.error && <State title="Could not read records" retry={retry}><p>{read.error}</p></State>}
      {read.value && !entries.length && <State title={read.value.entries.length ? "No records match" : "No decisions or lessons yet"}>
        <p>{view === "refresh" ? "No matching records need review." : "The Graph and Architecture views work before anything is recorded."}</p>
      </State>}
      {selected && <div className="sd-compound-split">
        <section className="sd-compound-results" aria-label="Records">{entries.map((entry) => <button key={entry.record.id} className="sd-compound-row" type="button" aria-pressed={selected.record.id === entry.record.id} onClick={() => setParams({ ci: entry.record.id })}>
          <strong>{entry.record.draft.title}</strong><code>{entry.record.id}</code>
          <small><StatusLabel status={entry.status}/> · {entry.record.draft.reference} · {entry.record.draft.kind}</small>
        </button>)}</section>
        <Details entry={selected} onFile={onFile} copy={copy} canWrite={canWrite}/>
      </div>}
    </>}
  </>;
}

export function CompoundPage({ params, setParams, lead, canWrite }: Props) {
  const host = useHost();
  const [current, remember, recent] = useProject();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState("");
  const chooseProject = async () => {
    setPickError("");
    setPicking(true);
    try {
      const path = await coreApi(host).pickDir("Choose a repository");
      if (path) {
        remember(path);
        setParams({ repo: path, cf: null, ci: null });
      }
    } catch (error) {
      setPickError(retryMessage(error));
    } finally {
      setPicking(false);
    }
  };
  const pick = params.get("repo");
  const project = pick && recent.includes(pick) ? pick : current;
  const view = VIEWS.find(({ id }) => id === params.get("cv"))?.id ?? "timeline";
  return <div className="sd-compound">
    <header className="sd-compound-header">{lead}<h1>Insights</h1>
      {project && <label>Project<select value={project} onChange={(event) => setParams({ repo: event.currentTarget.value, cf: null, ci: null })}>
        {recent.map((path) => <option value={path} key={path}>{path}</option>)}
      </select></label>}
      {host.capabilities.projectPicker && <button type="button" className="sd-btn" disabled={picking} onClick={() => void chooseProject()}>{picking ? "Opening picker" : "Choose repository"}</button>}
    </header>
    {pickError && <p className="sd-compound-banner" role="alert">{pickError}</p>}
    <nav className="sd-compound-nav" aria-label="Insights views">{VIEWS.map(({ id, label, Icon }) => <button className="sd-btn" type="button" key={id} aria-current={view === id ? "page" : undefined}
      onClick={() => setParams({ cv: id, cs: null })}><Icon size={16} aria-hidden="true"/>{label}</button>)}</nav>
    {!project ? <State title="Open a repository to see its Insights"><p>The panel follows the project reported by the editor or agent.</p></State> : <Workspace key={project} project={project} view={view} params={params} setParams={setParams} canWrite={canWrite}/>}
  </div>;
}
