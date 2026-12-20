import { ArrowUpRight, ChevronDown, Copy, Download, ExternalLink, FolderCog, FolderDown, FolderOpen, Highlighter, Maximize2, Minus, MousePointer2, Pencil, Plus, Redo2, Square, Trash2, Type, Undo2, X } from "lucide-react";
import { type PointerEvent as RPointerEvent, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type FilesState, coreApi } from "../core/api";
import { useMaybeHost } from "../host/context";
import { CoreError } from "../host/port";
import { useT } from "../i18n";
import { MenuItem, Popover, useNotify } from "./overlay";

type Pt = [number, number];
type Tool = "view" | "pen" | "arrow" | "rect" | "mark" | "text";
type Shape =
  | { t: "pen"; pts: Pt[]; c: string; w: number }
  | { t: "arrow" | "rect" | "mark"; a: Pt; b: Pt; c: string; w: number }
  | { t: "text"; at: Pt; s: string; c: string; w: number };

/** Few, loud colours: a note on a screenshot must read at a glance (red first, as reviewers mark). */
const COLORS = ["#F05252", "#E3B341", "#3FB950", "#7C8CFF", "#FFFFFF"];
const TOOLS: Array<[Tool, typeof Pencil]> = [
  ["view", MousePointer2],
  ["pen", Pencil],
  ["arrow", ArrowUpRight],
  ["rect", Square],
  ["mark", Highlighter],
  ["text", Type],
];

/** Keys that switch the tool without touching the mouse. */
const TOOL_KEYS: Record<string, Tool> = { v: "view", p: "pen", a: "arrow", r: "rect", h: "mark", t: "text" };

/** Letters shown next to each tool, so the shortcuts are discoverable. */
const LETTERS: Record<Tool, string> = { view: "V", pen: "P", arrow: "A", rect: "R", mark: "H", text: "T" };

/**
 * An image from a ticket, inside the plugin (no browser tab): zoom, light annotation drawn on top
 * (pen, arrow, box, highlight, text), then copy or download the result. The image is a data: URL,
 * so the canvas is never tainted; nothing is sent anywhere, the tracker copy is untouched.
 */
export function ImageViewer(props: { src: string; alt: string; href: string | null; onOpenOriginal?: (url: string) => void; onClose: () => void }) {
  const t = useT();
  const host = useMaybeHost();
  const notify = useNotify();
  const ref = useRef<HTMLDialogElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const titleId = useId();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<Tool>("arrow");
  const [color, setColor] = useState(COLORS[0] as string);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [redo, setRedo] = useState<Shape[]>([]);
  const [draft, setDraftState] = useState<Shape | null>(null);
  // Pointer events can outrun renders; the stroke in progress lives in a ref too.
  const live = useRef<Shape | null>(null);
  const setDraft = (s: Shape | null) => {
    live.current = s;
    setDraftState(s);
  };
  const [typing, setTyping] = useState<{ at: Pt; s: string } | null>(null);
  const { onClose } = props;
  const toolLabel = (k: Tool): string => `${t(`img.tool.${k}`)} (${LETTERS[k]})`;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) typeof d.showModal === "function" ? d.showModal() : d.setAttribute("open", "");
  }, []);

  // Line width and text size follow the image, so a note reads the same on a phone shot and a 4K one.
  const unit = size ? Math.max(2, Math.round(Math.max(size.w, size.h) / 400)) : 3;

  useLayoutEffect(() => {
    const c = canvas.current?.getContext?.("2d");
    if (!c || !size) return;
    c.clearRect(0, 0, size.w, size.h);
    for (const s of draft ? [...shapes, draft] : shapes) paint(c, s);
  }, [shapes, draft, size]);

  const at = (e: RPointerEvent): Pt => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r || !size || !r.width) return [0, 0];
    return [((e.clientX - r.left) / r.width) * size.w, ((e.clientY - r.top) / r.height) * size.h];
  };
  const push = (s: Shape) => {
    setShapes((xs) => [...xs, s]);
    setRedo([]);
  };
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    if (tool === "view" || e.button !== 0) return;
    const p = at(e);
    if (tool === "text") {
      e.preventDefault();
      if (typing?.s.trim()) push({ t: "text", at: typing.at, s: typing.s.trim(), c: color, w: unit });
      setTyping({ at: p, s: "" });
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDraft(tool === "pen" ? { t: "pen", pts: [p], c: color, w: unit } : { t: tool, a: p, b: p, c: color, w: unit });
  };
  const move = (e: RPointerEvent) => {
    const d = live.current;
    if (!d) return;
    const p = at(e);
    setDraft(d.t === "pen" ? { ...d, pts: [...d.pts, p] } : d.t === "text" ? d : { ...d, b: p });
  };
  const up = () => {
    const draft = live.current;
    if (!draft) return;
    const big = draft.t === "pen" ? draft.pts.length > 1 : draft.t === "text" || Math.hypot(draft.b[0] - draft.a[0], draft.b[1] - draft.a[1]) > 4;
    if (big) push(draft);
    setDraft(null);
  };
  const commitText = () => {
    if (typing?.s.trim()) push({ t: "text", at: typing.at, s: typing.s.trim(), c: color, w: unit });
    setTyping(null);
  };
  const undo = useCallback(() => {
    setShapes((xs) => {
      const last = xs[xs.length - 1];
      if (last) setRedo((r) => [...r, last]);
      return xs.slice(0, -1);
    });
  }, []);
  const again = useCallback(() => {
    setRedo((r) => {
      const last = r[r.length - 1];
      if (last) setShapes((xs) => [...xs, last]);
      return r.slice(0, -1);
    });
  }, []);

  /** The image with the notes burnt in, at full resolution. */
  const render = useCallback(async (): Promise<Blob | null> => {
    const i = img.current;
    if (!i || !size) return null;
    const c = document.createElement("canvas");
    c.width = size.w;
    c.height = size.h;
    const g = c.getContext?.("2d");
    if (!g) return null;
    g.drawImage(i, 0, 0, size.w, size.h);
    for (const s of shapes) paint(g, s);
    return new Promise((res) => (c.toBlob ? c.toBlob(res, "image/png") : res(null)));
  }, [shapes, size]);

  const copy = useCallback(async () => {
    try {
      const blob = await render();
      if (!blob || typeof ClipboardItem === "undefined") throw new Error("no clipboard");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      notify(t("img.copied"));
    } catch {
      notify(t("img.copyFailed"), "error");
    }
  }, [render, notify, t]);

  // Core saves the file (BR-X13): the OS save dialog, or straight to the folder from Settings.
  const api = useMemo(() => (host ? coreApi(host) : null), [host]);
  const [files, setFiles] = useState<FilesState | null>(null);
  useEffect(() => {
    api?.files().then(setFiles, () => setFiles(null));
  }, [api]);

  /** `ask`: true opens the dialog, false saves to the folder, undefined follows Settings. */
  const download = useCallback(
    async (ask?: boolean) => {
      const blob = await render();
      if (!blob) return notify(t("img.downloadFailed"), "error");
      const name = fileName(props.href, props.alt, shapes.length > 0);
      if (api && files) {
        try {
          const r = await api.saveFile(name, await toBase64(blob), t("img.saveTitle"), ask);
          if (r.saved) notify(t("img.savedTo", { name: r.name ?? name, folder: r.folder ?? "" }));
          if (r.asked) api.files().then(setFiles, () => undefined);
          return;
        } catch (e) {
          // An older core without files.save: the browser's own download below.
          if (!(e instanceof CoreError && e.kind === "MethodNotFound")) return notify((e as Error).message, "error");
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      notify(t("img.downloaded", { name }));
    },
    [render, props.href, props.alt, shapes.length, notify, t, api, files],
  );

  const setAsk = useCallback(
    (ask: boolean) => {
      api?.setFiles({ ask }).then(setFiles, (e: Error) => notify(e.message, "error"));
    },
    [api, notify],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? again() : undo();
      } else if (mod && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
        e.preventDefault();
        void copy();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        // Ctrl+Shift+S: always ask where.
        void download(e.shiftKey ? true : undefined);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const next = TOOL_KEYS[e.key.toLowerCase()];
        if (next) {
          e.preventDefault();
          setTool(next);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [typing, undo, again, copy, download]);

  const scale = fit ? undefined : zoom;
  const box = size && scale ? { width: size.w * scale, height: size.h * scale } : undefined;

  return (
    <dialog
      ref={ref}
      // Codex keeps a draggable title bar on top of every page: start below it.
      className={host?.id === "codex" ? "sd-imgview sd-imgview-chrome" : "sd-imgview"}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (typing) return setTyping(null);
        onClose();
      }}
    >
      <div
        className={fit ? "sd-imgview-stage sd-imgview-fit" : "sd-imgview-stage"}
        onClick={(e) => {
          if (e.target === e.currentTarget && tool === "view") onClose();
        }}
        onWheel={(e) => {
          if (!e.ctrlKey) return;
          e.preventDefault();
          setFit(false);
          setZoom((z) => Math.min(8, Math.max(0.1, +(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)).toFixed(2))));
        }}
      >
        {/* Tools sit just under the image: in reach, and clear of any host title bar above. */}
        <div className="sd-imgview-col">
          <div className="sd-imgview-paper" style={box}>
            <img ref={img} src={props.src} alt={props.alt} draggable={false} onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })} />
            {size ? (
              <canvas
                ref={canvas}
                width={size.w}
                height={size.h}
                data-tool={tool}
                aria-label={t("img.canvas")}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={() => setDraft(null)}
              />
            ) : null}
            {typing && size ? (
              <input
                className="sd-imgview-text"
                autoFocus
                aria-label={t("img.tool.text")}
                placeholder={t("img.textHint")}
                value={typing.s}
                style={{ left: `${(typing.at[0] / size.w) * 100}%`, top: `${(typing.at[1] / size.h) * 100}%`, color }}
                onChange={(e) => setTyping({ ...typing, s: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitText();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setTyping(null);
                  }
                }}
                onBlur={commitText}
              />
            ) : null}
          </div>
          <div className="sd-imgview-bar" role="toolbar" aria-label={t("img.actions")}>
            <div className="sd-seg" role="group" aria-label={t("img.tools")}>
              {TOOLS.map(([k, Icon]) => (
                <button key={k} type="button" aria-pressed={tool === k} title={toolLabel(k)} aria-label={t(`img.tool.${k}`)} onClick={() => setTool(k)}>
                  <Icon className="sd-icon" />
                </button>
              ))}
            </div>
            <div className="sd-imgview-colors" role="radiogroup" aria-label={t("img.color")}>
              {COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} className="sd-imgview-swatch" style={{ background: c }} onClick={() => setColor(c)} />
              ))}
            </div>
            <span className="sd-imgview-group">
              <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.undo")} title={`${t("img.undo")} (Ctrl+Z)`} disabled={!shapes.length} onClick={undo}>
                <Undo2 className="sd-icon" />
              </button>
              <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.redo")} title={`${t("img.redo")} (Ctrl+Shift+Z)`} disabled={!redo.length} onClick={again}>
                <Redo2 className="sd-icon" />
              </button>
              <button
                type="button"
                className="sd-btn sd-btn-ghost sd-btn-icon"
                aria-label={t("img.clear")}
                title={t("img.clear")}
                disabled={!shapes.length}
                onClick={() => {
                  setRedo([...shapes].reverse());
                  setShapes([]);
                }}
              >
                <Trash2 className="sd-icon" />
              </button>
            </span>
            <span className="sd-imgview-group">
              <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.zoomOut")} title={t("img.zoomOut")} onClick={() => (setFit(false), setZoom((z) => Math.max(0.1, +(z / 1.25).toFixed(2))))}>
                <Minus className="sd-icon" />
              </button>
              <button type="button" className="sd-btn sd-btn-ghost sd-imgview-zoom" title={t("img.fitToggle")} onClick={() => (fit ? (setFit(false), setZoom(1)) : setFit(true))}>
                {fit ? t("img.fit") : `${Math.round(zoom * 100)}%`}
              </button>
              <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.zoomIn")} title={t("img.zoomIn")} onClick={() => (setFit(false), setZoom((z) => Math.min(8, +(z * 1.25).toFixed(2))))}>
                <Plus className="sd-icon" />
              </button>
              {!fit ? (
                <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.fit")} title={t("img.fit")} onClick={() => setFit(true)}>
                  <Maximize2 className="sd-icon" />
                </button>
              ) : null}
            </span>
            <span className="sd-imgview-act">
              <button type="button" className="sd-btn" onClick={() => void copy()} title="Ctrl+C">
                <Copy className="sd-icon" />
                {t("img.copy")}
              </button>
              <span className="sd-split">
                <button
                  type="button"
                  className="sd-btn sd-btn-primary"
                  onClick={() => void download()}
                  title={files ? `${files.ask && files.dialog ? t("img.saveTitle") : t("img.saveHere", { folder: files.folderLabel })} (Ctrl+S)` : "Ctrl+S"}
                >
                  <Download className="sd-icon" />
                  {t("img.download")}
                </button>
                {files ? (
                  <Popover
                    align="end"
                    side="top"
                    button={({ open, toggle }) => (
                      <button type="button" className="sd-btn sd-btn-primary sd-btn-icon" aria-haspopup="menu" aria-expanded={open} aria-label={t("img.saveOptions")} title={t("img.saveOptions")} onClick={toggle}>
                        <ChevronDown className="sd-icon" />
                      </button>
                    )}
                  >
                    {(close) => (
                      <>
                        {files.dialog ? (
                          <MenuItem icon={<FolderOpen className="sd-icon" />} hint="Ctrl+⇧+S" onClick={() => (close(), void download(true))}>
                            {t("img.saveAs")}
                          </MenuItem>
                        ) : null}
                        <MenuItem icon={<FolderDown className="sd-icon" />} onClick={() => (close(), void download(false))}>
                          <span title={files.folder}>{t("img.saveHere", { folder: files.folderLabel })}</span>
                        </MenuItem>
                        {files.dialog ? (
                          <>
                            <div className="sd-menu-sep" role="separator" />
                            <MenuItem icon={<FolderCog className="sd-icon" />} checked={files.ask} onClick={() => setAsk(!files.ask)}>
                              {t("files.ask")}
                            </MenuItem>
                          </>
                        ) : null}
                      </>
                    )}
                  </Popover>
                ) : null}
              </span>
            </span>
            {props.href && props.onOpenOriginal ? (
              <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("img.openOriginal")} title={t("img.openOriginal")} onClick={() => props.href && props.onOpenOriginal?.(props.href)}>
                <ExternalLink className="sd-icon" />
              </button>
            ) : null}
            <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("common.close")} title={`${t("common.close")} (Esc)`} onClick={onClose}>
              <X className="sd-icon" />
            </button>
          </div>
            <span id={titleId} className="sd-imgview-title" title={props.alt}>
              {props.alt || t("img.title")}
              {size ? <span className="sd-muted sd-num"> · {size.w}×{size.h}</span> : null}
            </span>
        </div>
      </div>
    </dialog>
  );
}

function paint(g: CanvasRenderingContext2D, s: Shape) {
  g.save();
  g.strokeStyle = s.c;
  g.fillStyle = s.c;
  g.lineWidth = s.w;
  g.lineCap = "round";
  g.lineJoin = "round";
  switch (s.t) {
    case "pen": {
      g.beginPath();
      s.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      break;
    }
    case "rect": {
      const [x, y, w, h] = rect(s.a, s.b);
      g.strokeRect(x, y, w, h);
      break;
    }
    case "mark": {
      const [x, y, w, h] = rect(s.a, s.b);
      g.globalAlpha = 0.3;
      g.fillRect(x, y, w, h);
      break;
    }
    case "arrow": {
      const [ax, ay] = s.a;
      const [bx, by] = s.b;
      const ang = Math.atan2(by - ay, bx - ax);
      const head = s.w * 5;
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(bx - Math.cos(ang) * head * 0.6, by - Math.sin(ang) * head * 0.6);
      g.stroke();
      g.beginPath();
      g.moveTo(bx, by);
      g.lineTo(bx - head * Math.cos(ang - 0.45), by - head * Math.sin(ang - 0.45));
      g.lineTo(bx - head * Math.cos(ang + 0.45), by - head * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();
      break;
    }
    case "text": {
      const px = s.w * 8;
      g.font = `600 ${px}px Inter, system-ui, sans-serif`;
      g.textBaseline = "top";
      // A dark halo keeps the note readable on any screenshot.
      g.lineWidth = Math.max(2, px / 6);
      g.strokeStyle = "rgba(0,0,0,0.75)";
      g.strokeText(s.s, s.at[0], s.at[1]);
      g.fillText(s.s, s.at[0], s.at[1]);
      break;
    }
  }
  g.restore();
}

const rect = (a: Pt, b: Pt): [number, number, number, number] => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];

/** "shot.png" from the upload URL (or the alt text); "-annotated" when it carries notes. */
/** The blob as plain base64 (no `data:` prefix), for core. */
function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(blob);
  });
}

export function fileName(href: string | null, alt: string, annotated: boolean): string {
  const last = href ? decodeURIComponent(href.split(/[?#]/)[0]?.split("/").pop() ?? "") : "";
  const stem = (last.replace(/\.[a-z0-9]+$/i, "") || alt || "image").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "image";
  return `${stem}${annotated ? "-annotated" : ""}.png`;
}
