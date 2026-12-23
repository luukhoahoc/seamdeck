import { ArrowDown, ArrowUp, ArrowUpDown, Check, CircleAlert, CircleCheck, X } from "lucide-react";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";

// ── Choice menu: a button that opens a filterable list (Linear's filter chips) ──

export interface Choice {
  value: string;
  label: string;
  count?: number;
  icon?: ReactNode;
}

export function ChoiceMenu(props: {
  /** The trigger's content. */
  trigger: ReactNode;
  triggerClass: string;
  triggerLabel: string;
  choices: Choice[];
  selected: string | null;
  onPick: (value: string) => void;
  searchPlaceholder: string;
  emptyText: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => wrap.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? props.choices.filter((c) => c.label.toLowerCase().includes(n)) : props.choices;
  }, [props.choices, q]);

  const pick = (v: string) => {
    props.onPick(v);
    setOpen(false);
    setQ("");
  };

  return (
    <div className="sd-pop-wrap" ref={wrap}>
      <button
        type="button"
        className={props.triggerClass}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={props.triggerLabel}
        onClick={() => {
          setOpen(!open);
          setActive(0);
        }}
      >
        {props.trigger}
      </button>
      {open ? (
        <div className="sd-pop">
          <input
            className="sd-pop-search"
            autoFocus
            value={q}
            placeholder={props.searchPlaceholder}
            aria-controls={listId}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              else if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, shown.length - 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
              else if (e.key === "Enter" && shown[active]) pick(shown[active].value);
              else return;
              e.preventDefault();
            }}
          />
          <div className="sd-pop-list" role="listbox" id={listId}>
            {shown.length === 0 ? <div className="sd-pop-empty">{props.emptyText}</div> : null}
            {shown.map((c, i) => (
              <button
                key={c.value}
                type="button"
                role="option"
                aria-selected={c.value === props.selected}
                data-active={i === active}
                className="sd-pop-item"
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(c.value)}
              >
                {c.icon}
                <span className="sd-nav-text">{c.label}</span>
                {c.count != null ? <span className="sd-nav-count">{c.count}</span> : null}
                <Check className="sd-icon sd-check" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ── Toasts ────────────────────────────────────────────────────────────────

interface Toast {
  id: number;
  kind: "ok" | "error";
  text: string;
}
type Notify = (text: string, kind?: Toast["kind"]) => void;
const ToastContext = createContext<Notify>(() => undefined);
export const useNotify = () => useContext(ToastContext);

export function ToastProvider({
  children,
  closeLabel,
  os,
}: {
  children: ReactNode;
  closeLabel: string;
  /** Shows the toast as an OS notification (BR-X12); rejects when it cannot, and the toast stays in-app. */
  os?: (text: string, kind: Toast["kind"]) => Promise<unknown>;
}) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  // One failed OS notification sends the rest of the session in-app: no retry per toast.
  const osOff = useRef(false);
  const drop = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const inApp = useCallback(
    (text: string, kind: Toast["kind"]) => {
      const id = ++next.current;
      setToasts((ts) => [...ts.slice(-2), { id, kind, text }]);
      setTimeout(() => drop(id), kind === "error" ? 8000 : 3500);
    },
    [drop],
  );
  const notify = useCallback<Notify>(
    (text, kind = "ok") => {
      if (!os || osOff.current) return inApp(text, kind);
      os(text, kind).catch(() => {
        osOff.current = true;
        inApp(text, kind);
      });
    },
    [os, inApp],
  );
  // A modal <dialog> (image viewer, confirm) sits in the top layer and would cover the toasts.
  // As a manual popover, re-shown on each change, the tray goes on top of the latest one.
  const tray = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = tray.current;
    if (!el || typeof el.showPopover !== "function") return;
    try {
      if (el.matches(":popover-open")) el.hidePopover();
      if (toasts.length) el.showPopover();
    } catch {
      /* not connected yet: the plain fixed tray still shows */
    }
  }, [toasts]);
  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div ref={tray} className="sd-toasts" aria-live="polite" popover="manual">
        {toasts.map((t) => (
          <div key={t.id} className={`sd-toast sd-toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            {t.kind === "error" ? <CircleAlert className="sd-icon" /> : <CircleCheck className="sd-icon" />}
            <p>{t.text}</p>
            <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={closeLabel} onClick={() => drop(t.id)}>
              <X className="sd-icon" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ── Confirm dialog: protected focus for actions that cannot be undone ─────

export function Confirm(props: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  kind?: "primary" | "merge" | "danger";
  busy?: boolean;
  /** The confirm button waits for the dialog's fields. */
  disabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    }
    if (!props.open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [props.open]);
  return (
    <dialog
      ref={ref}
      className="sd-dialog"
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault();
        props.onCancel();
      }}
    >
      {props.open ? (
        <>
          <div className="sd-dialog-body">
            <h2>{props.title}</h2>
            {props.children}
          </div>
          <div className="sd-row-end">
            <button type="button" className="sd-btn" onClick={props.onCancel}>
              {props.cancelLabel}
            </button>
            <button
              type="button"
              autoFocus
              className={`sd-btn sd-btn-${props.kind ?? "primary"}`}
              disabled={props.busy || props.disabled}
              onClick={props.onConfirm}
            >
              {props.confirmLabel}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

// ── Popover and menu (Display, view switcher) ─────────────────────────────

/** A button that opens a floating panel; click outside or Escape closes it. */
export function Popover(props: {
  button: (p: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "end";
  /** "top": open above the button (a toolbar at the bottom of the screen). */
  side?: "top" | "bottom";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Fit the menu to the room below its button, so its last items are never cut by the window edge.
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const room = props.side === "top" ? r.bottom - 12 : window.innerHeight - r.top - 12;
      el.style.setProperty("--sd-pop-room", `${Math.max(160, room)}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, props.side]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => wrap.current?.contains(e.target as Node) || setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  return (
    <div className={`sd-pop-wrap ${props.className ?? ""}`} ref={wrap}>
      {props.button({ open, toggle: () => setOpen((o) => !o) })}
      {open ? (
        <div ref={pop} className="sd-pop sd-menu" data-align={props.align ?? "start"} data-side={props.side ?? "bottom"} role="menu">
          {props.children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

export function MenuItem(props: { icon?: ReactNode; checked?: boolean; onClick: () => void; children: ReactNode; hint?: string }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={!!props.checked} className="sd-pop-item" onClick={props.onClick}>
      {props.icon}
      <span className="sd-nav-text">{props.children}</span>
      {props.hint ? <span className="sd-nav-count">{props.hint}</span> : null}
      <Check className="sd-icon sd-check" aria-hidden="true" />
    </button>
  );
}

export const MenuTitle = ({ children }: { children: ReactNode }) => <div className="sd-menu-title">{children}</div>;

/**
 * The Sort chip of a list toolbar: shows the field and direction in use, opens a field list and a
 * direction list. Highlighted when it is not the view's default order.
 */
export function SortMenu<K extends string>(props: {
  title: string;
  dirTitle: string;
  options: Array<{ value: K; label: string }>;
  value: K;
  dir: "asc" | "desc";
  /** The two directions in the words of the current field, the field's usual one first. */
  dirOptions: Array<{ value: "asc" | "desc"; label: string }>;
  active: boolean;
  onChange: (value: K, dir?: "asc" | "desc") => void;
}) {
  const current = props.options.find((o) => o.value === props.value)?.label ?? "";
  const dirLabel = props.dirOptions.find((d) => d.value === props.dir)?.label ?? "";
  const DirIcon = props.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <Popover
      align="end"
      button={({ open, toggle }) => (
        <button
          type="button"
          className={props.active ? "sd-chip sd-chip-on" : "sd-chip"}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${props.title}: ${current}, ${dirLabel}`}
          title={`${props.title}: ${current}, ${dirLabel}`}
          onClick={toggle}
        >
          <ArrowUpDown className="sd-icon" aria-hidden="true" />
          <span className="sd-chip-text">{current}</span>
          <DirIcon className="sd-icon" aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuTitle>{props.title}</MenuTitle>
          {props.options.map((o) => (
            <MenuItem key={o.value} checked={props.value === o.value} onClick={() => (props.onChange(o.value), close())}>
              {o.label}
            </MenuItem>
          ))}
          <div className="sd-menu-sep" role="separator" />
          <MenuTitle>{props.dirTitle}</MenuTitle>
          {props.dirOptions.map((d) => (
            <MenuItem key={d.value} checked={props.dir === d.value} onClick={() => (props.onChange(props.value, d.value), close())}>
              {d.label}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}

/**
 * A filter chip with a multi-select list (Linear): the chip reads "Assignee" when empty, the one
 * value when one is picked, "Assignee · 3" when more. Search when the list is long.
 */
export function FilterMenu(props: {
  icon: ReactNode;
  label: string;
  options: Choice[];
  selected: string[];
  onChange: (next: string[]) => void;
  findPlaceholder: string;
  emptyText: string;
  clearLabel: string;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const n = props.selected.length;
  const one = n === 1 ? props.options.find((o) => o.value === props.selected[0]) : undefined;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? props.options.filter((o) => o.label.toLowerCase().includes(s)) : props.options;
  }, [props.options, q]);
  const flip = (v: string) => props.onChange(props.selected.includes(v) ? props.selected.filter((x) => x !== v) : [...props.selected, v]);
  return (
    <Popover
      button={({ open, toggle }) => (
        <button type="button" className={n ? "sd-chip sd-chip-on" : "sd-chip"} aria-haspopup="listbox" aria-expanded={open} aria-label={props.label} onClick={toggle}>
          {one?.icon ?? props.icon}
          <span className="sd-chip-text">{n === 0 ? props.label : one ? one.label : `${props.label} · ${n}`}</span>
        </button>
      )}
    >
      {() => (
        <>
          {props.options.length > 7 ? (
            <input
              className="sd-pop-search"
              autoFocus
              value={q}
              placeholder={props.findPlaceholder}
              aria-controls={listId}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, shown.length - 1));
                else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
                else if (e.key === "Enter" && shown[active]) flip(shown[active].value);
                else return;
                e.preventDefault();
              }}
            />
          ) : null}
          <div className="sd-pop-list" role="listbox" aria-multiselectable="true" aria-label={props.label} id={listId}>
            {shown.length === 0 ? <div className="sd-pop-empty">{props.emptyText}</div> : null}
            {shown.map((c, i) => (
              <button
                key={c.value}
                type="button"
                role="option"
                aria-selected={props.selected.includes(c.value)}
                data-active={i === active}
                className="sd-pop-item"
                onMouseEnter={() => setActive(i)}
                onClick={() => flip(c.value)}
              >
                <span className="sd-box" aria-hidden="true">
                  <Check className="sd-icon" />
                </span>
                {c.icon}
                <span className="sd-nav-text">{c.label}</span>
                {c.count != null ? <span className="sd-nav-count">{c.count}</span> : null}
              </button>
            ))}
          </div>
          {n ? (
            <div className="sd-menu-foot">
              <button type="button" className="sd-pop-item" onClick={() => props.onChange([])}>
                <span className="sd-nav-text">{props.clearLabel}</span>
              </button>
            </div>
          ) : null}
        </>
      )}
    </Popover>
  );
}

/** Segmented tabs with optional counts (Open 12 · Closed 40 · All 52). */
export function Tabs<T extends string>(props: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string; count?: number | null }>; label: string }) {
  return (
    <div className="sd-seg" role="tablist" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={props.value === o.value} onClick={() => props.onChange(o.value)}>
          {o.label}
          {o.count != null ? <span className="sd-seg-count">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
