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
import "../styles.css";
import "../deck.css";

/**
 * Entry of the full Seamdeck page inside an MCP Apps host. Antigravity opens it full width from
 * Plugins (or in the side panel); the page reaches core only through the server's `seamdeck_rpc`
 * tool, so no network, storage or file access is needed from the sandbox.
 */
ensureStorage();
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

async function start(): Promise<void> {
  say("Connecting to Seamdeck…");
  // The view fills the host's frame, so the page does not measure its own height; it only asks an
  // inline host for a working one (`inlineHeight`).
  const app = new McpApp({ name: "Seamdeck", version: "0.6.0" }, {}, { strict: true, autoResize: false });
  await app.connect();
  const call: McpAppBridge["callTool"] = (name, args) => app.callServerTool({ name, arguments: args });
  const info = await call("seamdeck_rpc", { method: "app.info", params: {} });
  const text = info.content?.find((p) => p.type === "text")?.text ?? "";
  const reply = JSON.parse(text) as { result?: { host: string; project: string | null }; error?: { message: string } };
  if (!reply.result) throw new Error(reply.error?.message ?? "Seamdeck did not say which host it is.");
  const listeners = new Set<() => void>();
  // Look like the app around the page, now and when the user switches its theme.
  const look = () => {
    const ctx = app.getHostContext();
    if (!ctx) return;
    applyHostLook(ctx);
    const height = inlineHeight(ctx);
    if (height) void app.sendSizeChanged({ height });
  };
  look();
  const message = async (text: string, meta?: Record<string, unknown>) => {
    const params = { role: "user" as const, content: [{ type: "text" as const, text }], ...(meta ? { _meta: meta } : {}) };
    const r = await app.sendMessage(params);
    if (r.isError) throw new Error("The host refused the message");
  };
  // ChatGPT can also put text in the chat box without sending it (`openai/message`).
  const takes = app.getHostCapabilities();
  const drafts = (takes?.experimental?.["openai/message"] as { draft?: unknown } | undefined)?.draft;
  app.onhostcontextchanged = () => {
    look();
    listeners.forEach((cb) => cb());
  };
  const host = mcpAppHost(
    {
      callTool: call,
      openLink: async (url) => {
        const r = await app.openLink({ url });
        if (r.isError) throw new Error("The host refused the link");
      },
      ...(takes?.message ? { sendMessage: (text: string) => message(text) } : {}),
      ...(drafts ? { draftMessage: (text: string) => message(text, { "openai/message": { send: false } }) } : {}),
      locale: () => app.getHostContext()?.locale,
      onLocale(cb) {
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    },
    reply.result.host,
    reply.result.project,
  );
  document.documentElement.lang = host.locale();
  const routes = memoryRoutes();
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
