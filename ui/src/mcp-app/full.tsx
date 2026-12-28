import { App as McpApp } from "@modelcontextprotocol/ext-apps";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../app/App";
import { RouteProvider, internalLink, memoryRoutes } from "../app/route";
import { HostProvider } from "../host/context";
import { ensureStorage, mcpAppHost, type McpAppBridge } from "../host/mcpApp";
import { inlineHeight } from "../host/mcpFrame";
import { applyHostLook } from "../host/mcpTheme";
import { HostI18nProvider } from "../i18n";
import { registerMermaidLoader } from "../insight/mermaid";
import "../styles.css";
import "../deck.css";

const ROUTE_KEY = "seamdeck.route";
const root = document.getElementById("app");
if (!root) throw new Error("Missing Seamdeck root");
const mount = root;

function say(text: string, detail = ""): void {
  const box = document.createElement("main");
  box.className = "sd-page sd-muted";
  box.textContent = text;
  if (detail) {
    const pre = document.createElement("pre");
    pre.textContent = detail;
    box.append(pre);
  }
  mount.replaceChildren(box);
}

function unwrap<T>(res: { content?: Array<{ type?: string; text?: string }>; structuredContent?: unknown }): { result?: T; error?: { message: string } } {
  if (res.structuredContent && typeof res.structuredContent === "object") {
    return res.structuredContent as { result?: T; error?: { message: string } };
  }
  const text = res.content?.find((p) => p.type === "text")?.text ?? "";
  return JSON.parse(text) as { result?: T; error?: { message: string } };
}

/** Execute the lazily fetched Mermaid IIFE under `script-src 'unsafe-inline'` (zero network, CSP-safe). */
function evalMermaidBundle(code: string): typeof import("mermaid").default {
  const el = document.createElement("script");
  el.textContent = code;
  document.head.append(el);
  el.remove();
  const mod = (globalThis as Record<string, unknown>).__seamdeckMermaidMod as { default?: typeof import("mermaid").default } | undefined;
  if (!mod?.default) throw new Error("Mermaid lazy bundle did not initialize");
  return mod.default;
}

const anyObjectSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "seamdeck",
    validate: (value: unknown) => ({ value: (value && typeof value === "object" ? value : {}) as { isError?: boolean } }),
  },
};

async function start(): Promise<void> {
  // The view fills the host's frame, so the page does not measure its own height; it only asks an
  // inline host for a working one (`inlineHeight`).
  const app = new McpApp({ name: "Seamdeck", version: "0.10.0" }, {}, { strict: true, autoResize: false });
  const listeners = new Set<() => void>();
  const look = () => {
    const ctx = app.getHostContext();
    if (!ctx) return;
    applyHostLook(ctx);
    const height = inlineHeight(ctx);
    if (height) void app.sendSizeChanged({ height });
  };
  // Register host handlers before connecting so no initial notification is missed.
  app.onhostcontextchanged = () => {
    look();
    listeners.forEach((cb) => cb());
  };
  await app.connect();
  look();

  const call: McpAppBridge["callTool"] = (name, args) => app.callServerTool({ name, arguments: args });
  const [infoRaw, savedRaw] = await Promise.all([
    call("seamdeck_rpc", { method: "app.info", params: {} }),
    call("seamdeck_rpc", { method: "ui.state.get", params: {} }).catch(() => null),
  ]);
  const infoReply = unwrap<{ host: string; project: string | null; hasMermaid?: boolean }>(infoRaw);
  if (!infoReply.result) throw new Error(infoReply.error?.message ?? "Seamdeck did not say which host it is.");

  const initialState: Record<string, string> = {};
  if (savedRaw) {
    try {
      const parsed = unwrap<{ state?: Record<string, unknown> }>(savedRaw);
      for (const [k, v] of Object.entries(parsed.result?.state ?? {})) {
        if (typeof v === "string") initialState[k] = v;
      }
    } catch {
      // ignore unreadable saved state
    }
  }
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  const persistState = (snapshot: Record<string, string>) => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      void call("seamdeck_rpc", { method: "ui.state.set", params: { state: snapshot } }).catch(() => undefined);
    }, 250);
  };
  ensureStorage(window, { initial: initialState, onChange: persistState });

  const message = async (text: string, meta?: Record<string, unknown>) => {
    const params = { role: "user" as const, content: [{ type: "text" as const, text }], ...(meta ? { _meta: meta } : {}) };
    const r = await app.sendMessage(params);
    if (r.isError) throw new Error("The host refused the message");
  };
  const takes = app.getHostCapabilities();
  const drafts = (takes?.experimental?.["openai/message"] as { draft?: unknown } | undefined)?.draft;
  const isAgy = infoReply.result.host === "antigravity";
  const hasContext = Boolean(takes?.updateModelContext);

  const host = mcpAppHost(
    {
      callTool: call,
      openLink: async (url) => {
        const r = await app.openLink({ url });
        if (r.isError) throw new Error("The host refused the link");
      },
      ...(isAgy
        ? {
            openWorkspaceFile: async (absPath: string) => {
              try {
                const uri = absPath.startsWith("file://") ? absPath : `file://${encodeURI(absPath)}`;
                const r = (await app.request(
                  { method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri } },
                  anyObjectSchema,
                )) as { isError?: boolean };
                return !r.isError;
              } catch {
                return false;
              }
            },
          }
        : {}),
      ...(hasContext
        ? {
            attachContext: async (label: string, text: string) => {
              await app.updateModelContext({
                content: [{ type: "text", text, _meta: { "com.google.antigravity/ui": { label } } }],
              });
            },
          }
        : {}),
      ...(takes?.message ? { sendMessage: (text: string) => message(text) } : {}),
      ...(takes?.message && isAgy
        ? {
            startChat: (text: string) =>
              message(text, { "com.google.antigravity/message": { target: "new" } }),
          }
        : {}),
      ...(drafts ? { draftMessage: (text: string) => message(text, { "openai/message": { send: false } }) } : {}),
      locale: () => app.getHostContext()?.locale,
      onLocale(cb) {
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    },
    infoReply.result.host,
    infoReply.result.project,
  );

  if (infoReply.result.hasMermaid) {
    registerMermaidLoader(async () => {
      const { code } = await host.invoke<{ code: string }>("app.mermaid");
      return evalMermaidBundle(code);
    });
  }

  document.documentElement.lang = host.locale();
  let startRoute = "";
  try {
    startRoute = localStorage.getItem(ROUTE_KEY) ?? "";
  } catch {
    startRoute = "";
  }
  const routes = memoryRoutes(startRoute);
  routes.subscribe(() => {
    try {
      localStorage.setItem(ROUTE_KEY, routes.get());
    } catch {
      // ignore
    }
  });
  const scope = document.createElement("div");
  scope.addEventListener("click", (e) => internalLink(e, routes));
  mount.replaceChildren(scope);
  createRoot(scope).render(
    <StrictMode>
      <HostProvider host={host}>
        <HostI18nProvider host={host}>
          <RouteProvider store={routes}>
            <App />
          </RouteProvider>
        </HostI18nProvider>
      </HostProvider>
    </StrictMode>,
  );
}

start().catch((e: unknown) => say("Seamdeck could not start.", e instanceof Error ? e.message : String(e)));
