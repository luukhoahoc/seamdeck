import type { Check } from "@schema/Check";
import { BookOpen, ChevronRight, CircleAlert, CircleCheck, ExternalLink, FileText, ListChecks, MessageSquarePlus, ShieldCheck, TableProperties } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { copyThen } from "../host/clipboard";
import { useHost } from "../host/context";
import { FlowStrip } from "./FlowStrip";
import { useAsk } from "./ask";
import { TranslateProvider, useT } from "../i18n";
import { useInsightT } from "./language";
import { useNotify } from "../kit/overlay";
import { CheckRow, topicTitle, useProject } from "./InsightPage";
import { type GateIssue, type GateResult, type TopicFile, checklist, count, insightApi, live, loadEnvs, reportMarkdown, shortSha, shown, staleAgainst } from "./model";

/**
 * The Insight of an issue or MR in Work (BR-N09): topics whose `refs` name it, their checks with
 * evidence, and in the Review lens what needs a new look against the MR's head (BR-N08).
 */
export function InsightForRef(props: {
  refs: string[];
  head?: string | null;
  mr?: { key: string; branch: string; sha: string; url: string; target?: string } | null;
  /** Changed files of the MR; when given, the block says which of them no check covers. */
  files?: () => Promise<string[]>;
}) {
  const host = useHost();
  const notify = useNotify();
  const ask = useAsk();
  const [project] = useProject();
  const api = useMemo(() => (project ? insightApi(host, project) : null), [host, project]);
  const [topics, setTopics] = useState<TopicFile[] | null>(null);
  const [all, setAll] = useState(false);
  const [turn, setTurn] = useState(0);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const t = useInsightT(topics?.[0]?.insight.language);
  const key = props.refs.join("|");

  useEffect(() => {
    if (!api || !props.refs.length) return;
    let alive = true;
    Promise.all(props.refs.map((r) => api.forRef(r).then((x) => x.topics, () => [] as TopicFile[]))).then((lists) => {
      if (!alive) return;
      const seen = new Map<string, TopicFile>();
      for (const l of lists) for (const x of l) seen.set(x.file, x);
      setTopics([...seen.values()]);
    });
    return () => {
      alive = false;
    };
  }, [api, key, turn]); // eslint-disable-line react-hooks/exhaustive-deps

  // The MR's gate (P2i): its own changed files against the target branch, not the local checkout.
  const [gate, setGate] = useState<GateResult | { error: string } | null>(null);
  const loadFiles = props.files;
  const topicDir = topics?.[0]?.dir ?? null;
  const target = props.mr?.target ?? "";
  useEffect(() => {
    if (!api || !loadFiles || topics === null) return;
    let alive = true;
    setGate(null);
    const sel = topicDir ? { topic: topicDir } : { ref: props.refs[0] ?? "" };
    loadFiles()
      .then(async (files) => {
        const bases = target ? [`origin/${target}`, target] : [undefined];
        let last: unknown = null;
        for (const base of bases) {
          try {
            return await api.gate({ ...sel, files, ...(base ? { base } : {}) });
          } catch (e) {
            last = e;
          }
        }
        throw last;
      })
      .then(
        (g) => alive && setGate(g),
        (e: Error) => alive && setGate({ error: e?.message ?? String(e) }),
      );
    return () => {
      alive = false;
    };
  }, [api, key, topicDir, topics === null, target]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!project) {
    if (!host.capabilities.projectPicker) return null;
    return (
      <TranslateProvider t={t}>
        <section className="sd-section sd-ins-ref" aria-label={t("ins.forRef")}>
          <div className="sd-notice sd-notice-info sd-notice-row">
            <p>{t(props.mr ? "ins.noProjectForMr" : "ins.noProjectForRef")}</p>
            <a className="sd-btn sd-btn-primary" href="#/insight?pick=1">
              {t("ins.pickProject")}
            </a>
          </div>
        </section>
      </TranslateProvider>
    );
  }
  if (!topics?.length) {
    // No topic names this MR: the gate still says why, quietly (never red).
    if (!loadFiles || !gate) return null;
    return (
      <TranslateProvider t={t}>
        <section className="sd-section sd-ins-ref" aria-label={t("ins.forRef")}>
          <GateStrip g={gate} onExport={null} />
        </section>
      </TranslateProvider>
    );
  }
  const topic = topics[0] as TopicFile;
  const checks = live(topic.insight);
  const head = props.head ?? null;
  const old = (c: Check) => staleAgainst(c, head) === true;
  const order = (c: Check) => (shown(c) === "fail" ? 0 : old(c) ? 1 : shown(c) === "not_verified" ? 2 : 3);
  const sorted = [...checks].sort((a, b) => order(a) - order(b));
  const n = count(checks);
  const fresh = checks.filter((c) => staleAgainst(c, head) === false).length;
  const nOld = checks.filter(old).length;
  const todo = checks.filter((c) => shown(c) !== "pass" || old(c));
  const envs = project ? loadEnvs(project) : { list: [], pick: "" };
  const env = envs.list.find((e) => e.name === envs.pick) ?? null;
  const title = topicTitle(topic);
  const label = props.mr?.key ?? props.refs[0] ?? "";
  const copy = (text: string) => copyThen(text, () => notify(t("drawer.copied")), (message) => notify(t("drawer.failed", { message }), "error"));
  const shownRows = all ? sorted : sorted.slice(0, 6);

  return (
    <TranslateProvider t={t}>
    <section className="sd-section sd-ins-ref" aria-label={t("ins.forRef")}>
      <h3 className="sd-section-title">
        <BookOpen className="sd-icon sd-muted" />
        {t("ins.forRef")}
        <span className="sd-nav-count">{checks.length}</span>
      </h3>
      <div className="sd-ins-refcard">
        <p className="sd-ins-refhead">
          <b>{title}</b>
          <span className="sd-muted">{t("ins.statsChecks", { pass: n.pass, fail: n.fail, nv: n.not_verified })}</span>
        </p>
        {api && project ? <FlowStrip key={topic.dir} api={api} project={project} topic={topic} onChanged={() => setTurn((x) => x + 1)} /> : null}
        {head ? (
          <p className="sd-muted">
            {t("ins.onHead", { sha: shortSha(head), fresh, n: checks.length })}
            {nOld ? <span className="sd-tone-warn"> · {t("ins.nOld", { n: nOld })}</span> : null}
          </p>
        ) : null}
        {gate ? (
          <GateStrip
            g={gate}
            onExport={
              api
                ? () =>
                    api.exportTable({ topic: topic.dir, format: "mr" }).then(
                      (x) => copy(x.text),
                      (e: Error) => notify(e.message, "error"),
                    )
                : null
            }
          />
        ) : null}
        <div className="sd-ct sd-ct-stack" role="table" aria-label={t("ins.tab.checks")}>
          {shownRows.map((c) => (
            <CheckRow
              key={c.id}
              c={c}
              proof={topic.proof?.[c.id]}
              open={open.has(c.id)}
              staleLabel={t("ins.recheck")}
              stale={old(c) ? { stale: true, reason: t("ins.olderCommit", { sha: shortSha(c.commit) }), changed: [] } : undefined}
              onToggle={() =>
                setOpen((s) => {
                  const x = new Set(s);
                  x.has(c.id) ? x.delete(c.id) : x.add(c.id);
                  return x;
                })
              }
            />
          ))}
        </div>
        {sorted.length > 6 ? (
          <button type="button" className="sd-linkbtn" onClick={() => setAll((a) => !a)}>
            {all ? t("ins.showLess") : t("ins.andMore", { n: sorted.length - 6 })}
          </button>
        ) : null}
        <div className="sd-row-end sd-wrap">
          {todo.length ? (
            <button type="button" className={topic.insight.delivery ? "sd-btn" : "sd-btn sd-btn-primary"} title={t("ins.handHint")} onClick={() => project && void ask(project, { topic: topic.insight.topic, ask: "verify", ids: todo.map((c) => c.id), env, mr: props.mr })}>
              <MessageSquarePlus className="sd-icon" />
              {t("ins.askVerify", { n: todo.length })}
            </button>
          ) : null}
          <button type="button" className="sd-btn" onClick={() => void copy(reportMarkdown(topic.insight.topic, sorted, { heading: `### ${t("report.title")}: ${title} (${label})`, commit: head, env: env?.name, t }))}>
            <FileText className="sd-icon" />
            {t("ins.copyQc")}
          </button>
          <button type="button" className="sd-btn" onClick={() => void copy(checklist(topic.insight.topic, sorted, `### ${t("report.qcChecklist")}: ${title} (${label})`, t))}>
            <ListChecks className="sd-icon" />
            {t("ins.copyChecklistShort")}
          </button>
          <a className="sd-btn sd-btn-ghost" href={`#/insight?topic=${encodeURIComponent(topic.dir)}&tab=checks`}>
            <ExternalLink className="sd-icon" />
            {t("ins.openInInsight")}
          </a>
        </div>
        {topics.length > 1 ? <p className="sd-muted">{t("ins.alsoTopics", { topics: topics.slice(1).map(topicTitle).join(", ") })}</p> : null}
      </div>
    </section>
    </TranslateProvider>
  );
}

/**
 * The MR gate as one strip (P2i): OK / not OK and the counts; open it for each finding with its fix
 * and, for `diff.uncovered`, the files. No single topic → the reason, muted.
 */
function GateStrip({ g, onExport }: { g: GateResult | { error: string }; onExport: (() => void) | null }) {
  const t = useT();
  if ("error" in g) return <p className="sd-muted sd-gate-note">{t("gate.unavailable", { message: g.error })}</p>;
  if (g.topic === null) return <p className="sd-muted sd-gate-note">{t("gate.noTopic", { reason: g.reason })}</p>;
  const nv = g.violations.length;
  const nw = g.warnings.length;
  return (
    <details className={g.ok ? "sd-gate sd-gate-ok" : "sd-gate sd-gate-bad"}>
      <summary>
        <ChevronRight className="sd-icon sd-icon-xs sd-caret" />
        <span className={g.ok ? "sd-tag sd-tag-ok" : "sd-tag sd-tag-bad"}>
          {g.ok ? <CircleCheck className="sd-icon" /> : <CircleAlert className="sd-icon" />}
          {g.ok ? t("gate.ok") : t("gate.notOk")}
        </span>
        <span className="sd-gate-counts">
          <ShieldCheck className="sd-icon sd-icon-xs sd-muted" />
          {t("gate.counts", { v: nv, w: nw })}
          <span className="sd-muted"> · {t("gate.files", { n: g.changed })}{g.base ? ` · ${g.base}` : ""}</span>
        </span>
        {onExport ? (
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-gate-export"
            title={t("gate.exportHint")}
            onClick={(e) => {
              e.preventDefault();
              onExport();
            }}
          >
            <TableProperties className="sd-icon" />
            {t("gate.export")}
          </button>
        ) : null}
      </summary>
      {nv || nw ? (
        <ul className="sd-gate-list">
          {g.violations.map((x, i) => (
            <GateRow key={`v${i}`} x={x} kind="bad" />
          ))}
          {g.warnings.map((x, i) => (
            <GateRow key={`w${i}`} x={x} kind="warn" />
          ))}
        </ul>
      ) : (
        <p className="sd-muted sd-gate-note">{t("gate.clean", { pass: g.checks.pass })}</p>
      )}
    </details>
  );
}

function GateRow({ x, kind }: { x: GateIssue; kind: "bad" | "warn" }) {
  return (
    <li className={`sd-gate-row sd-gate-${kind}`}>
      <span className="sd-gate-rule sd-mono">{x.rule}</span>
      <span className="sd-gate-msg">
        {x.message}
        {x.ids.length ? <span className="sd-muted sd-mono"> ({x.ids.join(", ")})</span> : null}
      </span>
      {x.fix ? <span className="sd-hint sd-gate-fix">{x.fix}</span> : null}
      {x.files?.length ? (
        <ul className="sd-ins-cov-list">
          {x.files.map((f) => (
            <li key={f} className="sd-mono">
              {f}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
