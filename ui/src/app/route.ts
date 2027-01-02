import { createContext, createElement, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from "react";

/**
 * Where the user is: `#/v/<viewId>?layout=board&q=..&open=<id>` or `#/settings/<tab>`. A page of its
 * own (web) keeps it in the URL hash so a reload or a shared link lands on the same view; a host
 * that embeds the UI in its own page (Codex) keeps it in memory, never touching the host's URL.
 */
export type Route =
  | { page: "home" }
  | { page: "settings"; tab: string | null }
  | { page: "today"; params: URLSearchParams }
  | { page: "release"; params: URLSearchParams }
  | { page: "view"; id: string; params: URLSearchParams }
  | { page: "insight"; params: URLSearchParams };

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "settings") return { page: "settings", tab: parts[1] ?? null };
  if (parts[0] === "today" || parts[0] === "release") return { page: parts[0], params: new URLSearchParams(query) };
  if (parts[0] === "insight") return { page: "insight", params: new URLSearchParams(query) };
  if (parts[0] === "v" && parts[1]) return { page: "view", id: parts[1], params: new URLSearchParams(query) };
  return { page: "home" };
}

export function viewHref(id: string, params?: URLSearchParams | Record<string, string>): string {
  const q = new URLSearchParams(params);
  for (const [k, v] of [...q.entries()]) if (!v) q.delete(k);
  const s = q.toString();
  return `#/v/${encodeURIComponent(id)}${s ? `?${s}` : ""}`;
}

/** `#/<page>` with some parameters changed; null or "" removes one. */
export function pageHref(page: "today" | "release" | "insight", params: URLSearchParams, patch: Record<string, string | null>): string {
  const q = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) if (v == null || v === "") q.delete(k);
    else q.set(k, v);
  const s = q.toString();
  return `#/${page}${s ? `?${s}` : ""}`;
}

/** Holds the current `#/...` href. */
export interface RouteStore {
  get(): string;
  subscribe(cb: () => void): () => void;
  go(href: string, replace: boolean): void;
}

export const hashRoutes: RouteStore = {
  get: () => window.location.hash,
  subscribe: (cb) => {
    window.addEventListener("hashchange", cb);
    return () => window.removeEventListener("hashchange", cb);
  },
  go: (href, replace) => {
    if (replace) {
      window.history.replaceState(null, "", href);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else window.location.hash = href.replace(/^#/, "");
  },
};

/** Routes kept in memory, with a back stack of its own. */
export function memoryRoutes(start = ""): RouteStore & { back(): boolean } {
  let stack = [start];
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((cb) => cb());
  return {
    get: () => stack[stack.length - 1] ?? "",
    subscribe: (cb) => (subs.add(cb), () => void subs.delete(cb)),
    go: (href, replace) => {
      stack = replace ? [...stack.slice(0, -1), href] : [...stack.slice(-49), href];
      emit();
    },
    back: () => {
      if (stack.length < 2) return false;
      stack = stack.slice(0, -1);
      emit();
      return true;
    },
  };
}

const Routes = createContext<RouteStore>(hashRoutes);

export function RouteProvider({ store, children }: { store: RouteStore; children: ReactNode }) {
  return createElement(Routes.Provider, { value: store }, children);
}

export function useRoute(): [Route, (href: string, replace?: boolean) => void] {
  const store = useContext(Routes);
  const hash = useSyncExternalStore(store.subscribe, store.get);
  const go = useCallback((href: string, replace = false) => store.go(href, replace), [store]);
  // Same object until the hash changes: effects keyed on the route must not run on every render.
  const route = useMemo(() => parseRoute(hash), [hash]);
  return [route, go];
}

/** For a host page that keeps routes in memory: `<a href="#/...">` clicks go to the store, not the URL. */
export function internalLink(e: { target: EventTarget | null; defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void }, store: RouteStore): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  const href = a?.getAttribute("href");
  if (!href?.startsWith("#")) return;
  e.preventDefault();
  store.go(href, false);
}
