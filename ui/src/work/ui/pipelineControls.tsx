import { Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useT } from "../../i18n";
import { Confirm, useNotify } from "../../kit/overlay";
import type { Pipeline, PipelineControl, Variable } from "../review";
import { errText } from "./drawer";

/** "group/app" from a pipeline or merge request web address. */
export const projectOf = (url: string): string => {
  try {
    return new URL(url).pathname.split("/-/")[0]?.slice(1) ?? "";
  } catch {
    return "";
  }
};

/** One `KEY=value` per line; `null` when a line is not one. */
export function parseVariables(text: string): Variable[] | null {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const found = lines.map((line) => /^([A-Za-z_]\w*)=(.*)$/.exec(line));
  if (found.some((match) => !match)) return null;
  return found.map((match) => ({ key: match![1]!, value: match![2]! }));
}

export interface CiRequest {
  title: string;
  confirm: string;
  /** What it runs on, shown before the user agrees: project, ref, job. */
  target: Array<[string, string]>;
  danger?: boolean;
  run(): Promise<void>;
}

/** Every start or stop of CI asks first and names exactly what it touches. */
export function useConfirmedCi(): [(request: CiRequest) => void, ReactNode] {
  const t = useT();
  const notify = useNotify();
  const [request, setRequest] = useState<CiRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!request) return;
    setBusy(true);
    try {
      await request.run();
    } catch (e) {
      notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
      setRequest(null);
    }
  };
  // mounted only while asking, so a closed dialog does not sit beside the drawer's others
  const dialog = request ? (
    <Confirm
      open
      title={request.title}
      confirmLabel={request.confirm}
      cancelLabel={t("common.cancel")}
      kind={request.danger ? "danger" : "primary"}
      busy={busy}
      onConfirm={() => void run()}
      onCancel={() => setRequest(null)}
    >
      <dl className="sd-kvs">
        {request.target.map(([label, value]) => (
          <div key={label} className="sd-kv-row">
            <dt>{label}</dt>
            <dd className="sd-mono">{value}</dd>
          </div>
        ))}
      </dl>
    </Confirm>
  ) : null;
  return [setRequest, dialog];
}

/** Start a new pipeline on a branch or tag, with optional variables. */
export function RunPipeline(props: {
  control: PipelineControl;
  project: string;
  initialRef: string;
  refs: string[];
  onStarted: (p: Pipeline) => void;
}) {
  const t = useT();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const variables = parseVariables(text);

  const start = async () => {
    if (!variables) return;
    setBusy(true);
    try {
      const pipeline = await props.control.run(ref.trim(), variables);
      notify(t("pipe.started", { key: pipeline.key }));
      setOpen(false);
      props.onStarted(pipeline);
    } catch (e) {
      notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="sd-btn"
        title={t("pipe.run")}
        aria-label={t("pipe.run")}
        onClick={() => (setRef(props.initialRef), setText(""), setOpen(true))}
      >
        <Play className="sd-icon" />
        <span className="sd-hide-narrow">{t("pipe.run")}</span>
      </button>
      {open ? (
        <Confirm
          open
          title={t("pipe.run")}
          confirmLabel={t("pipe.run")}
          cancelLabel={t("common.cancel")}
          busy={busy}
          disabled={!ref.trim() || !variables}
          onConfirm={() => void start()}
          onCancel={() => setOpen(false)}
        >
          <p className="sd-muted">
            {t("pipe.project")} <span className="sd-mono">{props.project}</span>
          </p>
          <label className="sd-run-field">
            <span>{t("pipe.ref")}</span>
            <input className="sd-input" list="sd-run-refs" value={ref} onChange={(e) => setRef(e.target.value)} />
            <datalist id="sd-run-refs">
              {props.refs.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </label>
          <label className="sd-run-field">
            <span>{t("pipe.variables")}</span>
            <textarea className="sd-input sd-mono" rows={3} placeholder="KEY=value" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {variables ? null : <p className="sd-tone-bad">{t("pipe.variablesBad")}</p>}
        </Confirm>
      ) : null}
    </>
  );
}
