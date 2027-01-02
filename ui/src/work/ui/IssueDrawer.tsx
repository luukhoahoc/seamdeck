import { CircleCheck, RotateCcw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useHost } from "../../host/context";
import { useT } from "../../i18n";
import { Markdown } from "../../kit/Markdown";
import { ChoiceMenu, useNotify } from "../../kit/overlay";
import { Avatar, IssueGlyph, Label } from "../../kit/visual";
import { columnMeta } from "../board";
import { ConflictError, type Edit, type IssueClient, type Thread, type Ticket } from "../issues";
import type { ReactionClient } from "../reactions";
import type { Upload } from "../upload";
import { ActivitySort, Composer, DrawerShell, Prop, Threads, errText, fullDate, shortDate, useActivityOrder } from "./drawer";
import { ReactCtx, ReactionBar, useReactions } from "./reactions";
import { type Load, PeopleField } from "../../kit/Combobox";
import type { CommentOps } from "../comments";
import { taskItems, toggleTask } from "../tasks";
import { CommentProvider, useComments } from "./comments";

interface Draft {
  title: string;
  body: string;
  /** Usernames, space separated (PeopleField). */
  assignees: string;
  labels: string[];
}
const draftOf = (x: Ticket): Draft => ({ title: x.title, body: x.body, labels: x.labels, assignees: x.assignees.join(" ") });
const words = (s: string) => [...new Set(s.split(/[\s,]+/).map((x) => x.replace(/^@/, "")).filter(Boolean))];

/**
 * One issue: read it, and with write on, edit title, labels and body, move it, close or reopen it
 * and comment. Every save re-reads first; a newer server copy wins and nothing is written (BR-W06).
 */
export function IssueDrawer(props: {
  ticket: Ticket;
  client: IssueClient;
  write: boolean;
  columns: string[];
  /** Label choices: those seen on the view's issues. */
  knownLabels: string[];
  canEditLabels: boolean;
  onChange: (t: Ticket) => void;
  onMove: (t: Ticket, column: string) => Promise<void>;
  onClose: () => void;
  /** Below the description: the Insight topics that name this issue (BR-N09). */
  extra?: (t: Ticket) => ReactNode;
  /** Above the description: what decides whether the item is finished. */
  facts?: ReactNode;
  /** P2j: the agent brief to ship this issue (insight.shipPrompt). */
  ship?: (t: Ticket) => Promise<string>;
  /** Shown as a disabled tooltip on Ship when no project is picked yet. */
  shipDisabledHint?: string;
  /** Emoji reactions on the issue and its comments. */
  reactions?: ReactionClient;
  /** What a reaction to the issue itself names (reactions.ts). */
  subject?: string;
  /** Images in comments; null with `noUpload`: the tracker has no upload API. */
  upload?: Upload;
  noUpload?: string;
  /** Comment actions (edit, delete, reply, copy link). */
  comments?: CommentOps;
  /** Assignee suggestions from the tracker. */
  people?: Load;
  peopleKey?: string;
}) {
  const t = useT();
  const host = useHost();
  const notify = useNotify();
  const { ticket, client, write } = props;
  const [draft, setDraft] = useState<Draft>(() => draftOf(ticket));
  const [base, setBase] = useState<Ticket>(ticket);
  const [mode, setMode] = useState<"preview" | "write">("preview");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<Ticket | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(client.hasNotes);
  const [order, setOrder] = useActivityOrder();

  // Another ticket opened in the same drawer: start over from it.
  useEffect(() => {
    setBase(ticket);
    setDraft(draftOf(ticket));
    setConflict(null);
    setMode("preview");
  }, [ticket.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadNotes = useCallback(() => {
    if (!client.hasNotes) return;
    setLoadingNotes(true);
    client
      .notes(ticket)
      .then(setThreads, () => setThreads([]))
      .finally(() => setLoadingNotes(false));
  }, [client, ticket.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(loadNotes, [loadNotes]);

  const reacts = useReactions(props.reactions ?? null, [props.subject, ...threads.flatMap((th) => th.notes.map((n) => n.subject))], write);

  const assigneesChanged = words(draft.assignees).join(" ") !== words(base.assignees.join(" ")).join(" ");
  const dirty = draft.title !== base.title || draft.body !== base.body || draft.labels.join("\n") !== base.labels.join("\n") || assigneesChanged;
  const commentState = useComments(props.comments ?? null, { kind: "issue", id: base.id, url: base.url }, write, loadNotes, props.upload, props.noUpload);
  const tasks = useMemo(() => taskItems(base.body), [base.body]);
  const meta = columnMeta(base.column);

  const apply = async (edit: Edit) => {
    setBusy(true);
    try {
      let saved = await client.save(base, edit);
      if (assigneesChanged && client.canAssign) saved = await client.assign(saved, words(draft.assignees));
      setBase(saved);
      setDraft(draftOf(saved));
      setConflict(null);
      props.onChange(saved);
      notify(t("drawer.saved"));
    } catch (e) {
      if (e instanceof ConflictError) setConflict(e.latest);
      else notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const edit: Edit = {};
    if (draft.title !== base.title) edit.title = draft.title;
    if (draft.body !== base.body) edit.body = draft.body;
    if (draft.labels.join("\n") !== base.labels.join("\n")) edit.labels = draft.labels;
    return apply(edit);
  };

  /** Tick a task in the description: re-read, flip that line only, save. */
  const tick = async (i: number, checked: boolean) => {
    setBusy(true);
    try {
      const fresh = (await client.get(base.id)) ?? base;
      const body = toggleTask(fresh.body, i, checked, tasks[i]?.text);
      if (body == null) {
        setBase(fresh);
        setDraft(draftOf(fresh));
        notify(t("task.changed"), "error");
        return;
      }
      const saved = await client.save(fresh, { body });
      setBase(saved);
      setDraft(draftOf(saved));
      props.onChange(saved);
    } catch (e) {
      if (e instanceof ConflictError) setConflict(e.latest);
      else notify(t("drawer.failed", { message: errText(e) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const loadLatest = () => {
    if (!conflict) return;
    setBase(conflict);
    setDraft(draftOf(conflict));
    props.onChange(conflict);
    setConflict(null);
  };

  // Ctrl+S saves while the drawer is open.
  useEffect(() => {
    if (!write) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (dirty && !busy) void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const labelChoices = useMemo(
    () =>
      [...new Set([...props.knownLabels, ...draft.labels])]
        .filter((l) => !draft.labels.includes(l) && !props.columns.includes(l))
        .sort()
        .map((l) => ({ value: l, label: l })),
    [props.knownLabels, props.columns, draft.labels],
  );

  const foot = write ? (
    <>
      <button
        type="button"
        className="sd-btn"
        disabled={busy}
        onClick={() => void apply({ state: base.state === "closed" ? "open" : "closed" })}
      >
        {base.state === "closed" ? <RotateCcw className="sd-icon" /> : <CircleCheck className="sd-icon sd-tone-merged" />}
        {base.state === "closed" ? t("drawer.reopen") : t("drawer.closeIssue")}
      </button>
      <span className="sd-toolbar-gap" />
      {dirty ? <span className="sd-muted">{t("common.unsaved")}</span> : null}
      <button type="button" className="sd-btn" disabled={!dirty || busy} onClick={() => setDraft(draftOf(base))}>
        {t("common.revert")}
      </button>
      <button type="button" className="sd-btn sd-btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
        {t("common.save")} <span className="sd-kbd">Ctrl S</span>
      </button>
    </>
  ) : undefined;

  return (
    <CommentProvider value={commentState}>
    <ReactCtx.Provider value={reacts}>
    <DrawerShell label={base.key} item={base} onClose={props.onClose} foot={foot} ship={props.ship ? () => props.ship!(props.ticket) : undefined} shipDisabledHint={props.shipDisabledHint}>
      {conflict ? (
        <div className="sd-notice sd-notice-warn sd-notice-row" role="alert">
          <p>{t("drawer.conflict")}</p>
          <button type="button" className="sd-btn" onClick={loadLatest}>
            {t("drawer.loadLatest")}
          </button>
        </div>
      ) : null}
      <textarea
        className="sd-title-input"
        rows={1}
        aria-label={t("conn.name")}
        value={draft.title}
        readOnly={!write}
        onChange={(e) => setDraft({ ...draft, title: e.target.value.replace(/\n/g, " ") })}
      />
      <dl className="sd-props">
        <Prop label={t("drawer.status")}>
          {write && props.columns.length > 1 ? (
            <ChoiceMenu
              triggerClass="sd-btn sd-btn-ghost"
              triggerLabel={t("drawer.status")}
              trigger={
                <>
                  <IssueGlyph tone={meta.tone} />
                  {meta.label}
                </>
              }
              choices={props.columns.map((c) => {
                const m = columnMeta(c);
                return { value: c, label: m.label, icon: <IssueGlyph tone={m.tone} /> };
              })}
              selected={base.column}
              searchPlaceholder={t("filter.find")}
              emptyText={t("filter.none")}
              onPick={(c) => {
                if (c !== base.column) void props.onMove(base, c);
              }}
            />
          ) : (
            <>
              <IssueGlyph tone={meta.tone} />
              {meta.label}
            </>
          )}
        </Prop>
        <Prop label={t("drawer.assignees")}>
          {write && client.canAssign && props.people !== undefined ? (
            <PeopleField label={t("drawer.assignees")} value={draft.assignees} onChange={(assignees) => setDraft({ ...draft, assignees })} load={props.people} loadKey={props.peopleKey ?? ""} />
          ) : (
            <>
          {base.assignees.length ? (
            base.assignees.map((a) => (
              <span key={a} className="sd-inline">
                <Avatar name={a} />
                {a}
              </span>
            ))
          ) : (
            <span className="sd-muted">{t("drawer.none")}</span>
          )}
            </>
          )}
        </Prop>
        <Prop label={t("drawer.labels")}>
          {draft.labels.filter((l) => !props.columns.includes(l)).map((l) => (
            <Label
              key={l}
              name={l}
              removeLabel={t("common.remove")}
              {...(write && props.canEditLabels ? { onRemove: () => setDraft({ ...draft, labels: draft.labels.filter((x) => x !== l) }) } : {})}
            />
          ))}
          {write && props.canEditLabels ? (
            <ChoiceMenu
              triggerClass="sd-chip"
              triggerLabel={t("drawer.addLabel")}
              trigger={<span className="sd-chip-text">+ {t("drawer.addLabel")}</span>}
              choices={labelChoices}
              selected={null}
              searchPlaceholder={t("filter.find")}
              emptyText={t("filter.none")}
              onPick={(l) => setDraft({ ...draft, labels: [...draft.labels, l] })}
            />
          ) : draft.labels.length ? null : (
            <span className="sd-muted">{t("drawer.none")}</span>
          )}
        </Prop>
        {base.author ? (
          <Prop label={t("drawer.author")}>
            <span className="sd-inline">
              <Avatar name={base.author} />
              {base.author}
            </span>
          </Prop>
        ) : null}
        {base.dueDate ? <Prop label={t("drawer.due")}>{shortDate(base.dueDate)}</Prop> : null}
        <Prop label={t("drawer.updated")}>
          <span title={fullDate(base.updatedAt)}>{fullDate(base.updatedAt)}</span>
        </Prop>
      </dl>

      {props.facts}

      <section className="sd-section">
        <div className="sd-section-head">
          <span>{t("drawer.description")}</span>
          {write ? (
            <div className="sd-seg" role="group" aria-label={t("drawer.description")}>
              <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
                {t("drawer.preview")}
              </button>
              <button type="button" aria-pressed={mode === "write"} onClick={() => setMode("write")}>
                {t("drawer.write")}
              </button>
            </div>
          ) : null}
        </div>
        {mode === "write" && write ? (
          <textarea
            className="sd-textarea"
            aria-label={t("drawer.description")}
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
        ) : draft.body.trim() ? (
          <Markdown
            text={draft.body}
            base={base.url}
            onLink={(u) => host.openUrl(u, true)}
            {...(write && !busy && draft.body === base.body && tasks.length ? { onTask: (i: number, c: boolean) => void tick(i, c), taskCount: tasks.length } : {})}
          />
        ) : (
          <p className="sd-muted">{t("drawer.noDescription")}</p>
        )}
        <ReactionBar subject={props.subject} />
      </section>

      {props.extra ? props.extra(ticket) : null}

      {client.hasNotes || write ? (
        <section className="sd-section">
          <div className="sd-section-head">
            <span>{t("drawer.activity")}</span>
            {threads.length > 1 ? <ActivitySort order={order} onChange={setOrder} /> : null}
          </div>
          {client.hasNotes ? <Threads threads={threads} loading={loadingNotes} base={base.url} order={order} /> : null}
          {write ? (
            <Composer
              upload={props.upload}
              noUpload={props.noUpload}
              onPost={async (body) => {
                try {
                  await client.comment(base, body);
                  notify(t("drawer.commented"));
                  loadNotes();
                } catch (e) {
                  notify(t("drawer.failed", { message: errText(e) }), "error");
                  throw e;
                }
              }}
            />
          ) : null}
        </section>
      ) : null}
      {!write ? <p className="sd-hint">{t("drawer.readOnly")}</p> : null}
    </DrawerShell>
    </ReactCtx.Provider>
    </CommentProvider>
  );
}
