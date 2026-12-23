import type { ApprovalGate } from "@schema/ApprovalGate";
import type { Insight } from "@schema/Insight";
import { Check, ExternalLink, MessageSquarePlus, UserCheck } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useHost } from "../host/context";
import { INTL, useT } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { Confirm, useNotify } from "../kit/overlay";
import { CheckGlyph } from "./InsightPage";
import { useAsk } from "./ask";
import { type FlowState, type FlowStep, type InsightApi, type TopicFile, count, live, shortSha, shown } from "./model";

/** An approval belongs to the step it closes, so a person reads seven steps, not eleven. */
const GROUPS: Array<[MessageKey, FlowStep[]]> = [
  ["flow.g.spec", ["spec", "approve_direction"]],
  ["flow.g.plan", ["plan", "approve_plan"]],
  ["flow.g.proof", ["proof", "approve_proof"]],
  ["flow.g.build", ["build"]],
  ["flow.g.verify", ["verify"]],
  ["flow.g.review", ["review", "approve_final"]],
  ["flow.g.release", ["release"]],
];

/** What the dialog shows and what the approval will be tied to. */
interface Asked {
  gate: ApprovalGate;
  subject: string;
  insight: Insight;
}

/**
 * Where a topic is in its project flow, whose turn it is, and the one thing to do next (AC-8).
 * Topic page, issue drawer and MR drawer all show this same strip. Nothing here runs an agent.
 */
export function FlowStrip(props: { api: InsightApi; project: string; topic: TopicFile; stamp?: string; onChanged?: () => void }) {
  const t = useT();
  const ask = useAsk();
  const notify = useNotify();
  const { api, topic, project } = props;
  const ins = topic.insight;
  const used = !!ins.delivery;
  const [flow, setFlow] = useState<FlowState | { error: string } | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  /** Only the newest answer counts: a slow older read must not undo what an approval just showed. */
  const newest = useRef(0);

  const load = async (): Promise<FlowState | null> => {
    const g = await api.gate({ topic: topic.dir });
    return (g.topic !== null && g.flow) || null;
  };
  useEffect(() => {
    if (!used) return;
    const n = ++newest.current;
    const show = (f: FlowState | { error: string } | null) => {
      if (n === newest.current) setFlow(f);
    };
    load().then(show, (e: Error) => show({ error: e?.message ?? String(e) }));
    return () => {
      newest.current++;
    };
  }, [api, topic.dir, used, props.stamp, again]); // eslint-disable-line react-hooks/exhaustive-deps
  // A commit moves the flow without touching the topic file, so look again when the person returns.
  useEffect(() => {
    const look = () => setAgain((x) => x + 1);
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  if (!used || !flow) return null;
  if ("error" in flow)
    return (
      <p className="sd-muted sd-flow-note">
        {t("flow.unavailable", { message: flow.error })}{" "}
        <button type="button" className="sd-linkbtn" onClick={() => setAgain((x) => x + 1)}>
          {t("common.retry")}
        </button>
      </p>
    );

  const fail = (e: unknown) => notify(e instanceof Error ? e.message : String(e), "error");
  // The state first, then the topic: when an agent writes in between, the older subject no longer
  // matches and core refuses it, so nobody approves something they were not shown.
  const review = async () => {
    setBusy(true);
    try {
      newest.current++;
      const f = await load();
      const fresh = (await api.read()).topics.find((x) => x.dir === topic.dir);
      setFlow(f);
      if (f?.gate && f.subject && fresh) setAsked({ gate: f.gate, subject: f.subject, insight: fresh.insight });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const approve = async (a: Asked) => {
    setBusy(true);
    try {
      const { flow: next } = await api.approve(ins.topic, a.gate, a.subject);
      newest.current++;
      setFlow(next);
      notify(t("flow.approved"));
      props.onChanged?.();
    } catch (e) {
      fail(e);
      setAgain((x) => x + 1);
    } finally {
      setAsked(null);
      setBusy(false);
    }
  };

  const groups = GROUPS.flatMap(([label, ids]) => {
    const own = flow.steps.filter((s) => ids.includes(s.id));
    if (!own.length) return [];
    const status = own.some((s) => s.status === "current") ? "current" : own.every((s) => s.status === "done") ? "done" : "todo";
    return [{ label, status } as const];
  });
  const more = flow.missing.length - 2;
  const log = ins.delivery?.approvals ?? [];
  return (
    <section className="sd-flow" aria-label={t("flow.title")}>
      <ol className="sd-flow-steps">
        {groups.map((g, i) => (
          <li key={g.label} className={`is-${g.status}`} aria-current={g.status === "current" ? "step" : undefined}>
            <i aria-hidden="true">{g.status === "done" ? <Check className="sd-icon" /> : i + 1}</i>
            {t(g.label)}
            {g.status === "done" ? <span className="sd-visually-hidden">{t("flow.done")}</span> : null}
          </li>
        ))}
      </ol>
      <div className="sd-flow-next">
        <div className="sd-flow-say" role="status">
          <b>{t(`flow.now.${flow.step}`)}</b>
          {flow.turn !== "human" && flow.missing.length ? (
            <ul>
              {flow.missing.slice(0, 2).map((m) => (
                <li key={`${m.rule}${m.message}`}>{m.message}</li>
              ))}
              {more > 0 ? <li>{t("flow.more", { n: more })}</li> : null}
            </ul>
          ) : null}
        </div>
        <div className="sd-flow-act">
          {flow.turn === "human" ? (
            <>
              <button type="button" className="sd-btn sd-btn-primary" disabled={busy} onClick={() => void review()}>
                <UserCheck className="sd-icon" />
                {t("flow.review")}
              </button>
              <button type="button" className="sd-btn" title={t("ins.handHint")} onClick={() => void ask(project, { topic: ins.topic, ask: "mention" })}>
                {t("flow.changes")}
              </button>
            </>
          ) : flow.turn === "nobody" ? null : (
            <button type="button" className="sd-btn sd-btn-primary" title={t("ins.handHint")} onClick={() => void ask(project, { topic: ins.topic, ask: "step" })}>
              <MessageSquarePlus className="sd-icon" />
              {t(flow.turn === "other_agent" ? "flow.handReview" : "flow.hand")}
            </button>
          )}
        </div>
      </div>
      <details className="sd-flow-log">
        <summary>{t("flow.log", { level: t(`flow.level.${flow.level}`), n: log.length })}</summary>
        <p>{flow.reason}</p>
        <ul>
          {log.map((a) => (
            <li key={`${a.gate}${a.at}`}>
              {t(`flow.gate.${a.gate}`)} · {t(`flow.via.${a.via}`)} · <When at={a.at} />
              {a.quote ? <q>{a.quote}</q> : null}
            </li>
          ))}
        </ul>
      </details>
      <Confirm
        open={!!asked}
        title={asked ? t(`flow.ask.${asked.gate}`) : ""}
        confirmLabel={t("flow.approve")}
        cancelLabel={t("common.cancel")}
        busy={busy}
        onCancel={() => setAsked(null)}
        onConfirm={() => asked && void approve(asked)}
      >
        {asked ? <Subject a={asked} /> : null}
      </Confirm>
    </section>
  );
}

function When({ at }: { at: string }) {
  const t = useT();
  const d = new Date(at);
  return <time dateTime={at}>{Number.isNaN(d.getTime()) ? at : d.toLocaleString(INTL[t.locale], { dateStyle: "medium", timeStyle: "short" })}</time>;
}

/** Exactly what the approval covers, read from the same file the approval is written to. */
function Subject({ a }: { a: Asked }) {
  const t = useT();
  const host = useHost();
  const ins = a.insight;
  const checks = live(ins);
  const d = ins.delivery;
  const block = (title: string, rows?: ReactNode[]) =>
    rows?.length ? (
      <>
        <h3>{title}</h3>
        <ul>{rows}</ul>
      </>
    ) : null;
  const text = (xs?: string[]) => xs?.map((x) => <li key={x}>{x}</li>);
  const links = (xs: string[]) =>
    xs.map((x) => (
      <button key={x} type="button" className="sd-linkbtn" onClick={() => host.openUrl(x, true)}>
        <ExternalLink className="sd-icon sd-icon-xs" />
        {x.replace(/^https?:\/\//, "")}
      </button>
    ));
  const row = (c: (typeof checks)[number], proof: boolean) => (
    <li key={c.id}>
      {proof ? <CheckGlyph s={shown(c)} label={t(`ins.st.${shown(c)}`)} /> : null} <code>{c.id}</code> {c.text}
      {proof ? links(c.evidence) : null}
    </li>
  );
  const n = count(checks);
  return (
    <div className="sd-flow-subject">
      {a.gate === "direction" ? (
        <>
          <p>{ins.brief.goal}</p>
          {block(t("ins.inScope"), text(ins.brief.in_scope))}
          {block(t("ins.outScope"), text(ins.brief.out_of_scope))}
          {block(t("ins.tab.checks"), checks.map((c) => row(c, false)))}
        </>
      ) : a.gate === "plan" ? (
        <>
          <p>{d?.plan?.summary}</p>
          {block(t("flow.tasks"), d?.plan?.tasks.map((x) => (
            <li key={x.id}>
              <code>{x.id}</code> {x.text} <span className="sd-muted">{x.checks.join(", ")}</span>
            </li>
          )))}
          {block(t("flow.g.proof"), checks.filter((c) => d?.plan?.riskiest.includes(c.id)).map((c) => row(c, false)))}
        </>
      ) : a.gate === "proof" ? (
        block(t("flow.g.proof"), checks.filter((c) => d?.plan?.riskiest.includes(c.id)).map((c) => row(c, true)))
      ) : (
        <>
          <p>
            <code>{shortSha(a.subject)}</code> · {t("ins.statsChecks", { pass: n.pass, fail: n.fail, nv: n.not_verified })}
          </p>
          {d?.review ? (
            <>
              <p>{t("flow.reviewed", { who: d.review.by.name ?? d.review.by.harness ?? "agent", sha: shortSha(d.review.commit) })}</p>
              {links(d.review.evidence)}
            </>
          ) : null}
          {block(t("ins.tab.checks"), checks.map((c) => row(c, true)))}
        </>
      )}
    </div>
  );
}
