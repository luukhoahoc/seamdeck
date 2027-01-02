import { ArrowRight, ChevronRight, MessageSquareText, CircleAlert, CircleCheck, CircleX, Clock, ExternalLink, GitCommitHorizontal, GitMerge, Play, RefreshCw, RotateCw, Square, ThumbsUp, Undo2 } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHost } from "../../host/context";
import { useT } from "../../i18n";
import { Markdown } from "../../kit/Markdown";
import { Confirm, Tabs, useNotify } from "../../kit/overlay";
import { Avatar, Avatars, Label, MrGlyph, PipeGlyph } from "../../kit/visual";
import { ago } from "../board";
import type { Thread } from "../issues";
import { type MrView, fmtDuration, labelText, parseDiff, readMr, stripLog } from "../model";
import { type Approvals, type Job, type JobAction, type LineAt, type Mr, type Pipeline, type ReviewClient, type Tone, type Verdict, isStaleSha, pipeTone, stages } from "../review";
import { sourceText } from "./layouts";
import { ActivitySort, Composer, DrawerShell, Prop, Threads, errText, fullDate, statusText, useActivityOrder } from "./drawer";
import type { ReactionClient } from "../reactions";
import type { Upload } from "../upload";
import { ReactCtx, ReactionBar, useReactions } from "./reactions";
import type { CommentOps } from "../comments";
import { taskItems, toggleTask } from "../tasks";
import type { Load } from "../../kit/Combobox";
import { CommentProvider, useComments } from "./comments";
import { MrEditor } from "./MrEditor";
import { projectOf, useConfirmedCi } from "./pipelineControls";

type Raw = Record<string, any>; // tracker JSON
const short = (sha: string) => sha.slice(0, 8);
const retryable = (status: string) => status === "failed" || status === "canceled";
const cancelable = (status: string) =>
  ["created", "waiting_for_resource", "preparing", "pending", "running", "scheduled"].includes(status);
const jobActions = (status: string): JobAction[] => {
  if (status === "manual") return ["play"];
  if (status === "scheduled") return ["play", "cancel"];
  if (status === "success" || retryable(status)) return ["retry"];
  return cancelable(status) ? ["cancel"] : [];
};
const JOB_ICON = { play: Play, retry: RotateCw, cancel: Square } as const;

/** Load once per key; `reload` to refresh. Keeps the last value while reloading. */
function useAsync<T>(key: string | null, load: () => Promise<T>) {
  const [st, setSt] = useState<{ key: string | null; value: T | null; error: string | null; loading: boolean }>({ key: null, value: null, error: null, loading: false });
  const fn = useRef(load);
  fn.current = load;
  const seq = useRef(0);
  const reload = useCallback(() => {
    if (!key) return;
    const my = ++seq.current;
    setSt((s) => ({ ...(s.key === key ? s : { value: null, error: null }), key, loading: true }));
    fn.current().then(
      (value) => my === seq.current && setSt({ key, value, error: null, loading: false }),
      (e) => my === seq.current && setSt((s) => ({ ...s, key, error: errText(e), loading: false })),
    );
  }, [key]);
  useEffect(reload, [reload]);
  const cur = st.key === key ? st : { value: null, error: null, loading: !!key };
  return { ...cur, reload };
}

function ErrorRow({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const t = useT();
  return (
    <div className="sd-notice sd-notice-error sd-notice-row" role="alert">
      <p>{text}</p>
      {onRetry ? (
        <button type="button" className="sd-btn" onClick={onRetry}>
          {t("common.retry")}
        </button>
      ) : null}
    </div>
  );
}

// ── Jobs and a job's log ──────────────────────────────────────────────────

const LOG_TAIL = 300;

function JobLog({ client, pipelineId, job, onAction }: { client: ReviewClient; pipelineId: string; job: Job; onAction?: (action: JobAction) => void }) {
  const t = useT();
  const host = useHost();
  const log = useAsync(`${pipelineId}:${job.id}:${job.status}`, async () => {
    const lines = stripLog(await client.trace(pipelineId, job.id)).split("\n");
    return { total: lines.length, text: lines.slice(-LOG_TAIL).join("\n").trim() };
  });
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [log.value]);
  return (
    <section className="sd-log" aria-label={t("pipe.logOf", { name: job.name })}>
      <header>
        <PipeGlyph status={job.status} tone={job.tone} />
        <strong>{job.name}</strong>
        <span className="sd-muted">{log.value && log.value.total > LOG_TAIL ? t("pipe.logTail", { n: LOG_TAIL, total: log.value.total }) : t("pipe.log")}</span>
        <span className="sd-toolbar-gap" />
        {onAction
          ? jobActions(job.status).map((action) => {
              const Icon = JOB_ICON[action];
              return (
                <button key={action} type="button" className="sd-btn" onClick={() => onAction(action)}>
                  <Icon className="sd-icon" />
                  {t(`pipe.job.${action}`)}
                </button>
              );
            })
          : null}
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("view.refresh")} aria-label={t("view.refresh")} onClick={log.reload}>
          <RefreshCw className={log.loading ? "sd-icon sd-spin" : "sd-icon"} />
        </button>
        {job.url ? (
          <button type="button" className="sd-btn sd-btn-ghost" onClick={() => host.openUrl(job.url, true)}>
            {t("pipe.openJob")}
            <ExternalLink className="sd-icon sd-icon-xs" />
          </button>
        ) : null}
      </header>
      {log.error ? (
        <ErrorRow text={log.error} onRetry={log.reload} />
      ) : log.value ? (
        log.value.text ? (
          <pre ref={box} tabIndex={0}>
            {log.value.text}
          </pre>
        ) : (
          <p className="sd-muted">{t("pipe.noLog")}</p>
        )
      ) : (
        <div className="sd-skeleton sd-skeleton-block" />
      )}
    </section>
  );
}

const worst = (jobs: Job[]): string =>
  jobs.some((j) => j.status === "failed")
    ? "failed"
    : jobs.some((j) => j.status === "running")
      ? "running"
      : jobs.every((j) => j.status === "success")
        ? "success"
        : jobs.every((j) => ["skipped", "manual", "canceled"].includes(j.status))
          ? (jobs[0]?.status ?? "skipped")
          : "pending";

/** Jobs of one pipeline as stage columns; picking a job shows the end of its log and what can be done with it. */
export function PipelineJobs(props: { client: ReviewClient; id: string; status: string; write: boolean; project: string; branch: string; onChanged?: (p: Pipeline) => void }) {
  const t = useT();
  const notify = useNotify();
  const jobs = useAsync(props.id, () => props.client.jobs(props.id));
  const [sel, setSel] = useState<number | null>(null);
  const [ask, dialog] = useConfirmedCi();
  useEffect(() => setSel(null), [props.id]);
  const ci = props.client.ci;
  const target: Array<[string, string]> = [
    [t("pipe.project"), props.project],
    [t("pipe.ref"), props.branch],
  ];

  /** The pipeline's new state, then its jobs. */
  const changed = async (pipeline?: Pipeline) => {
    const next = pipeline ?? (await props.client.getPipeline(props.id));
    props.onChanged?.(next);
    jobs.reload();
  };
  const retry = () =>
    ask({
      title: t("pipe.ask.retry"),
      confirm: t("pipe.retry"),
      target,
      run: async () => {
        await changed(await props.client.retry(props.id));
        notify(t("pipe.retried"));
      },
    });
  const cancel = () =>
    ask({
      title: t("pipe.ask.cancel"),
      confirm: t("pipe.cancel"),
      target,
      danger: true,
      run: async () => {
        await changed(await ci!.cancel(props.id));
        notify(t("pipe.canceled"));
      },
    });
  const act = (job: Job, action: JobAction) =>
    ask({
      title: t(`pipe.ask.${action}Job`),
      confirm: t(`pipe.job.${action}`),
      target: [...target, [t("pipe.jobName"), job.name]],
      danger: action === "cancel",
      run: async () => {
        await ci!.job(props.id, job.id, action);
        notify(t("pipe.sent"));
        // a retried job gets a new id
        setSel(null);
        await changed();
      },
    });
  const job = jobs.value?.find((j) => j.id === sel) ?? null;

  return (
    <section className="sd-section">
      <div className="sd-section-head">
        <span>{t("pipe.jobs")}</span>
        <span className="sd-toolbar-gap" />
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("view.refresh")} aria-label={t("view.refresh")} onClick={jobs.reload}>
          <RefreshCw className={jobs.loading ? "sd-icon sd-spin" : "sd-icon"} />
        </button>
        {props.write && retryable(props.status) ? (
          <button type="button" className="sd-btn" onClick={retry}>
            <RotateCw className="sd-icon" />
            {t("pipe.retry")}
          </button>
        ) : null}
        {props.write && ci && cancelable(props.status) ? (
          <button type="button" className="sd-btn" onClick={cancel}>
            <Square className="sd-icon" />
            {t("pipe.cancel")}
          </button>
        ) : null}
      </div>
      {jobs.error ? (
        <ErrorRow text={jobs.error} onRetry={jobs.reload} />
      ) : !jobs.value ? (
        <div className="sd-skeleton sd-skeleton-block" />
      ) : jobs.value.length === 0 ? (
        <p className="sd-muted">{t("pipe.noJobs")}</p>
      ) : (
        <>
          <div className="sd-stages">
            {stages(jobs.value).map((s) => {
              const w = worst(s.jobs);
              return (
                <div key={s.name} className="sd-stage">
                  <div className="sd-stage-name">
                    <PipeGlyph status={w} tone={pipeTone(w)} />
                    <span className="sd-ellipsis">{s.name}</span>
                  </div>
                  {s.jobs.map((j) => (
                    <button
                      key={j.id}
                      type="button"
                      className="sd-job"
                      aria-pressed={sel === j.id}
                      title={`${j.name}: ${statusText(t, "pipe.status", j.status)}`}
                      onClick={() => setSel(sel === j.id ? null : j.id)}
                    >
                      <PipeGlyph status={j.status} tone={j.tone} />
                      <span className="sd-ellipsis">{j.name}</span>
                      <span className="sd-muted sd-num">{j.duration != null ? fmtDuration(j.duration) : ""}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
          {job ? <JobLog client={props.client} pipelineId={props.id} job={job} onAction={props.write && ci ? (action) => act(job, action) : undefined} /> : <p className="sd-hint">{t("pipe.pickJob")}</p>}
        </>
      )}
      {dialog}
    </section>
  );
}

export function PipelineDrawer(props: { pipeline: Pipeline; client: ReviewClient; write: boolean; onChange: (p: Pipeline) => void; onClose: () => void }) {
  const t = useT();
  const p = props.pipeline;
  const full = useAsync(`${p.id}:${p.status}`, () => props.client.pipelineFull(p.id));
  const d: Raw = full.value ?? p.raw ?? {};
  const title = (d.name as string | undefined) || (p.ref.startsWith("!") ? t("pipe.forMr", { key: p.ref }) : p.ref);
  return (
    <DrawerShell label={p.key} item={{ key: `${p.key} · ${p.ref}`, title, url: p.url }} onClose={props.onClose}>
      <h2 className="sd-drawer-title">
        {title} <span className="sd-muted sd-mono">{p.key}</span>
      </h2>
      <dl className="sd-props">
        <Prop label={t("drawer.status")}>
          <span className={`sd-pill sd-tone-${p.tone}`}>
            <PipeGlyph status={p.status} tone={p.tone} />
            {statusText(t, "pipe.status", p.status)}
          </span>
        </Prop>
        <Prop label={t("pipe.ref")}>
          <span className="sd-branch">{p.ref}</span>
        </Prop>
        <Prop label={t("pipe.commit")}>
          <span className="sd-branch">{p.sha}</span>
        </Prop>
        {p.source ? <Prop label={t("pipe.source")}>{sourceText(t, p.source)}</Prop> : null}
        {p.user ? (
          <Prop label={t("pipe.by")}>
            <span className="sd-inline">
              <Avatar name={p.user} />
              {p.user}
            </span>
          </Prop>
        ) : null}
        {d.duration != null ? (
          <Prop label={t("pipe.duration")}>
            <span className="sd-inline">
              <Clock className="sd-icon sd-icon-xs sd-muted" />
              {fmtDuration(d.duration)}
              {d.queued_duration >= 1 ? <span className="sd-muted"> · {t("pipe.queued", { time: fmtDuration(d.queued_duration) })}</span> : null}
            </span>
          </Prop>
        ) : null}
        {d.coverage != null ? <Prop label={t("pipe.coverage")}>{d.coverage}%</Prop> : null}
        <Prop label={t("drawer.created")}>{fullDate(p.createdAt)}</Prop>
      </dl>
      {d.yaml_errors ? <ErrorRow text={String(d.yaml_errors)} /> : null}
      <PipelineJobs client={props.client} id={p.id} status={p.status} write={props.write} project={projectOf(p.url)} branch={p.ref} onChanged={props.onChange} />
    </DrawerShell>
  );
}

// ── Diff and commits ──────────────────────────────────────────────────────

const BIG_DIFF = 400;
function DiffFile({ f, startOpen, threads = [], onLine, upload, noUpload }: { f: Raw; startOpen: boolean; threads?: Thread[]; onLine?: (at: LineAt, body: string) => Promise<boolean>; upload?: Upload; noUpload?: string }) {
  const t = useT();
  const rows = useMemo(() => parseDiff(String(f.diff ?? "")), [f.diff]);
  const adds = rows.filter((r) => r.t === "add").length;
  const dels = rows.filter((r) => r.t === "del").length;
  const [open, setOpen] = useState(startOpen && rows.length <= BIG_DIFF);
  const path = (f.new_path ?? f.old_path) as string;
  const [at, setAt] = useState<number | null>(null);
  // Line threads by "new:<n>" / "old:<n>": shown under the line they are about.
  const byLine = useMemo(() => {
    const m = new Map<string, Thread[]>();
    for (const th of threads) {
      if (!th.pos || (th.pos.path !== path && th.pos.path !== f.old_path)) continue;
      const k = th.pos.newLine != null ? `new:${th.pos.newLine}` : `old:${th.pos.oldLine}`;
      m.set(k, [...(m.get(k) ?? []), th]);
    }
    return m;
  }, [threads, path, f.old_path]);
  const lineKey = (r: { t: string; a?: number; b?: number }) => (r.t === "del" ? `old:${r.a}` : `new:${r.b}`);
  const lineAt = (r: { t: string; a?: number; b?: number }): LineAt => ({
    path,
    oldPath: f.old_path,
    ...(r.t === "del" ? { oldLine: r.a } : r.t === "add" ? { newLine: r.b } : { newLine: r.b, oldLine: r.a }),
  });
  const note = f.new_file ? t("diff.added") : f.deleted_file ? t("diff.deleted") : f.renamed_file ? t("diff.renamed", { path: f.old_path }) : null;
  return (
    <section className="sd-diff">
      <button type="button" className="sd-diff-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight className="sd-icon sd-icon-xs sd-caret" data-open={open} />
        <code className="sd-ellipsis">{path}</code>
        {note ? <span className="sd-pill sd-tone-idle">{note}</span> : null}
        <span className="sd-toolbar-gap" />
        <span className="sd-diffstat">
          <b className="sd-tone-ok">+{adds}</b>
          <b className="sd-tone-bad">−{dels}</b>
        </span>
      </button>
      {open ? (
        rows.length ? (
          <div className="sd-diff-body">
            <table>
              <tbody>
                {rows.map((r, i) =>
                  r.t === "hunk" ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity beyond their place
                    <tr key={i} className="hunk">
                      <td colSpan={4}>{r.text}</td>
                    </tr>
                  ) : (
                    // biome-ignore lint/suspicious/noArrayIndexKey: as above
                    <Fragment key={i}>
                      <tr className={r.t}>
                        <td className="n">
                          {onLine ? (
                            <button type="button" className="sd-diff-add" aria-label={t("diff.commentLine", { line: r.b ?? r.a ?? "" })} title={t("diff.commentLine", { line: r.b ?? r.a ?? "" })} onClick={() => setAt(at === i ? null : i)}>
                              +
                            </button>
                          ) : null}
                          {r.a ?? ""}
                        </td>
                        <td className="n">{r.b ?? ""}</td>
                        <td className="s" aria-hidden="true">
                          {r.t === "add" ? "+" : r.t === "del" ? "−" : ""}
                        </td>
                        <td className="c">{r.text || " "}</td>
                      </tr>
                      {byLine.get(lineKey(r))?.length ? (
                        <tr className="sd-diff-thread">
                          <td colSpan={4}>
                            <Threads threads={byLine.get(lineKey(r)) ?? []} loading={false} />
                          </td>
                        </tr>
                      ) : null}
                      {onLine && at === i ? (
                        <tr className="sd-diff-thread">
                          <td colSpan={4}>
                            <Composer
                              label={t("diff.commentLine", { line: r.b ?? r.a ?? "" })}
                              upload={upload}
                              noUpload={noUpload}
                              onCancel={() => setAt(null)}
                              onPost={async (body) => {
                                if (await onLine(lineAt(r), body)) setAt(null);
                              }}
                            />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="sd-muted sd-diff-none">{f.too_large || f.collapsed ? t("diff.tooLarge") : t("diff.binary")}</p>
        )
      ) : null}
    </section>
  );
}

// ── One merge request ─────────────────────────────────────────────────────

function CheckRow({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = tone === "ok" ? CircleCheck : tone === "bad" ? CircleX : tone === "warn" ? CircleAlert : Clock;
  return (
    <li className="sd-check-row">
      <Icon className={`sd-icon sd-tone-${tone}`} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

export type MrTab = "overview" | "changes" | "commits" | "pipeline";

/**
 * One merge request: Overview (checks, description, activity), Changes (diff per file), Commits,
 * Pipeline (jobs and logs). With write on: comment, approve or revoke, and merge. Merge is offered
 * only when GitLab reports the MR mergeable, asks first, sends the sha shown here and never sets
 * auto-merge; a push in between makes GitLab refuse (BR-W05, AC-W04).
 */
export function MrDrawer(props: {
  mr: Mr;
  client: ReviewClient;
  write: boolean;
  onChange: (m: Mr) => void;
  onClose: () => void;
  extra?: (m: MrView) => ReactNode;
  /** Above the description: what decides whether the change is finished. */
  facts?: ReactNode;
  /** Emoji reactions on the merge request and its comments; `subject` names the MR itself. */
  reactions?: ReactionClient;
  subject?: (m: Mr) => string | undefined;
  upload?: Upload;
  noUpload?: string;
  /** Comment actions (edit, delete, reply, resolve, copy link). */
  comments?: CommentOps;
  /** Editing: people and labels to pick from. */
  people?: Load;
  peopleKey?: string;
  knownLabels?: string[];
  /** The tab it opens on. */
  tab?: MrTab;
}) {
  const t = useT();
  const host = useHost();
  const notify = useNotify();
  const { client, write } = props;
  const [raw, setMr] = useState(props.mr);
  const mr = useMemo(() => readMr(raw), [raw]);
  const [approvals, setApprovals] = useState<Approvals | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [order, setOrder] = useActivityOrder();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<MrTab>(props.tab ?? "overview");
  const [askCi, ciDialog] = useConfirmedCi();
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  useEffect(() => {
    setMr(props.mr);
    setStale(false);
    setTab(props.tab ?? "overview");
    setEditing(false);
    setReviewing(false);
    // Lists can be stale or (GitHub) carry no merge state: read the item once it opens.
    let live = true;
    client.getMr(props.mr.id).then(
      (m) => live && (setMr(m), m.updatedAt !== props.mr.updatedAt || m.status !== props.mr.status ? props.onChange(m) : undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [props.mr.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const bodySubject = props.subject?.(raw);
  const reacts = useReactions(props.reactions ?? null, [bodySubject, ...threads.flatMap((th) => th.notes.map((n) => n.subject))], write);

  const stamp = `${mr.id}:${mr.updatedAt}`;
  const diffs = useAsync(tab === "changes" ? stamp : null, () => client.diffs(mr.id));
  const commits = useAsync(tab === "commits" ? stamp : null, () => client.commits(mr.id));

  const loadSide = useCallback(() => {
    client.approvals(mr.id).then(setApprovals, () => setApprovals(null));
    setLoadingNotes(true);
    client
      .notes(mr.id)
      .then(setThreads, () => setThreads([]))
      .finally(() => setLoadingNotes(false));
  }, [client, mr.id]);
  useEffect(loadSide, [loadSide]);

  const update = (m: Mr) => {
    setMr(m);
    props.onChange(m);
  };

  const commentState = useComments(props.comments ?? null, { kind: "mr", id: raw.id, url: raw.url }, write, loadSide, props.upload, props.noUpload);

  /** Tick a task in the description: re-read, flip that one line, save (never a stale body). */
  const tasks = useMemo(() => taskItems(mr.body), [mr.body]);
  const tick = (i: number, checked: boolean) =>
    run(async () => {
      const fresh = await client.getMr(mr.id);
      const body = toggleTask(fresh.body, i, checked, tasks[i]?.text);
      if (body == null) {
        update(fresh);
        notify(t("task.changed"), "error");
        return;
      }
      update(await client.update(fresh, { body }));
    });

  const lineComment = async (at: LineAt, body: string) => {
    try {
      await client.lineComment(raw, at, body);
      notify(t("drawer.commented"));
      loadSide();
      return true;
    } catch (e) {
      if (isStaleSha(e)) setStale(true);
      notify(t("drawer.failed", { message: errText(e) }), "error");
      return false;
    }
  };

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const merge = async () => {
    setBusy(true);
    try {
      await client.merge(mr);
      // Read it back before saying it is merged.
      const fresh = await client.getMr(mr.id);
      update(fresh);
      setConfirm(false);
      notify(fresh.state === "merged" ? t("mr.merged", { key: mr.key }) : t("mr.notMergeable", { status: statusText(t, "mr.status", fresh.status) }), fresh.state === "merged" ? "ok" : "error");
    } catch (e) {
      setConfirm(false);
      if (isStaleSha(e)) setStale(true);
      else notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const loadLatest = () =>
    run(async () => {
      update(await client.getMr(mr.id));
      setStale(false);
      loadSide();
    });

  const open = mr.state === "opened";
  const mergeable = open && mr.status === "mergeable";
  const resolvable = threads.filter((x) => x.resolvable);
  const unresolved = resolvable.filter((x) => !x.resolved).length;
  const nNotes = threads.reduce((n, x) => n + x.notes.length, 0);

  const foot =
    write && open ? (
      <>
        {approvals?.mine ? (
          approvals.revocable === false ? null : (
          <button type="button" className="sd-btn" disabled={busy} onClick={() => void run(async () => (await client.unapprove(mr), loadSide()))}>
            <Undo2 className="sd-icon" />
            {t("mr.revoke")}
          </button>
          )
        ) : approvals?.can ? (
          <button
            type="button"
            className="sd-btn"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await client.approve(mr);
                notify(t("mr.approved"));
                loadSide();
              })
            }
          >
            <ThumbsUp className="sd-icon" />
            {t("mr.approve")}
          </button>
        ) : null}
        <button type="button" className="sd-btn" disabled={busy} aria-expanded={reviewing} onClick={() => (setTab("overview"), setReviewing((r) => !r))}>
          <MessageSquareText className="sd-icon" />
          {t("review.open")}
        </button>
        <span className="sd-toolbar-gap" />
        <button
          type="button"
          className="sd-btn sd-btn-merge"
          disabled={!mergeable || busy || stale}
          title={mergeable ? undefined : t("mr.notMergeable", { status: statusText(t, "mr.status", mr.status) })}
          onClick={() => setConfirm(true)}
        >
          <GitMerge className="sd-icon" />
          {t("mr.merge")}
        </button>
      </>
    ) : undefined;

  const runsCi = write && !!client.ci && mr.state === "opened";
  const asPipelineRef = (p: Pipeline) => ({ id: p.id, status: p.status, tone: p.tone, url: p.url });
  const runForMr = () =>
    askCi({
      title: t("pipe.run"),
      confirm: t("pipe.run"),
      target: [
        [t("pipe.project"), projectOf(mr.url)],
        [t("pipe.ref"), mr.source],
      ],
      run: async () => {
        const pipeline = await client.ci!.runForMr(mr);
        notify(t("pipe.started", { key: pipeline.key }));
        update({ ...raw, pipeline: asPipelineRef(pipeline) });
      },
    });

  const tabs = (
    <Tabs
      label={t("mr.sections")}
      value={tab}
      onChange={setTab}
      options={[
        { value: "overview", label: t("mr.tab.overview") },
        { value: "changes", label: t("mr.tab.changes"), count: mr.changes != null ? Number.parseInt(String(mr.changes), 10) || null : null },
        { value: "commits", label: t("mr.tab.commits") },
        ...(mr.pipeline || runsCi ? [{ value: "pipeline" as const, label: t("mr.tab.pipeline") }] : []),
      ]}
    />
  );

  return (
    <CommentProvider value={commentState}>
    <ReactCtx.Provider value={reacts}>
    <DrawerShell label={mr.key} item={mr} onClose={props.onClose} foot={foot} tabs={tabs} edit={write && !editing ? { label: t("mr.edit"), onClick: () => (setTab("overview"), setEditing(true)) } : undefined}>
      {stale ? (
        <div className="sd-notice sd-notice-warn sd-notice-row" role="alert">
          <p>{t("mr.newCommits")}</p>
          <button type="button" className="sd-btn" disabled={busy} onClick={() => void loadLatest()}>
            {t("drawer.loadLatest")}
          </button>
        </div>
      ) : null}
      {editing ? (
        <MrEditor
          mr={raw}
          client={client}
          people={props.people ?? null}
          peopleKey={props.peopleKey ?? ""}
          labels={props.knownLabels ?? []}
          onCancel={() => setEditing(false)}
          onSaved={(m) => {
            update(m);
            setEditing(false);
          }}
        />
      ) : (
        <h2 className="sd-drawer-title">{mr.title}</h2>
      )}
      <p className="sd-drawer-sub">
        <span className={`sd-pill sd-tone-${mr.state === "merged" ? "merged" : mr.draft ? "idle" : "ok"}`}>
          <MrGlyph state={mr.state} draft={mr.draft} tone={mr.tone} />
          {mr.state === "merged" ? t("mr.state.merged") : mr.state === "closed" ? t("mr.state.closed") : mr.draft ? t("mr.draft") : t("mr.state.open")}
        </span>
        <strong>{mr.authorP?.name || mr.author}</strong>
        <span className="sd-muted">{t("mr.wantsToMerge")}</span>
        <span className="sd-branch" title={mr.source}>
          {mr.source}
        </span>
        <ArrowRight className="sd-icon sd-icon-xs sd-muted" aria-label="→" />
        <span className="sd-branch" title={mr.target}>
          {mr.target}
        </span>
        <span className="sd-muted">· {ago(mr.updatedAt)}</span>
      </p>

      {tab === "overview" ? (
        <>
          <ul className="sd-checks" aria-label={t("mr.checks")}>
            <CheckRow tone={mr.state === "merged" ? "ok" : mr.tone}>{mr.status === "mergeable" ? t("mr.ready") : t("mr.statusIs", { status: statusText(t, "mr.status", mr.status) })}</CheckRow>
            {mr.pipeline ? (
              <CheckRow tone={mr.pipeline.tone}>
                <button type="button" className="sd-linkbtn" onClick={() => setTab("pipeline")}>
                  {t("mr.pipelineIs", { status: statusText(t, "pipe.status", mr.pipeline.status) })}
                </button>
              </CheckRow>
            ) : (
              <CheckRow tone="idle">{t("mr.noPipeline")}</CheckRow>
            )}
            {approvals ? (
              <CheckRow tone={approvals.left > 0 ? "warn" : approvals.by.length ? "ok" : "idle"}>
                {approvals.by.length ? t("mr.approvedBy", { names: approvals.by.join(", ") }) : t("mr.noApprovals")}
                {approvals.left > 0 ? ` · ${t("mr.approvalsLeft", { n: approvals.left })}` : ""}
              </CheckRow>
            ) : null}
            <CheckRow tone={mr.conflicts ? "bad" : "ok"}>{mr.conflicts ? t("mr.conflicts") : t("mr.noConflicts")}</CheckRow>
            {resolvable.length ? (
              <CheckRow tone={unresolved ? "warn" : "ok"}>
                {unresolved ? t("mr.unresolved", { open: unresolved, total: resolvable.length }) : t("mr.allResolved", { total: resolvable.length })}
              </CheckRow>
            ) : null}
          </ul>
          <dl className="sd-props">
            <Prop label={t("mr.reviewers")}>
              {mr.reviewerPs.length || mr.reviewers.length ? (
                <span className="sd-inline">
                  <Avatars names={mr.reviewerPs.length ? mr.reviewerPs.map((p) => p.name || p.username) : mr.reviewers} max={5} />
                  {(mr.reviewerPs.length ? mr.reviewerPs.map((p) => p.name || p.username) : mr.reviewers).join(", ")}
                </span>
              ) : (
                <span className="sd-muted">{t("drawer.none")}</span>
              )}
            </Prop>
            <Prop label={t("pipe.commit")}>
              <span className="sd-branch">{short(mr.sha)}</span>
            </Prop>
            {mr.milestone ? <Prop label={t("drawer.milestone")}>{mr.milestone}</Prop> : null}
            {mr.tags.length ? (
              <Prop label={t("drawer.labels")}>
                <span className="sd-labels sd-wrap">
                  {mr.tags.map((l) => (
                    <Label key={l} name={l} text={labelText(l)} />
                  ))}
                </span>
              </Prop>
            ) : null}
          </dl>

          {props.facts}

          <section className="sd-section">
            <div className="sd-section-head">
              <span>{t("drawer.description")}</span>
            </div>
            {mr.body.trim() ? (
              <Markdown text={mr.body} base={mr.url} onLink={(u) => host.openUrl(u, true)} {...(write && !busy && tasks.length ? { onTask: (i: number, c: boolean) => void tick(i, c), taskCount: tasks.length } : {})} />
            ) : (
              <p className="sd-muted">{t("drawer.noDescription")}</p>
            )}
            <ReactionBar subject={bodySubject} />
          </section>

          {props.extra ? props.extra(mr) : null}

          {write && reviewing ? (
            <ReviewBox
              verdicts={client.verdicts}
              canApprove={approvals?.can !== false && !approvals?.mine}
              own={!!approvals?.own}
              onCancel={() => setReviewing(false)}
              onSubmit={async (verdict, body) => {
                try {
                  await client.submitReview(raw, verdict, body);
                  notify(t(`review.done.${verdict}`));
                  setReviewing(false);
                  loadSide();
                } catch (e) {
                  if (isStaleSha(e)) setStale(true);
                  notify(t("drawer.failed", { message: errText(e) }), "error");
                }
              }}
            />
          ) : null}

          <section className="sd-section">
            <div className="sd-section-head">
              <span>{t("drawer.activity")}</span>
              {nNotes ? <span className="sd-nav-count">{nNotes}</span> : null}
              {threads.length > 1 ? <ActivitySort order={order} onChange={setOrder} /> : null}
            </div>
            <Threads threads={threads} loading={loadingNotes} base={mr.url} order={order} />
            {write ? (
              <Composer
                upload={props.upload}
                noUpload={props.noUpload}
                onPost={async (body) => {
                  try {
                    await client.comment(mr, body);
                    notify(t("drawer.commented"));
                    loadSide();
                  } catch (e) {
                    notify(t("drawer.failed", { message: errText(e) }), "error");
                    throw e;
                  }
                }}
              />
            ) : null}
          </section>
          {!write ? <p className="sd-hint">{t("drawer.readOnly")}</p> : null}
        </>
      ) : null}

      {tab === "changes" ? (
        diffs.error ? (
          <ErrorRow text={diffs.error} onRetry={diffs.reload} />
        ) : !diffs.value ? (
          <div className="sd-skeleton sd-skeleton-block" />
        ) : !diffs.value.length ? (
          <p className="sd-muted">{t("diff.none")}</p>
        ) : (
          <>
            <p className="sd-hint">{t("diff.count", { n: `${diffs.value.length}${diffs.value.length === 100 ? "+" : ""}` })}</p>
            {diffs.value.map((f, i) => (
              <DiffFile key={`${f.old_path}:${f.new_path}`} f={f} startOpen={i < 8} threads={threads} upload={props.upload} noUpload={props.noUpload} {...(write && mr.state === "opened" ? { onLine: lineComment } : {})} />
            ))}
          </>
        )
      ) : null}

      {tab === "commits" ? (
        commits.error ? (
          <ErrorRow text={commits.error} onRetry={commits.reload} />
        ) : !commits.value ? (
          <div className="sd-skeleton sd-skeleton-block" />
        ) : (
          <ul className="sd-commits">
            {commits.value.map((c) => (
              <li key={c.id}>
                <GitCommitHorizontal className="sd-icon sd-muted" />
                <span className="sd-ellipsis sd-commit-title">{c.title}</span>
                <span className="sd-muted sd-hide-narrow">{c.author_name}</span>
                <time className="sd-muted sd-num" title={fullDate(c.authored_date)}>
                  {ago(c.authored_date)}
                </time>
                <button type="button" className="sd-branch sd-linkbtn" onClick={() => c.web_url && host.openUrl(c.web_url, true)}>
                  {c.short_id}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "pipeline" && runsCi ? (
        <div className="sd-row-end">
          <button type="button" className="sd-btn" onClick={runForMr}>
            <Play className="sd-icon" />
            {t("pipe.run")}
          </button>
        </div>
      ) : null}
      {tab === "pipeline" && mr.pipeline ? (
        <PipelineJobs client={client} id={mr.pipeline.id} status={mr.pipeline.status} write={write} project={projectOf(mr.url)} branch={mr.source} onChanged={(p) => update({ ...raw, pipeline: asPipelineRef(p) })} />
      ) : null}
      {ciDialog}

      <Confirm
        open={confirm}
        title={t("mr.merge.title", { key: mr.key, target: mr.target })}
        confirmLabel={t("mr.merge")}
        cancelLabel={t("common.cancel")}
        kind="merge"
        busy={busy}
        onConfirm={() => void merge()}
        onCancel={() => setConfirm(false)}
      >
        <p>{t("mr.merge.body", { sha: short(mr.sha) })}</p>
        <p className="sd-muted">{t("mr.merge.noAuto")}</p>
      </Confirm>
    </DrawerShell>
    </ReactCtx.Provider>
    </CommentProvider>
  );
}

/** Finish a review: comment, approve or request changes, with an optional summary. */
function ReviewBox(props: { verdicts: Verdict[]; canApprove: boolean; own: boolean; onSubmit: (v: Verdict, body: string) => Promise<void>; onCancel: () => void }) {
  const t = useT();
  const [verdict, setVerdict] = useState<Verdict>("comment");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const choices = props.verdicts.filter((v) => (v === "approve" ? props.canApprove : v === "changes" ? !props.own : true));
  const needsBody = verdict === "comment" && !body.trim();
  return (
    <section className="sd-section sd-review-box" aria-label={t("review.open")}>
      <div className="sd-section-head">
        <span>{t("review.open")}</span>
      </div>
      <textarea className="sd-textarea" aria-label={t("review.summary")} placeholder={t("review.summary")} value={body} autoFocus onChange={(e) => setBody(e.target.value)} />
      <div className="sd-review-verdicts" role="radiogroup" aria-label={t("review.verdict")}>
        {choices.map((v) => (
          <label key={v} className="sd-radio">
            <input type="radio" name="sd-verdict" checked={verdict === v} onChange={() => setVerdict(v)} />
            <span>{t(`review.v.${v}`)}</span>
          </label>
        ))}
      </div>
      <div className="sd-row-end">
        <button type="button" className="sd-btn sd-btn-ghost" onClick={props.onCancel}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className={`sd-btn ${verdict === "changes" ? "sd-btn-danger" : "sd-btn-primary"}`}
          disabled={busy || needsBody}
          onClick={async () => {
            setBusy(true);
            await props.onSubmit(verdict, body.trim());
            setBusy(false);
          }}
        >
          {t("review.submit")}
        </button>
      </div>
    </section>
  );
}
