import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { ComboField, type Load, PeopleField } from "../../kit/Combobox";
import { TextField, Toggle } from "../../kit/kit";
import { ChoiceMenu, useNotify } from "../../kit/overlay";
import { Label } from "../../kit/visual";
import { type Mr, MrConflict, type MrEdit, type ReviewClient, undraft } from "../review";
import { errText } from "./drawer";

type Raw = Record<string, any>; // tracker JSON

const words = (s: string) => [...new Set(s.split(/[\s,]+/).map((x) => x.replace(/^@/, "")).filter(Boolean))];
export const assigneesOf = (m: Mr): string[] => ((m.raw?.assignees as Raw[] | undefined) ?? []).map((a) => String(a.username ?? a.login ?? "")).filter(Boolean);

/**
 * Edit a merge/pull request in place: title, draft, target branch, labels, assignees, reviewers
 * and description. Saving re-reads first; a newer server copy is shown and nothing is written.
 */
export function MrEditor(props: {
  mr: Mr;
  client: ReviewClient;
  people: Load;
  peopleKey: string;
  labels: string[];
  onSaved: (m: Mr) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  const { mr, client } = props;
  const start = useMemo(
    () => ({ title: undraft(mr.title), draft: mr.draft, target: mr.target, labels: mr.labels, assignees: assigneesOf(mr).join(" "), reviewers: mr.reviewers.join(" "), body: mr.body }),
    [mr],
  );
  const [d, setD] = useState(start);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<Mr | null>(null);
  // The edit button sits in the drawer header, so the body may be scrolled away from the form.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // A block body: newer browsers return a Promise here, which React would call as the cleanup.
    form.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const edit: MrEdit = {};
  if (d.title.trim() !== start.title) edit.title = d.title.trim();
  if (d.draft !== start.draft) edit.draft = d.draft;
  if (d.target.trim() && d.target.trim() !== start.target) edit.target = d.target.trim();
  if (d.labels.join("\n") !== start.labels.join("\n")) edit.labels = d.labels;
  if (words(d.assignees).join(" ") !== words(start.assignees).join(" ")) edit.assignees = words(d.assignees);
  if (words(d.reviewers).join(" ") !== words(start.reviewers).join(" ")) edit.reviewers = words(d.reviewers);
  if (d.body !== start.body) edit.body = d.body;
  const dirty = Object.keys(edit).length > 0;

  const branches: Load = (q) => client.branches(mr, q).then((names) => names.map((n) => ({ value: n, label: n })));
  const labelChoices = props.labels.filter((l) => !d.labels.includes(l)).map((l) => ({ value: l, label: l }));

  const save = async () => {
    if (!dirty || !d.title.trim()) return;
    setBusy(true);
    try {
      const saved = await client.update(mr, edit);
      notify(t("drawer.saved"));
      props.onSaved(saved);
    } catch (e) {
      if (e instanceof MrConflict) setConflict(e.latest);
      else notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      className="sd-mr-edit"
      aria-label={t("mr.edit")}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        } else if (e.key === "Escape") {
          e.stopPropagation();
          props.onCancel();
        }
      }}
    >
      {conflict ? (
        <div className="sd-notice sd-notice-warn sd-notice-row" role="alert">
          <p>{t("drawer.conflict")}</p>
          <button
            type="button"
            className="sd-btn"
            onClick={() => {
              setConflict(null);
              props.onSaved(conflict);
            }}
          >
            {t("drawer.loadLatest")}
          </button>
        </div>
      ) : null}
      <TextField label={t("mr.field.title")} value={d.title} onChange={(title) => setD({ ...d, title })} autoFocus />
      <div className="sd-inline-toggle">
        <Toggle label={t("mr.field.draft")} checked={d.draft} onChange={(draft) => setD({ ...d, draft })} />
        <span>{t("mr.field.draft")}</span>
      </div>
      <ComboField label={t("mr.field.target")} value={d.target} onChange={(target) => setD({ ...d, target })} load={branches} loadKey={mr.id} mono />
      <div className="sd-field">
        <span className="sd-field-label">{t("drawer.labels")}</span>
        <div className="sd-chips">
          {d.labels.map((l) => (
            <Label key={l} name={l} removeLabel={t("common.remove")} onRemove={() => setD({ ...d, labels: d.labels.filter((x) => x !== l) })} />
          ))}
          <ChoiceMenu
            triggerClass="sd-chip"
            triggerLabel={t("drawer.addLabel")}
            trigger={<span className="sd-chip-text">+ {t("drawer.addLabel")}</span>}
            choices={labelChoices}
            selected={null}
            searchPlaceholder={t("filter.find")}
            emptyText={t("filter.none")}
            onPick={(l) => setD({ ...d, labels: [...d.labels, l] })}
          />
        </div>
      </div>
      <PeopleField label={t("drawer.assignees")} value={d.assignees} onChange={(assignees) => setD({ ...d, assignees })} load={props.people} loadKey={props.peopleKey} />
      <PeopleField label={t("mr.reviewers")} value={d.reviewers} onChange={(reviewers) => setD({ ...d, reviewers })} load={props.people} loadKey={props.peopleKey} />
      <div className="sd-field">
        <span className="sd-field-label">{t("drawer.description")}</span>
        <textarea className="sd-textarea sd-mr-body" aria-label={t("drawer.description")} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} />
      </div>
      <div className="sd-row-end">
        <button type="button" className="sd-btn sd-btn-ghost" onClick={props.onCancel}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="sd-btn sd-btn-primary" disabled={!dirty || busy || !d.title.trim() || !!conflict}>
          {t("common.save")} <span className="sd-kbd">Ctrl S</span>
        </button>
      </div>
    </form>
  );
}
