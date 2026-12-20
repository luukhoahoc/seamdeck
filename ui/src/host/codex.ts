import { copyText } from "./clipboard";
import { CoreError, type HostPort, type LegacyWork } from "./port";

/**
 * What `hosts/codex/host.js` (the script seamdeck injects into Codex desktop) hands the UI. It only
 * moves messages: every rule stays in core (BR-X08).
 */
export interface CodexBridge {
  /** One message to `seamdeck serve` over the CDP binding. `rpc` runs a core command. */
  call(cmd: string, args: Record<string, unknown>): Promise<unknown>;
  /** Puts text in Codex's chat box without sending it; false when no chat box is open. */
  addToChat(text: string): Promise<boolean>;
  /** Root of the project Codex has open, as last read. */
  project(): string | null;
  onProject(cb: () => void): () => void;
  /** Codex's language, live from `<html lang>`; `onLocale` calls back when the user switches it. */
  locale(): string;
  onLocale?(cb: () => void): () => void;
  /** Whether the page covers Codex (`page`) or sits in a strip on its right (`panel`). */
  surface?: { mode(): "page" | "panel"; toggle(): void; onChange(cb: () => void): () => void };
}

const LEGACY = { connections: "omp.work.connections", views: "omp.work.views", active: "omp.work.active" } as const;

function json(raw: string | null): unknown {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** The Codex host: core is `seamdeck serve`, reached through the CDP binding (Codex's CSP blocks localhost). */
export function codexHost(bridge: CodexBridge, store: Storage | null = globalThis.localStorage ?? null): HostPort {
  return {
    id: "codex",
    capabilities: { surfaces: ["page", "pane"], composer: "insert", projectPicker: true },
    async invoke<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      try {
        return (await bridge.call("rpc", { method, params })) as T;
      } catch (e) {
        const err = e as { code?: number; kind?: string; message?: string };
        if (typeof err?.kind === "string") throw new CoreError(err.code ?? -32000, err.kind, err.message ?? err.kind);
        throw new CoreError(-32000, "Bridge", (e as Error)?.message ?? String(e));
      }
    },
    async addToChat(text: string) {
      // No chat box open (a settings page): the text still ends up somewhere the user can paste it.
      if (!(await bridge.addToChat(text))) await copyText(text);
    },
    openUrl(url: string, external: boolean) {
      if (!/^https?:\/\//i.test(url)) return;
      // Codex opens window.open links in its own browser pane; Shift/Ctrl/Cmd+click asks for the system one (BR-X05).
      if (external) void bridge.call("codex.open", { url }).catch(() => window.open(url, "_blank", "noopener"));
      else window.open(url, "_blank", "noopener");
    },
    // The Codex plugins kept their views in Codex's localStorage under omp's keys (AC-W07).
    async legacyWork(): Promise<LegacyWork | null> {
      const raw = store?.getItem(LEGACY.connections) ?? null;
      if (!store || raw == null) return null;
      return { connections: json(raw), views: json(store.getItem(LEGACY.views)), active: json(store.getItem(LEGACY.active)) };
    },
    project: () => bridge.project(),
    onProjectChange: (cb) => bridge.onProject(cb),
    locale: () => bridge.locale(),
    ...(bridge.onLocale ? { onLocaleChange: (cb: () => void) => bridge.onLocale!(cb) } : {}),
    ...(bridge.surface
      ? {
          surface: {
            get mode() {
              return bridge.surface!.mode();
            },
            toggle: () => bridge.surface!.toggle(),
          },
          onSurfaceChange: (cb: () => void) => bridge.surface!.onChange(cb),
        }
      : {}),
  };
}
