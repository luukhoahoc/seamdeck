import { Check, CheckCircle2, CircleDot, Link2, Pencil, Reply, Trash2 } from "lucide-react";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useState } from "react";
import { useT } from "../../i18n";
import { Markdown } from "../../kit/Markdown";
import { Confirm, useNotify } from "../../kit/overlay";
import { copyThen } from "../../host/clipboard";
import { useHost } from "../../host/context";
import type { CommentOps, Item } from "../comments";
import type { Note, Thread } from "../issues";
import { taskItems, toggleTask } from "../tasks";
import type { Upload } from "../upload";
import { Composer } from "./drawer";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Comments of one drawer: who you are, what the tracker allows, and a reload after each write. */
export interface CommentState {
  ops: CommentOps;
  item: Item;
  me: string;
  write: boolean;
  reload: () => void;
  upload?: Upload;
  noUpload?: string;
}

export const CommentCtx = createContext<CommentState | null>(null);

export function useComments(
  ops: CommentOps | null,
  item: Item,
  write: boolean,
  reload: () => void,
  upload?: Upload,
  noUpload?: string,
): CommentState | null {
  const [me, setMe] = useState("");
  useEffect(() => {
    if (!ops) return;
    let live = true;
    ops.me().then(
      (m) => live && setMe(m),
      () => undefined, // unknown: nothing counts as yours, edit and delete stay hidden
    );
    return () => {
      live = false;
    };
  }, [ops]);
  if (!ops) return null;
  return { ops, item, me, write, reload, upload, noUpload };
}

/** Which note is being edited / which thread has its reply box open (one at a time per drawer). */
const EditCtx = createContext<{ editing: string | null; setEditing: (k: string | null) => void }>({ editing: null, setEditing: () => undefined });

export function CommentProvider({ value, children }: { value: CommentState | null; children: ReactNode }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <CommentCtx.Provider value={value}>
      <EditCtx.Provider value={{ editing, setEditing }}>{children}</EditCtx.Provider>
    </CommentCtx.Provider>
  );
}

function useRun() {
  const t = useT();
  const notify = useNotify();
  const ctx = useContext(CommentCtx);
  return useCallback(
    async (work: () => Promise<void>, done: string) => {
      try {
        await work();
        notify(done);
        ctx?.reload();
        return true;
      } catch (e) {
        notify(t("drawer.failed", { message: errText(e) }), "error");
        return false;
      }
    },
    [ctx, notify, t],
  );
}

/** Copy link, edit, delete: in the note's header. */
export function NoteActions({ th, n }: { th: Thread; n: Note }) {
  const t = useT();
  const notify = useNotify();
  const ctx = useContext(CommentCtx);
  const { setEditing } = useContext(EditCtx);
  const run = useRun();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!ctx) return null;
  if (n.kind === "system") return null; // an event, not something you edit, delete or link to
  const link = ctx.ops.link(ctx.item, n);
  const mine = ctx.write && ctx.ops.mine(n, ctx.me);
  const canEdit = mine && ctx.ops.canEdit(n);
  const canDelete = mine && ctx.ops.canDelete(n);
  if (!link && !canEdit && !canDelete) return null;
  return (
    <span className="sd-note-actions">
      {link ? (
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon sd-note-act"
          aria-label={t("note.copyLink")}
          title={t("note.copyLink")}
          onClick={() => void copyThen(link, () => notify(t("note.linkCopied")), (message) => notify(t("drawer.failed", { message }), "error"))}
        >
          <Link2 size={14} aria-hidden />
        </button>
      ) : null}
      {canEdit ? (
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon sd-note-act" aria-label={t("note.edit")} title={t("note.edit")} onClick={() => setEditing(`n:${n.id}`)}>
          <Pencil size={14} aria-hidden />
        </button>
      ) : null}
      {canDelete ? (
        <>
          <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon sd-note-act sd-note-del" aria-label={t("note.delete")} title={t("note.delete")} onClick={() => setAsking(true)}>
            <Trash2 size={14} aria-hidden />
          </button>
          <Confirm
            open={asking}
            title={t("note.deleteTitle")}
            confirmLabel={t("note.delete")}
            cancelLabel={t("common.cancel")}
            kind="danger"
            busy={busy}
            onCancel={() => setAsking(false)}
            onConfirm={async () => {
              setBusy(true);
              await run(() => ctx.ops.remove(ctx.item, th, n), t("note.deleted"));
              setBusy(false);
              setAsking(false);
            }}
          >
            <p>{t("note.deleteBody")}</p>
          </Confirm>
        </>
      ) : null}
    </span>
  );
}

/**
 * The note's text: the edit box while editing; else Markdown whose task checkboxes tick when the
 * note is yours (the tracker only lets its author, or a maintainer, change it).
 */
export function NoteBody({ th, n, base, fallback }: { th: Thread; n: Note; base?: string; fallback: ReactNode }) {
  const t = useT();
  const host = useHost();
  const ctx = useContext(CommentCtx);
  const { editing, setEditing } = useContext(EditCtx);
  const run = useRun();
  if (!ctx) return <>{fallback}</>;
  if (editing === `n:${n.id}`)
    return (
      <Composer
        initial={n.body}
        label={t("note.edit")}
        submitLabel={t("common.save")}
        upload={ctx.upload}
        noUpload={ctx.noUpload}
        onCancel={() => setEditing(null)}
        onPost={async (body) => {
          if (await run(() => ctx.ops.edit(ctx.item, th, n, body), t("drawer.saved"))) setEditing(null);
        }}
      />
    );
  if (n.kind === "system")
    return (
      <div className="sd-note sd-note-system">
        <span className="sd-pill sd-tone-idle">{t("note.system")}</span>
        <Markdown text={n.body} base={base} onLink={(u) => host.openUrl(u, true)} />
      </div>
    );
  const canTick = ctx.write && ctx.ops.mine(n, ctx.me) && ctx.ops.canEdit(n);
  const items = canTick ? taskItems(n.body) : [];
  return (
    <Markdown
      text={n.body}
      base={base}
      onLink={(u) => host.openUrl(u, true)}
      {...(items.length
        ? {
            taskCount: items.length,
            onTask: (i: number, checked: boolean) => {
              const next = toggleTask(n.body, i, checked, items[i]?.text);
              if (next != null) void run(() => ctx.ops.edit(ctx.item, th, n, next), t("drawer.saved"));
            },
          }
        : {})}
    />
  );
}

/** Reply and resolve under a thread. */
export function ThreadFoot({ th }: { th: Thread }) {
  const t = useT();
  const ctx = useContext(CommentCtx);
  const { editing, setEditing } = useContext(EditCtx);
  const run = useRun();
  const [busy, setBusy] = useState(false);
  if (!ctx || !ctx.write) return null;
  const canReply = ctx.ops.canReply(th);
  const canResolve = ctx.ops.canResolve(th);
  if (!canReply && !canResolve) return null;
  if (editing === `r:${th.id}`)
    return (
      <div className="sd-thread-reply">
        <Composer
          label={t("note.reply")}
          submitLabel={t("note.reply")}
          upload={ctx.upload}
          noUpload={ctx.noUpload}
          onCancel={() => setEditing(null)}
          onPost={async (body) => {
            if (await run(() => ctx.ops.reply(ctx.item, th, body), t("note.replied"))) setEditing(null);
          }}
        />
      </div>
    );
  return (
    <div className="sd-thread-foot">
      {canReply ? (
        <button type="button" className="sd-btn sd-btn-ghost" onClick={() => setEditing(`r:${th.id}`)}>
          <Reply size={14} aria-hidden /> {t("note.reply")}
        </button>
      ) : null}
      {canResolve ? (
        <button
          type="button"
          className="sd-btn sd-btn-ghost"
          aria-pressed={th.resolved}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await run(() => ctx.ops.resolve(ctx.item, th, !th.resolved), t(th.resolved ? "note.unresolved" : "note.resolvedDone"));
            setBusy(false);
          }}
        >
          {th.resolved ? <CircleDot size={14} aria-hidden /> : <CheckCircle2 size={14} aria-hidden />} {t(th.resolved ? "note.unresolve" : "note.resolve")}
        </button>
      ) : null}
      {th.resolvable && th.resolved ? (
        <span className="sd-tone-ok sd-inline">
          <Check size={13} aria-hidden /> {t("drawer.resolved")}
        </span>
      ) : null}
    </div>
  );
}
