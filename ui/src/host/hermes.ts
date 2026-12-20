import { CoreError, type HostPort } from "./port";

interface HermesBridge {
  request(message: { jsonrpc: "2.0"; id: number; method: string; params: Record<string, unknown> }): Promise<unknown>;
  project(): string | null;
  onProject(cb: () => void): () => void;
  locale(): string;
  onLocale(cb: () => void): () => void;
  insert(text: string): Promise<boolean>;
  open(url: string, external: boolean): void;
  /** Where this page lives and how to move it to the other surface (page or side panel). */
  surface?: { mode: "page" | "panel"; toggle(): void };
}

export function hermesHost(bridge: HermesBridge): HostPort {
  let id = 0;
  return {
    id: "hermes",
    capabilities: { surfaces: ["page"], composer: "insert", projectPicker: true },
    async invoke<T>(method: string, params: Record<string, unknown> = {}) {
      const requestId = ++id;
      const response = await bridge.request({ jsonrpc: "2.0", id: requestId, method, params }).catch((error: unknown) => {
        throw new CoreError(-32000, "Bridge", error instanceof Error ? error.message : "Hermes plugin is unavailable");
      }) as { id?: number; result?: T; error?: { code: number; message: string; data?: { kind?: string } } } | null;
      if (response?.id !== requestId) throw new CoreError(-32000, "Bridge", "Unexpected reply from Seamdeck");
      if (response.error) {
        const { code, message, data } = response.error;
        throw new CoreError(code, data?.kind ?? "Error", message);
      }
      return response.result as T;
    },
    async addToChat(text) {
      if (!(await bridge.insert(text))) {
        throw new CoreError(-32000, "ComposerUnavailable", "The target Hermes chat is not ready. Open it and try again.");
      }
    },
    openUrl(url, external) {
      if (/^https?:\/\//i.test(url)) bridge.open(url, external);
    },
    project: bridge.project,
    onProjectChange: bridge.onProject,
    locale: bridge.locale,
    onLocaleChange: bridge.onLocale,
    ...(bridge.surface ? { surface: bridge.surface } : {}),
  };
}
