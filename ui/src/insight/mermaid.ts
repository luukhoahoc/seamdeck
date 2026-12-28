type MermaidApi = typeof import("mermaid").default;
type Loader = () => Promise<MermaidApi>;

let customLoader: Loader | null = null;
let cached: Promise<MermaidApi> | null = null;

/** Hosts that split Mermaid out of the main HTML (MCP App) register a lazy loader here. */
export function registerMermaidLoader(loader: Loader): void {
  customLoader = loader;
  cached = null;
}

/** Mermaid, loaded the first time a diagram is drawn (a lazy chunk on the web page). */
export const loadMermaid = (): Promise<MermaidApi> => {
  cached ??= (customLoader ? customLoader() : import("mermaid").then((m) => m.default)).catch((e) => {
    cached = null;
    throw e;
  });
  return cached;
};
