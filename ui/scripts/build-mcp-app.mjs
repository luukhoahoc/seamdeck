import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const outDir = `${root}dist/mcp-app`;
await mkdir(outDir, { recursive: true });
const englishLocalePlugin = {
  name: "english-zod-locale-only",
  setup(build) {
    build.onLoad({ filter: /zod[\\/]v4[\\/]locales[\\/]index\\.js$/ }, () => ({
      contents: "export { default } from './en.js';",
      loader: "js",
      resolveDir: dirname(require.resolve("zod/v4/locales/en.js", { paths: [root] })),
    }));
  },
};
const result = await build({ absWorkingDir: root, plugins: [englishLocalePlugin], charset: "utf8", entryPoints: ["src/mcp-app/entry.ts"], bundle: true, minify: true, write: false, outfile: "bundle.js", format: "iife", platform: "browser", target: "es2022", legalComments: "none", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "info" });
const js = result.outputFiles[0]?.text;
const css = await readFile(`${root}src/mcp-app/style.css`, "utf8");
if (!js) throw new Error("esbuild did not produce the MCP App bundle");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>Seamdeck Insight</title><style>${css}</style></head><body><div id="app"></div><script>${js}</script></body></html>`;
await writeFile(`${outDir}/insight.html`, html);
console.log(`Built ${outDir}/insight.html (${Buffer.byteLength(html)} bytes)`);

// Split Mermaid into a separate lazy bundle (`mermaid.js`) so the initial MCP App HTML drops
// from ~7 MiB to ~1.4 MiB and parses ~5x faster when opening Seamdeck in Antigravity.
const stubMermaidPlugin = {
  name: "external-mermaid",
  setup(b) {
    b.onResolve({ filter: /^mermaid$/ }, () => ({ path: "mermaid", namespace: "ext-mermaid" }));
    b.onLoad({ filter: /.*/, namespace: "ext-mermaid" }, () => ({
      contents: "export default null;",
      loader: "js",
    }));
  },
};
const APP_MAX = 8 * 1024 * 1024; // the server refuses a larger file (Antigravity's own cap is 10 MiB)
const MERMAID_MAX = 10 * 1024 * 1024;
const app = await build({
  absWorkingDir: root,
  plugins: [englishLocalePlugin, stubMermaidPlugin],
  alias: { "@schema": "../schema/ts" },
  charset: "utf8",
  entryPoints: { app: "src/mcp-app/full.tsx" },
  bundle: true,
  minify: true,
  write: false,
  outdir: "app-out",
  format: "iife",
  platform: "browser",
  target: "es2022",
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "info",
});
const text = (ext) => app.outputFiles.find((f) => f.path.endsWith(ext))?.text;
const appJs = text(".js");
const appCss = text(".css");
if (!appJs || !appCss) throw new Error("esbuild did not produce the Seamdeck app bundle");
// A literal `</script` inside the inlined script would end it early.
const safe = appJs.replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
const bootCss = "html,body{margin:0;height:100%;background:var(--color-background-primary,#0f1115);color:var(--color-text-primary,#e6edf3);font-family:var(--font-sans,system-ui,sans-serif)}.sd-boot{display:flex;height:100%;align-items:center;justify-content:center;gap:10px;opacity:.72;font-size:13px}.sd-boot-dot{width:8px;height:8px;border-radius:999px;background:currentColor;animation:sd-pulse 1s ease-in-out infinite}@keyframes sd-pulse{0%,100%{opacity:.25}50%{opacity:.9}}";
const appHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>Seamdeck</title><style>${bootCss}${appCss}</style></head><body><div id="app"><main class="sd-boot"><span class="sd-boot-dot"></span><span>Seamdeck</span></main></div><script>${safe}</script></body></html>`;
const appBytes = Buffer.byteLength(appHtml);
if (appBytes > APP_MAX) throw new Error(`Seamdeck app is ${appBytes} bytes, over the ${APP_MAX} byte limit`);
await writeFile(`${outDir}/seamdeck.html`, appHtml);
console.log(`Built ${outDir}/seamdeck.html (${appBytes} bytes of ${APP_MAX})`);

const mmd = await build({
  absWorkingDir: root,
  entryPoints: { mermaid: "src/insight/mermaid-bundle.ts" },
  bundle: true,
  minify: true,
  write: false,
  outdir: "mmd-out",
  format: "iife",
  globalName: "__seamdeckMermaidMod",
  platform: "browser",
  target: "es2022",
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "info",
});
const mmdJs = mmd.outputFiles.find((f) => f.path.endsWith(".js"))?.text;
if (!mmdJs) throw new Error("esbuild did not produce the Mermaid lazy bundle");
const mmdBytes = Buffer.byteLength(mmdJs);
if (mmdBytes > MERMAID_MAX) throw new Error(`Mermaid bundle is ${mmdBytes} bytes, over the ${MERMAID_MAX} byte limit`);
await writeFile(`${outDir}/mermaid.js`, mmdJs);
console.log(`Built ${outDir}/mermaid.js (${mmdBytes} bytes of ${MERMAID_MAX})`);
