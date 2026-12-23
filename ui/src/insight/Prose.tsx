import type { Affect } from "@schema/Affect";
import { useT } from "../i18n";

/** Line 1 of a long field is the question or the conclusion; the rest opens on demand. */
export function leadLines(text: string): [string, string] {
  const [first = "", ...rest] = text.trim().split(/\r?\n/);
  return [first, rest.join("\n").trim()];
}

export function More({ text }: { text: string }) {
  const t = useT();
  return text ? (
    <details className="sd-more">
      <summary>{t("ins.details")}</summary>
      <p className="sd-prewrap">{text}</p>
    </details>
  ) : null;
}

const AFFECT_TONE: Record<Affect["status"], string> = {
  synced: "sd-tag sd-tag-ok",
  todo: "sd-tag sd-tag-warn",
  not_affected: "sd-tag",
};

/** The other places a decision touches: what is in sync, what is left, what was ruled out. */
export function Affects({ items }: { items: Affect[] }) {
  const t = useT();
  if (!items.length) return <span className="sd-hint">{t("ins.affectsNone")}</span>;
  const todo = items.filter((a) => a.status === "todo").length;
  return (
    <details className="sd-more" open={todo > 0}>
      <summary>
        {t("ins.affects", { n: items.length })}
        {todo ? <span className="sd-tone-warn"> · {t("ins.affectsTodo", { n: todo })}</span> : null}
      </summary>
      <ul className="sd-affects">
        {items.map((a) => (
          <li key={a.place}>
            <span className={AFFECT_TONE[a.status]}>{t(`ins.affect.${a.status}`)}</span>
            <span>{a.place}</span>
            <span className="sd-muted">{a.check ?? a.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
