// Build the bundles:
//   dist/{index.html, favicon.svg, seamdeck.js, seamdeck.css}  the web page (`seamdeck web`)
//   dist/codex/{seamdeck.js, seamdeck.css, mermaid.js}  injected into Codex desktop (`seamdeck serve --codex`)
//   dist/openchamber/{panel/main.js, panel/main.css, service/main.js}  the OpenChamber extension (build/package-openchamber.sh)
import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { scopeCss } from "./scope-css.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist/codex`, { recursive: true });

const common = {
  absWorkingDir: root,
  bundle: true,
  minify: true,
  alias: { "@schema": "../schema/ts" },
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "info",
};

await build({
  ...common,
  entryPoints: { seamdeck: "src/web/main.tsx" },
  format: "esm",
  // Mermaid (Insight's Map) is a lazy chunk: loaded the first time a diagram is opened.
  splitting: true,
  chunkNames: "chunk-[hash]",
  target: "es2022",
  sourcemap: true,
  outdir: "dist",
});
await copyFile(`${root}src/web/index.html`, `${root}dist/index.html`);
await copyFile(`${root}src/web/favicon.svg`, `${root}dist/favicon.svg`);

// Codex: one classic script (CDP evaluates it, there is no module loader), Mermaid as a second
// script, and the stylesheet scoped to `.sd-scope` so neither page restyles the other.
const codex = {
  name: "codex",
  setup(b) {
    b.onResolve({ filter: /^\.\/mermaid$/ }, (a) =>
      a.importer.endsWith("Diagram.tsx") ? { path: `${root}src/codex/mermaid.ts` } : undefined,
    );
    b.onLoad({ filter: /\.css$/ }, async (a) => ({ contents: scopeCss(await readFile(a.path, "utf8")), loader: "css" }));
  },
};
await build({
  ...common,
  entryPoints: { seamdeck: "src/codex/main.tsx" },
  format: "iife",
  target: ["es2022", "chrome120"],
  outdir: "dist/codex",
  plugins: [codex],
});
await build({
  ...common,
  entryPoints: { mermaid: "src/codex/mermaid-global.ts" },
  format: "iife",
  target: "es2022",
  outdir: "dist/codex",
});
// The script core injects first: rail button, surfaces, bridge (hosts/codex/host.js).
await copyFile(`${root}../hosts/codex/host.js`, `${root}dist/codex/host.js`);

// The Hermes SDK loads one ESM file and shares its own React with the plugin.
const hermes = `${root}dist/hermes/seamdeck`;
await build({
  ...common,
  entryPoints: { plugin: "src/hermes/plugin.tsx" },
  format: "esm",
  target: "es2022",
  external: ["@hermes/plugin-sdk", "react", "react/jsx-runtime"],
  outdir: `${hermes}/desktop`,
  plugins: [{
    name: "hermes-scoped-css",
    setup(b) {
      b.onResolve({ filter: /^virtual:seamdeck-scoped-css$/ }, (a) => ({ path: a.path, namespace: "seamdeck-css" }));
      b.onLoad({ filter: /.*/, namespace: "seamdeck-css" }, async () => {
        const [base, deck, theme] = await Promise.all(
          ["styles.css", "deck.css", "hermes/theme.css"].map((name) => readFile(`${root}src/${name}`, "utf8")),
        );
        return { contents: `${scopeCss(`${base}\n${deck}`)}\n${theme}`, loader: "text" };
      });
    },
  }],
});
const entry = await readFile(`${root}../hosts/hermes/plugin_api.py`, "utf8");
await mkdir(`${hermes}/dashboard`, { recursive: true });
await writeFile(`${hermes}/plugin.yaml`, "name: seamdeck\nversion: 0.5.5\ndescription: Work and Insight backed by the local Seamdeck daemon\n");
await writeFile(`${hermes}/__init__.py`, '"""Seamdeck Hermes plugin entrypoint."""\n\n\ndef register(ctx) -> None:\n    """Expose Seamdeck through its dashboard API and desktop contribution."""\n    return None\n');
await writeFile(`${hermes}/dashboard/manifest.json`, JSON.stringify({ name: "seamdeck", api: "plugin_api.py" }) + "\n");
// FastAPI is supplied by Hermes, not a runtime dependency of the repository's shim.
await writeFile(`${hermes}/dashboard/plugin_api.py`, `${entry}\nfrom fastapi import APIRouter\n\nrouter = APIRouter()\nrouter.post("/rpc")(dispatch)\n`);
// VS Code: one standalone IIFE for the extension webview.
await mkdir(`${root}dist/vscode`, { recursive: true });
await build({
  ...common,
  entryPoints: { seamdeck: "src/vscode/main.tsx" },
  format: "iife",
  target: ["es2022", "chrome120"],
  outdir: "dist/vscode",
});

// OpenChamber: the panel is one standalone IIFE in a sandboxed iframe (the page and the phone tab
// reuse it); the service is a Node bundle that pulls in the VS Code adapter's socket client, so the
// package folder (`build/package-openchamber.sh`) needs nothing outside itself.
await mkdir(`${root}dist/openchamber/panel`, { recursive: true });
await build({
  ...common,
  entryPoints: { main: "src/openchamber/main.tsx" },
  format: "iife",
  target: ["es2022", "chrome120"],
  outdir: "dist/openchamber/panel",
});
await build({
  ...common,
  entryPoints: { main: "../hosts/openchamber/service/main.js" },
  platform: "node",
  format: "cjs",
  target: "node22",
  outdir: "dist/openchamber/service",
});
