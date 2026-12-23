import { CoreError, type HostPort } from "./port";

/** The slice of an MCP Apps `App` the host adapter needs; `src/mcp-app/full.tsx` wires the real one. */
export interface McpAppBridge {
  /** One server tool call, as the SDK returns it. */
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** Ask the embedding app to open a link in the system browser. */
  openLink(url: string): Promise<void>;
  /** Send text as the user's next chat message (`ui/message`). Only a host that accepts messages has it. */
  sendMessage?(text: string): Promise<void>;
  /** Put text in the chat box without sending it. Only a host that keeps drafts has it. */
  draftMessage?(text: string): Promise<void>;
  /** The embedding app's language tag, if it said one. */
  locale(): string | undefined;
  /** A host whose language can change under the page calls back on every change. */
  onLocale(cb: () => void): () => void;
}

export interface ToolResult {
  content?: Array<{ type?: string; text?: string }>;
  isError?: boolean;
}

interface Reply {
  result?: unknown;
  error?: { code: number; message: string; data?: { kind?: string } };
}

/**
 * Host for the whole Seamdeck app inside an MCP Apps host (Antigravity): core commands are the
 * `seamdeck_rpc` tool of the server that served this page. `id` is the host id the server runs
 * core as, so the write switches the user sets in Settings are the ones that apply here.
 */
export function mcpAppHost(bridge: McpAppBridge, id: string, project: string | null, pollMs = PROJECT_POLL_MS): HostPort {
  const { sendMessage, draftMessage } = bridge;
  const addToChat = draftMessage ?? sendMessage;
  let current = project;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  // The server's current repository is whatever the agent last named in `cwd`; follow it.
  const refresh = async () => {
    try {
      const info = await host.invoke<{ project: string | null }>("app.info");
      if (info.project && info.project !== current) {
        current = info.project;
        listeners.forEach((cb) => cb());
      }
    } catch {
      // the next tick tries again
    }
  };
  const wake = () => {
    if (!document.hidden) void refresh();
  };
  const host: HostPort = {
    id,
    // The page is the only surface. A plain `ui/message` sends the text, so without drafts the UI
    // asks first (BR-X04).
    capabilities: { surfaces: ["page"], composer: draftMessage ? "insert" : sendMessage ? "send" : "none", projectPicker: true },
    ...(addToChat ? { addToChat: (text: string) => addToChat.call(bridge, text) } : {}),
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const result = await bridge.callTool("seamdeck_rpc", { method, params }).catch((e: unknown) => {
        throw new CoreError(-32000, "Bridge", e instanceof Error ? e.message : "Seamdeck is unavailable");
      });
      const text = result.content?.find((part) => part.type === "text" && typeof part.text === "string")?.text;
      if (!text) throw new CoreError(-32000, "Bridge", "Seamdeck sent no reply");
      let reply: Reply;
      try {
        reply = JSON.parse(text) as Reply;
      } catch {
        throw new CoreError(-32000, "Bridge", text.slice(0, 200));
      }
      if (reply.error) throw new CoreError(reply.error.code, reply.error.data?.kind ?? "Error", reply.error.message);
      return reply.result as T;
    },
    openUrl(url) {
      if (!/^https?:\/\//i.test(url)) return;
      bridge.openLink(url).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
    },
    project: () => current,
    onProjectChange(cb) {
      listeners.add(cb);
      if (listeners.size === 1) {
        timer = setInterval(wake, pollMs);
        document.addEventListener("visibilitychange", wake);
        window.addEventListener("focus", wake);
      }
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) {
          clearInterval(timer);
          document.removeEventListener("visibilitychange", wake);
          window.removeEventListener("focus", wake);
        }
      };
    },
    locale: () => bridge.locale() || navigator.language || "en",
    onLocaleChange: bridge.onLocale,
  };
  return host;
}

/** How often a visible page asks which repository the agent is in. */
const PROJECT_POLL_MS = 3000;

/** The browser storage of a sandboxed MCP App frame throws; keep the page's small settings in memory. */
export function ensureStorage(win: Window = window): void {
  for (const key of ["localStorage", "sessionStorage"] as const) {
    try {
      win[key].getItem("seamdeck.probe");
    } catch {
      const data = new Map<string, string>();
      const memory: Storage = {
        get length() {
          return data.size;
        },
        clear: () => data.clear(),
        getItem: (k) => data.get(k) ?? null,
        key: (i) => [...data.keys()][i] ?? null,
        removeItem: (k) => void data.delete(k),
        setItem: (k, v) => void data.set(k, String(v)),
      };
      Object.defineProperty(win, key, { configurable: true, value: memory });
    }
  }
}
