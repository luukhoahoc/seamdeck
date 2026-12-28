import { ChevronRight, Code2, Copy, Maximize2, Minimize2, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { copyThen } from "../host/clipboard";
import { useT } from "../i18n";
import { loadMermaid } from "./mermaid";
import { type DiagramKind, type FileResult, type InsightApi, diagramKind, diagramTitle } from "./model";

/**
 * A diagram of the Map, drawn only when opened. Safe by construction (BR-I11): every picture is an
 * `<img>` (an image document runs no script), HTML goes into `<iframe sandbox="">`, Mermaid renders
 * at `securityLevel: "strict"`, Excalidraw becomes a static SVG here.
 */

type Out = { img: string } | { html: string } | { err: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
let mermaidTheme: "dark" | "neutral" | null = null;
const svgCache = new Map<string, string>();
const MAX_SVG_CACHE = 48;
let seq = 0;

function currentTheme(): "dark" | "neutral" {
  const hostTheme = document.documentElement.dataset.hostTheme;
  if (hostTheme === "light") return "neutral";
  if (hostTheme === "dark") return "dark";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "neutral";
}

async function renderMermaid(source: string): Promise<string> {
  const theme = currentTheme();
  const key = `${theme}:${source}`;
  const hit = svgCache.get(key);
  if (hit) {
    // Refresh insertion order for simple LRU eviction.
    svgCache.delete(key);
    svgCache.set(key, hit);
    return hit;
  }
  mermaidReady ??= loadMermaid().catch((e) => {
    mermaidReady = null;
    throw e;
  });
  const mermaid = await mermaidReady;
  if (mermaidTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme,
      fontFamily: "Inter, system-ui, sans-serif",
      // labels as SVG text: the picture is shown as an image, where HTML labels would not draw
      flowchart: { htmlLabels: false },
      htmlLabels: false,
    });
    mermaidTheme = theme;
  }
  const { svg } = await mermaid.render(`sd-mmd-${++seq}`, source);
  const out = naturalSize(svg);
  if (svgCache.size >= MAX_SVG_CACHE) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
  svgCache.set(key, out);
  return out;
}

/**
 * Mermaid draws `width="100%"`, so as an image it would stretch to the card and blow the text up.
 * Pin the size to the viewBox: 100% zoom is the drawn size, "Fit" only ever shrinks.
 */
export function naturalSize(svg: string): string {
  const vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!vb) return svg;
  return svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) => {
    const rest = attrs.replace(/\s(width|height)="[^"]*"/g, "").replace(/\sstyle="[^"]*"/, "");
    return `<svg${rest} width="${vb[1]}" height="${vb[2]}">`;
  });
}

interface ExEl {
  type: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  angle?: number;
  strokeColor?: string;
  backgroundColor?: string;
  strokeWidth?: number;
  points?: Array<[number, number]>;
  text?: string;
  fontSize?: number;
  textAlign?: string;
  isDeleted?: boolean;
}

/** Excalidraw scene → static SVG: shapes, lines, arrows, free draw and text. Nothing else runs. */
export function excalidrawSvg(source: string): string {
  const doc = JSON.parse(source) as { elements?: ExEl[]; appState?: { viewBackgroundColor?: string } };
  const els = (doc.elements ?? []).filter((e) => !e.isDeleted);
  if (!els.length) throw new Error("empty drawing");
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const grow = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const e of els) {
    if (e.points?.length) for (const [px, py] of e.points) grow(e.x + px, e.y + py);
    else {
      grow(e.x, e.y);
      grow(e.x + (e.width ?? 0), e.y + (e.height ?? 0));
    }
  }
  const pad = 16;
  const color = (c: string | undefined, d: string) => (c && /^(#[0-9a-f]{3,8}|transparent|[a-z]+)$/i.test(c) ? c : d);
  const parts = els.map((e) => {
    const stroke = color(e.strokeColor, "#1e1e1e");
    const fill = color(e.backgroundColor, "transparent");
    const sw = Math.max(0.5, Math.min(e.strokeWidth ?? 1.5, 8));
    const w = e.width ?? 0;
    const h = e.height ?? 0;
    const rot = e.angle ? ` transform="rotate(${(e.angle * 180) / Math.PI} ${e.x + w / 2} ${e.y + h / 2})"` : "";
    const base = `stroke="${stroke}" stroke-width="${sw}" fill="${fill}"${rot}`;
    switch (e.type) {
      case "rectangle":
        return `<rect x="${e.x}" y="${e.y}" width="${w}" height="${h}" rx="6" ${base}/>`;
      case "ellipse":
        return `<ellipse cx="${e.x + w / 2}" cy="${e.y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${base}/>`;
      case "diamond":
        return `<polygon points="${e.x + w / 2},${e.y} ${e.x + w},${e.y + h / 2} ${e.x + w / 2},${e.y + h} ${e.x},${e.y + h / 2}" ${base}/>`;
      case "line":
      case "arrow":
      case "freedraw": {
        const pts = (e.points ?? []).map(([px, py]) => `${e.x + px},${e.y + py}`).join(" ");
        const end = e.type === "arrow" ? ' marker-end="url(#a)"' : "";
        return `<polyline points="${pts}" stroke="${stroke}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"${end}/>`;
      }
      case "text": {
        const size = e.fontSize ?? 16;
        const anchor = e.textAlign === "center" ? "middle" : e.textAlign === "right" ? "end" : "start";
        const tx = anchor === "middle" ? e.x + w / 2 : anchor === "end" ? e.x + w : e.x;
        const lines = String(e.text ?? "").split("\n");
        return `<text x="${tx}" y="${e.y + size}" font-size="${size}" fill="${stroke}" text-anchor="${anchor}" font-family="Inter, system-ui, sans-serif"${rot}>${lines
          .map((l, i) => `<tspan x="${tx}" dy="${i ? size * 1.25 : 0}">${esc(l)}</tspan>`)
          .join("")}</text>`;
      }
      default:
        return "";
    }
  });
  const W = maxX - minX + pad * 2;
  const H = maxY - minY + pad * 2;
  const bg = color(doc.appState?.viewBackgroundColor, "#ffffff");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX - pad} ${minY - pad} ${W} ${H}" width="${W}" height="${H}"><defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs><rect x="${minX - pad}" y="${minY - pad}" width="${W}" height="${H}" fill="${bg}"/>${parts.join("")}</svg>`;
}

async function draw(kind: DiagramKind, f: FileResult): Promise<Out> {
  if ("base64" in f) return { img: `data:image/png;base64,${f.base64}` };
  if (kind === "svg") return { img: svgUrl(f.text) };
  if (kind === "html") return { html: f.text };
  if (kind === "excalidraw") return { img: svgUrl(excalidrawSvg(f.text)) };
  return { img: svgUrl(await renderMermaid(f.text)) };
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function DiagramCard(props: {
  api: Pick<InsightApi, "file">;
  path: string;
  /** Shown instead of the name made from the file name. */
  title?: string;
  open: boolean;
  onToggle: () => void;
  stamp: string;
}) {
  const t = useT();
  const name = props.path.split("/").pop() ?? props.path;
  const kind = diagramKind(name) ?? "mermaid";
  const title = props.title ?? diagramTitle(name);
  const [file, setFile] = useState<FileResult | null>(null);
  const [out, setOut] = useState<Out | null>(null);
  const [src, setSrc] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [max, setMax] = useState(false);
  const [copied, setCopied] = useState(false);
  const bodyId = useId();

  useEffect(() => {
    if (!props.open && !max) return;
    let live = true;
    props.api.file(props.path).then(
      async (f) => {
        if (!live) return;
        setFile(f);
        try {
          const o = await draw(kind, f);
          if (live) setOut(o);
        } catch (e) {
          if (live) setOut({ err: (e as Error).message || String(e) });
        }
      },
      (e) => live && setOut({ err: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [props.open, max, props.path, props.stamp, kind, props.api]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = props.open || max;
  const text = file && "text" in file ? file.text : null;
  const step = (d: number) => {
    const cur = zoom ?? 1;
    const i = ZOOMS.findIndex((z) => z >= cur);
    setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + d))] ?? 1);
  };

  return (
    <section className="sd-dg" data-max={max || undefined}>
      <header className="sd-dg-head">
        <button type="button" className="sd-dg-toggle" aria-expanded={open} aria-controls={bodyId} onClick={max ? () => setMax(false) : props.onToggle}>
          <ChevronRight className="sd-icon sd-icon-xs sd-caret" data-open={open} />
          <span className="sd-ellipsis">{title}</span>
          <span className="sd-tag">{kind}</span>
        </button>
        {open ? (
          <span className="sd-dg-tools">
            {out && "img" in out && !src ? (
              <>
                <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("ins.zoomOut")} title={t("ins.zoomOut")} onClick={() => step(-1)}>
                  <ZoomOut className="sd-icon" />
                </button>
                <button type="button" className="sd-btn sd-btn-ghost sd-dg-zoom sd-num" title={t("ins.fit")} onClick={() => setZoom(null)}>
                  {zoom == null ? t("ins.fit") : `${Math.round(zoom * 100)}%`}
                </button>
                <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={t("ins.zoomIn")} title={t("ins.zoomIn")} onClick={() => step(1)}>
                  <ZoomIn className="sd-icon" />
                </button>
              </>
            ) : null}
            {text != null ? (
              <>
                <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-pressed={src} aria-label={t("ins.source")} title={t("ins.source")} onClick={() => setSrc((s) => !s)}>
                  <Code2 className="sd-icon" />
                </button>
                <button
                  type="button"
                  className="sd-btn sd-btn-ghost sd-btn-icon"
                  aria-label={copied ? t("drawer.copied") : t("ins.copySource")}
                  title={copied ? t("drawer.copied") : t("ins.copySource")}
                  onClick={() => {
                    void copyThen(text, () => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1400);
                    });
                  }}
                >
                  <Copy className="sd-icon" />
                </button>
              </>
            ) : null}
            <button type="button" className="sd-btn sd-btn-ghost sd-btn-icon" aria-label={max ? t("drawer.collapse") : t("drawer.expand")} title={max ? t("drawer.collapse") : t("drawer.expand")} onClick={() => setMax((m) => !m)}>
              {max ? <Minimize2 className="sd-icon" /> : <Maximize2 className="sd-icon" />}
            </button>
          </span>
        ) : null}
      </header>
      {open ? (
        <div id={bodyId} className="sd-dg-body">
          {src && text != null ? (
            <pre className="sd-dg-src">{text}</pre>
          ) : !out ? (
            <div className="sd-skeleton sd-skeleton-block" />
          ) : "err" in out ? (
            <p className="sd-tone-bad sd-dg-err">{t("ins.diagramFailed", { message: out.err })}</p>
          ) : "html" in out ? (
            <iframe className="sd-dg-frame" title={name} sandbox="" src={`data:text/html;charset=utf-8,${encodeURIComponent(out.html)}`} />
          ) : (
            <div className="sd-dg-view" data-fit={zoom == null || undefined}>
              <img src={out.img} alt={title} style={zoom == null ? undefined : { width: `${zoom * 100}%`, maxWidth: "none" }} />
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
