/**
 * HostPort (spec 4.3): the only way the UI reaches its host. Every host adapter (omp, Hermes,
 * MCP App, web) implements this; the UI never touches a host's own globals (BR-X01).
 */
export interface HostPort {
  /** Stable host id: omp, codex, hermes, antigravity, claude-desktop, mcp, web. Capabilities in work.json are keyed by it. */
  readonly id: string;
  readonly capabilities: HostCapabilities;
  /** Run one core command (spec 4.4). Rejects with a {@link CoreError}. */
  invoke<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  /** Put text in the chat composer without sending (BR-X04). Absent: copy to clipboard. */
  addToChat?(text: string): Promise<void>;
  openUrl(url: string, external: boolean): void;
  /** Copy on the user's own machine when the page's clipboard is blocked (a sandboxed frame): the host knows where the user is. */
  copy?(text: string): Promise<void>;
  /**
   * Views saved by the host before seamdeck (omp's localStorage), raw. Only a host that kept them
   * implements this; core imports them once, when work.json does not exist yet (AC-W07).
   */
  legacyWork?(): Promise<LegacyWork | null>;
  /** Root of the project open in the host, if any. */
  project(): string | null;
  /** BCP 47 tag of the host app's language, e.g. "vi-VN". The UI speaks en, vi or zh (BR-X06). */
  locale(): string;
  /** A host whose language can change under the page calls back on every change. */
  onLocaleChange?(cb: () => void): () => void;
  /** A host whose open project changes under the page (MCP App) calls back on every change. */
  onProjectChange?(cb: () => void): () => void;
  /** A host that tracks server-side insight mutations calls back when the revision advances. */
  onRevisionChange?(cb: () => void): () => void;
  /** Open a local workspace file inside the host IDE (e.g. Antigravity aux pane fileView). */
  openWorkspaceFile?(absPath: string): Promise<boolean>;
  /** Attach a named context block to the user's next conversation message (MCP Apps). */
  attachContext?(label: string, text: string): Promise<void>;
  /** Start a background conversation with the given prompt (Antigravity message target: "new"). */
  startChat?(text: string): Promise<void>;
  /**
   * A host that can show the page both as a full page and as a side panel beside the chat
   * (Hermes). `mode` is where this page is now; `toggle` moves it to the other one.
   */
  surface?: { readonly mode: "page" | "panel"; toggle(): void };
}

export interface LegacyWork {
  connections: unknown;
  views: unknown;
  active: unknown;
}

export interface HostCapabilities {
  surfaces: Array<"page" | "pane" | "inline">;
  /** insert: places text in the composer; send: can only send (MCP `ui/message`); none. */
  composer: "insert" | "send" | "none";
  /** The bridge permits explicit local project selection outside the current workspace. */
  projectPicker?: boolean;
}

/** A JSON-RPC error from core. `kind` is stable; `message` is safe to show. */
export class CoreError extends Error {
  constructor(
    readonly code: number,
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = "CoreError";
  }
}
