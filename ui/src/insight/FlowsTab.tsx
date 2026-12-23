import type { Flow } from "@schema/Flow";
import { ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import { useHost } from "../host/context";
import { useT } from "../i18n";
import { DiagramCard } from "./Diagram";

const LABEL_LENGTH = 48;

/** Mermaid reads quotes and angle brackets as syntax; long text stays in the list beside it. */
const label = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  const short = line.length > LABEL_LENGTH ? `${line.slice(0, LABEL_LENGTH - 1)}…` : line;
  return short.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;");
};

/** The same steps as a picture: one box per step, the failing one outlined. */
export function flowSource(flow: Flow): string {
  return [
    "flowchart TD",
    ...flow.steps.map((s, i) => `  s${i}["${i + 1}. ${label(s.screen)}<br/>${label(s.action)}"]${s.broken ? ":::broken" : ""}`),
    ...flow.steps.slice(1).map((_, i) => `  s${i} --> s${i + 1}`),
    "  classDef broken stroke:#e5484d,stroke-width:3px",
  ].join("\n");
}

/** What happens on screen, step by step: the list to read and the picture to scan. */
export function FlowsTab({ flows }: { flows: Flow[] }) {
  return (
    <div className="sd-ins-pane">
      {flows.map((flow) => (
        <FlowCard key={`${flow.kind} ${flow.title}`} flow={flow} />
      ))}
    </div>
  );
}

function FlowCard({ flow }: { flow: Flow }) {
  const t = useT();
  const host = useHost();
  const [open, setOpen] = useState(true);
  // the diagram viewer reads files; a flow's diagram is made from its steps instead
  const source = useMemo(
    () => ({ file: async () => ({ path: "flow.mmd", kind: "mermaid", text: flowSource(flow) }) }),
    [flow],
  );
  const bad = flow.kind === "broken" || flow.kind === "error";
  return (
    <section className="sd-card sd-flow" aria-label={flow.title}>
      <h3 className="sd-flow-head">
        <span className={bad ? "sd-tag sd-tag-bad" : "sd-tag sd-tag-ok"}>{t(`ins.flow.${flow.kind}`)}</span>
        {flow.title}
      </h3>
      <div className="sd-flow-body">
        <ol className="sd-flow-steps">
          {flow.steps.map((s, i) => (
            <li key={i} className={s.broken ? "is-broken" : undefined}>
              <b>{s.screen}</b>
              <span>{s.action}</span>
              <span className="sd-muted">→ {s.result}</span>
              {s.broken ? <span className="sd-tag sd-tag-bad">{t("ins.flow.brokenStep")}</span> : null}
              {s.image ? (
                <button type="button" className="sd-ev sd-linkbtn" onClick={() => host.openUrl(s.image as string, true)}>
                  <ExternalLink className="sd-icon" />
                  {t("ins.flow.screenshot")}
                </button>
              ) : null}
            </li>
          ))}
        </ol>
        <div className="sd-flow-chart">
          <DiagramCard api={source} path="flow.mmd" title={t("ins.tab.map")} open={open} onToggle={() => setOpen((o) => !o)} stamp="" />
        </div>
      </div>
    </section>
  );
}
