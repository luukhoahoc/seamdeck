import { ShieldCheck } from "lucide-react";
import { useT } from "../i18n";
import type { TopicSummary } from "./overview";
import { refKey } from "./model";

/** The list/board chip of a topic (wireframes): proven / total, toned by the worst thing in it. */
export function ProofChip({ s }: { s: TopicSummary }) {
  const t = useT();
  const { pass, total } = s.counts;
  const tone = s.fail
    ? "bad"
    : s.recheck || s.blockers
      ? "warn"
      : total && pass === total
        ? "ok"
        : "idle";
  const title =
    t("ins.chip.title", { topic: s.id, pass, total }) +
    (s.recheck ? ` · ${t("ins.chip.recheck", { n: s.recheck })}` : "");
  return (
    <span
      className={`sd-proof sd-proof-${tone}`}
      title={title}
      aria-label={title}
    >
      <ShieldCheck className="sd-icon" />
      {pass}/{total}
    </span>
  );
}

/** Topic summaries by ref, for chips on rows and cards; the worst topic wins a shared ref. */
export function proofIndex(
  topics: TopicSummary[] | undefined,
): Map<string, TopicSummary> {
  const m = new Map<string, TopicSummary>();
  for (const s of topics ?? [])
    for (const r of s.refs) if (!m.has(refKey(r))) m.set(refKey(r), s);
  return m;
}
