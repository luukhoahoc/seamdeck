import { ArrowDown, ArrowUp, Copy, ExternalLink, ImagePlus, Link, Maximize2, MessageSquarePlus, Minimize2, Pencil, Smile, X, Rocket } from "lucide-react";
import { copyThen } from "../../host/clipboard";
import { type ReactNode, createContext, useContext, useEffect, useState, type RefObject, useLayoutEffect, useRef } from "react";
import { useHost } from "../../host/context";
import { useHand } from "../../kit/hand";
import { type MessageKey, type Translate, useT, uiLocale } from "../../i18n";
import { en } from "../../i18n/en";
import { Markdown } from "../../kit/Markdown";
import { useNotify } from "../../kit/overlay";
import { Avatar } from "../../kit/visual";
import { ago } from "../board";
import { type Note, type Thread, chatDraft } from "../issues";
import { NAMED_REACTIONS } from "../reactions";
import { NoteActions, NoteBody, ThreadFoot } from "./comments";
import { EmojiPicker, ReactionBar } from "./reactions";

const known = (k: string): k is MessageKey => k in en;

/** A tracker status in words: the catalog's when there is one, else GitLab's own, de-underscored. */
export const statusText = (t: Translate, prefix: "mr.status" | "pipe.status", s: string): string => {
  const k = `${prefix}.${s}`;
  return known(k) ? t(k) : s.replace(/_/g, " ");
};

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const shortDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(uiLocale(), { dateStyle: "medium" }) : "";
};

export const fullDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" }) : "";
};

/** Whether the detail takes the whole page (true) or sits beside the list. */
export const DetailMode = createContext<{ expanded: boolean; toggle: () => void }>({ expanded: false, toggle: () => undefined });

/** Header, optional tabs, scrolling body and an optional footer; Escape closes. Beside the list, or the full page. */
const WIDTH_KEY = "seamdeck.drawerWidth";
const MIN_W = 360;

/** Clamp to the room the drawer has (beside the list, or over the page) and apply it. */
function setWidth(el: HTMLElement, want: number): number {
  const room = (el.parentElement?.getBoundingClientRect().width || window.innerWidth) - 280;
  const w = Math.round(Math.max(MIN_W, Math.min(want, Math.max(MIN_W, room))));
  el.style.setProperty("--sd-drawer-w", `${w}px`);
  return w;
}

/** The drawer's left edge: drag (or arrow keys) to resize, double-click to reset; the width is kept. */
function Grip({ aside, label }: { aside: RefObject<HTMLElement | null>; label: string }) {
  const save = (w: number) => localStorage.setItem(WIDTH_KEY, String(w));
  return (
    <div
      className="sd-drawer-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      onPointerDown={(e) => {
        const el = aside.current;
        if (!el || e.button !== 0) return;
        e.preventDefault();
        // Listen on the window, not the grip: a fast drag leaves the 8px grip, and pointer capture
        // can be refused (e.g. inside an embedding host); either must not end the resize.
        const grip = window;
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          /* resize still follows the window listeners */
        }
        const right = el.getBoundingClientRect().right;
        el.dataset.resizing = "";
        let w = el.getBoundingClientRect().width;
        const move = (ev: Event) => {
          if (!(ev instanceof MouseEvent)) return;
          w = setWidth(el, right - ev.clientX);
        };
        const up = () => {
          grip.removeEventListener("pointermove", move);
          grip.removeEventListener("pointerup", up);
          grip.removeEventListener("pointercancel", up);
          delete el.dataset.resizing;
          save(w);
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up);
        grip.addEventListener("pointercancel", up);
      }}
      onDoubleClick={() => {
        aside.current?.style.removeProperty("--sd-drawer-w");
        localStorage.removeItem(WIDTH_KEY);
      }}
      onKeyDown={(e) => {
        const el = aside.current;
        if (!el || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        save(setWidth(el, el.getBoundingClientRect().width + (e.key === "ArrowLeft" ? 32 : -32)));
      }}
    />
  );
}

export function DrawerShell(props: {
  label: string;
  item: { key: string; title: string; url: string };
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  tabs?: ReactNode;
  crumb?: ReactNode;
  /** P2j: a brief for the agent to ship this item; it goes in the composer and is never sent (BR-X04). */
  ship?: () => Promise<string>;
  /** When `ship` is unavailable because no project is selected, show the button disabled with this hint. */
  shipDisabledHint?: string;
  /** Opens the item's editor; left out when the item cannot be edited or is being edited. */
  edit?: { label: string; onClick: () => void };
}) {
  const t = useT();
  const host = useHost();
  const mode = useContext(DetailMode);
  const notify = useNotify();
  const hand = useHand();
  const sends = host.capabilities.composer === "send";
  const aside = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const w = Number(localStorage.getItem(WIDTH_KEY));
    if (w && aside.current) setWidth(aside.current, w);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose]);

  const share = () => hand(chatDraft(props.item));

  const [shipping, setShipping] = useState(false);
  const ship = async () => {
    if (!props.ship) return;
    setShipping(true);
    try {
      await hand(await props.ship(), { added: t("ship.added"), copied: t("ship.copied") });
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setShipping(false);
    }
  };

  return (
    <>
    <div className="sd-drawer-scrim" onClick={props.onClose} />
    <aside ref={aside} className="sd-drawer" data-expanded={mode.expanded || undefined} aria-label={props.label}>
      {mode.expanded ? null : <Grip aside={aside} label={t("drawer.resize")} />}
      <header className="sd-drawer-head">
        {props.crumb ?? <span className="sd-key">{props.item.key}</span>}
        <span className="sd-toolbar-gap" />
        {props.ship || props.shipDisabledHint ? (
          <button
            type="button"
            className="sd-btn sd-btn-primary sd-ship"
            title={props.ship ? t(sends ? "ship.hintSend" : host.addToChat ? "ship.hint" : "ship.hintCopy") : props.shipDisabledHint}
            disabled={shipping || !props.ship}
            onClick={() => void ship()}
          >
            <Rocket className="sd-icon" />
            {t("ship.button")}
          </button>
        ) : null}
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon"
          title={sends ? t("hand.send") : host.addToChat ? t("drawer.addToChat") : t("drawer.copy")}
          aria-label={sends ? t("hand.send") : host.addToChat ? t("drawer.addToChat") : t("drawer.copy")}
          onClick={() => void share()}
        >
          {host.addToChat ? <MessageSquarePlus className="sd-icon" /> : <Copy className="sd-icon" />}
        </button>
        {props.edit ? (
          <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={props.edit.label} aria-label={props.edit.label} onClick={props.edit.onClick}>
            <Pencil className="sd-icon" />
          </button>
        ) : null}
        {props.item.url ? (
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon"
            title={t("drawer.copyLink")}
            aria-label={t("drawer.copyLink")}
            onClick={() => void copyThen(props.item.url, () => notify(t("drawer.linkCopied")), (message) => notify(t("drawer.failed", { message }), "error"))}
          >
            <Link className="sd-icon" />
          </button>
        ) : null}
        {props.item.url ? (
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon"
            title={t("drawer.open")}
            aria-label={t("drawer.open")}
            onClick={() => host.openUrl(props.item.url, true)}
          >
            <ExternalLink className="sd-icon" />
          </button>
        ) : null}
        <button
          type="button"
          className="sd-btn sd-btn-ghost sd-btn-icon sd-hide-narrow"
          title={mode.expanded ? t("drawer.collapse") : t("drawer.expand")}
          aria-label={mode.expanded ? t("drawer.collapse") : t("drawer.expand")}
          aria-pressed={mode.expanded}
          onClick={mode.toggle}
        >
          {mode.expanded ? <Minimize2 className="sd-icon" /> : <Maximize2 className="sd-icon" />}
        </button>
        <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" title={t("drawer.close")} aria-label={t("drawer.close")} onClick={props.onClose}>
          <X className="sd-icon" />
        </button>
      </header>
      {props.tabs ? <div className="sd-drawer-tabs">{props.tabs}</div> : null}
      <div className="sd-drawer-body">
        <div className="sd-drawer-inner">{props.children}</div>
      </div>
      {props.foot ? <footer className="sd-drawer-foot">{props.foot}</footer> : null}
    </aside>
    </>
  );
}

export function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export type ActivityOrder = "asc" | "desc";
const ORDER_KEY = "seamdeck.activityOrder";

/** Oldest first (the tracker's own order) or newest first; the pick is kept for every drawer. */
export function useActivityOrder() {
  const [order, setOrder] = useState<ActivityOrder>(() => {
    try {
      return localStorage.getItem(ORDER_KEY) === "desc" ? "desc" : "asc";
    } catch {
      return "asc";
    }
  });
  const set = (o: ActivityOrder) => {
    setOrder(o);
    try {
      localStorage.setItem(ORDER_KEY, o);
    } catch {
      // storage is blocked: the pick lasts for this panel
    }
  };
  return [order, set] as const;
}

/** Newest first lists a thread by its latest note, so a fresh reply brings it to the top; replies inside a thread stay in the order they were said. */
export function orderThreads(threads: Thread[], order: ActivityOrder): Thread[] {
  if (order === "asc") return threads;
  const last = (th: Thread) => th.notes.reduce((m, n) => (n.createdAt > m ? n.createdAt : m), "");
  return [...threads].sort((a, b) => last(b).localeCompare(last(a)));
}

/** The Activity header's sort toggle: shows the order in use, a click flips it. */
export function ActivitySort({ order, onChange }: { order: ActivityOrder; onChange: (o: ActivityOrder) => void }) {
  const t = useT();
  const Icon = order === "asc" ? ArrowUp : ArrowDown;
  const label = t(`sort.dir.date.${order === "asc" ? "asc" : "desc"}`);
  return (
    <button
      type="button"
      className="sd-btn sd-btn-ghost sd-sortbtn"
      title={`${t("activity.sort")}: ${label}`}
      aria-label={`${t("activity.sort")}: ${label}`}
      onClick={() => onChange(order === "asc" ? "desc" : "asc")}
    >
      <Icon className="sd-icon" aria-hidden="true" />
      {label}
    </button>
  );
}

/**
 * A system event ("added 29 commits", "changed the description") as the trackers draw it: one quiet
 * timeline line, author and first line together, the details under it. No card, no badge.
 */
function SystemEvent({ n, base }: { n: Note; base?: string }) {
  const t = useT();
  const host = useHost();
  const cut = n.body.indexOf("\n");
  const first = cut < 0 ? n.body : n.body.slice(0, cut);
  const rest = cut < 0 ? "" : n.body.slice(cut).trim();
  const open = (u: string) => host.openUrl(u, true);
  return (
    <div className="sd-event" id={`sd-note-${n.id}`}>
      <span className="sd-event-dot" aria-hidden="true" />
      <div className="sd-event-main">
        <div className="sd-event-line">
          <strong>{n.name || n.author}</strong>
          <Markdown text={first} base={base} onLink={open} />
          <span className="sd-event-meta" title={fullDate(n.createdAt)}>
            · {ago(n.createdAt)}
            {n.edited ? ` · ${t("drawer.edited")}` : ""}
          </span>
        </div>
        {rest ? <Markdown text={rest} base={base} onLink={open} /> : null}
      </div>
    </div>
  );
}

/** Comment threads, oldest first unless `order` says otherwise; a diff thread shows its file:line. */
export function Threads({ threads: all, loading, base, order = "asc" }: { threads: Thread[]; loading: boolean; base?: string; order?: ActivityOrder }) {
  const t = useT();
  const host = useHost();
  const threads = orderThreads(all, order);
  if (loading) return <div className="sd-skeleton sd-skeleton-block" />;
  if (!threads.length) return <p className="sd-muted">{t("drawer.noActivity")}</p>;
  return (
    <>
      {threads.map((th) => (
        <div key={th.id} className={th.notes.every((n) => n.kind === "system") ? "sd-thread sd-thread-event" : "sd-thread"}>
          {th.file ? (
            <div className="sd-thread-file">
              <span>{th.file}</span>
              {th.resolvable && th.resolved ? <span className="sd-tone-ok">{t("drawer.resolved")}</span> : null}
            </div>
          ) : null}
          {th.notes.map((n) =>
            n.kind === "system" ? (
              <SystemEvent key={n.id} n={n} base={base} />
            ) : (
            <div key={n.id} className="sd-note" id={`sd-note-${n.id}`}>
              <Avatar name={n.author || n.name} />
              <div>
                <div className="sd-note-head">
                  <strong>{n.name || n.author}</strong>
                  {n.verdict ? <span>{n.verdict}</span> : null}
                  <span title={fullDate(n.createdAt)}>{ago(n.createdAt)}</span>
                  {n.edited ? <span>· {t("drawer.edited")}</span> : null}
                  <NoteActions th={th} n={n} />
                </div>
                <NoteBody th={th} n={n} base={base} fallback={<Markdown text={n.body} base={base} onLink={(u) => host.openUrl(u, true)} />} />
                <ReactionBar subject={n.subject} />
              </div>
            </div>
            ),
          )}
          {th.notes.every((n) => n.kind === "system") ? null : <ThreadFoot th={th} />}
        </div>
      ))}
    </>
  );
}

/** Turns an image into the Markdown that shows it (`work.upload`); null: the tracker has no API. */
export type Upload = ((file: File) => Promise<string>) | null;

/**
 * Comment box: Ctrl+Enter posts. Only rendered when the host may write (AC-W02). Emoji go in at
 * the cursor; images (button, paste or drop) upload first and go in as Markdown.
 */
export function Composer({
  onPost,
  upload,
  noUpload,
  initial = "",
  submitLabel,
  onCancel,
  label,
}: {
  onPost: (body: string) => Promise<void>;
  upload?: Upload;
  noUpload?: string;
  /** Edit mode: the text to start from, the button's name and a cancel button. */
  initial?: string;
  submitLabel?: string;
  onCancel?: () => void;
  label?: string;
}) {
  const t = useT();
  const notify = useNotify();
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

  /** Put `text` at the cursor (or the end), keep the cursor after it. */
  const insert = (text: string) => {
    const el = area.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    setBody((b) => b.slice(0, start) + text + b.slice(end));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const attach = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    if (!upload) return notify(noUpload ?? t("composer.noUpload"), "error");
    for (const f of images) {
      const mark = `![${t("composer.uploading", { name: f.name || "image" })}]()`;
      insert(`${mark}\n`);
      setUploading((n) => n + 1);
      try {
        const md = await upload(f);
        setBody((b) => b.replace(mark, md));
      } catch (e) {
        setBody((b) => b.replace(`${mark}\n`, "").replace(mark, ""));
        notify(t("composer.uploadFailed", { message: errText(e) }), "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const post = async () => {
    if (!body.trim() || busy || uploading) return;
    setBusy(true);
    try {
      await onPost(body.trim());
      setBody("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sd-composer">
      <textarea
        ref={area}
        className="sd-textarea"
        aria-label={label ?? t("drawer.comment")}
        placeholder={t("drawer.commentPlaceholder")}
        autoFocus={!!onCancel}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void post();
          } else if (e.key === "Escape" && onCancel) {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
          if (!files.length) return;
          e.preventDefault();
          void attach(files);
        }}
        onDragOver={(e) => {
          if ([...e.dataTransfer.items].some((i) => i.kind === "file")) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          if (!files.some((f) => f.type.startsWith("image/"))) return;
          e.preventDefault();
          void attach(files);
        }}
      />
      <div className="sd-composer-bar">
        <div className="sd-composer-tools">
          <EmojiPicker choices={NAMED_REACTIONS} onPick={(c) => insert(c.emoji)} label={t("composer.emoji")} icon={<Smile size={15} aria-hidden />} />
          <button
            type="button"
            className="sd-btn sd-btn-ghost sd-btn-icon"
            aria-label={t("composer.image")}
            title={upload ? t("composer.image") : (noUpload ?? t("composer.noUpload"))}
            disabled={!upload}
            onClick={() => file.current?.click()}
          >
            <ImagePlus size={15} aria-hidden />
          </button>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={(e) => {
              void attach([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          {uploading ? <span className="sd-muted">{t("composer.uploadingN", { n: uploading })}</span> : null}
        </div>
        <div className="sd-composer-tools">
          {onCancel ? (
            <button type="button" className="sd-btn sd-btn-ghost" onClick={onCancel}>
              {t("common.cancel")}
            </button>
          ) : null}
          <button type="button" className="sd-btn sd-btn-primary" disabled={!body.trim() || busy || uploading > 0 || (!!onCancel && body.trim() === initial.trim())} onClick={() => void post()}>
            {submitLabel ?? t("drawer.comment")} <span className="sd-kbd">Ctrl ↵</span>
          </button>
        </div>
      </div>
    </div>
  );
}
