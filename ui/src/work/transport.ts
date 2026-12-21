import type { Connection } from "@schema/Connection";
import type { View } from "@schema/View";
import type { HostPort } from "../host/port";

/** A view joined with its connection: what every adapter takes (connection fields, then the view's). */
export type Target = Omit<Connection, "id" | "name"> &
  View & { connName: string };

export function resolve(view: View | undefined, conns: Connection[]): Target | null {
  const c = conns.find((x) => x.id === view?.connId);
  if (!view || !c) return null;
  return { platform: c.platform, via: c.via, host: c.host, tokenEnv: c.tokenEnv, connName: c.name, ...view };
}

/** One tracker request. Core checks it (read/write guard, token binding) before it runs. */
export type Req =
  /** `stdin`: the JSON body of an `--input -` call (nested bodies -f cannot express). */
  | { kind: "cli"; tool: "glab" | "gh"; args: string[]; stdin?: string }
  | { kind: "http"; url: string; method: string; auth: "bearer" | "private-token" | "plain"; tokenEnv: string; body: string | null };

export type Run = (req: Req) => Promise<string>;
export type ListCacheMode = "prefer" | "refresh";
type WorkOutput = { output: string; stale?: true };

/** The transport over HostPort: `work.cli` / `work.http` (spec 4.4). The token never passes here. */
export function runner(host: HostPort, listCache?: ListCacheMode, onStale?: () => void): Run {
  const cache = listCache ? { listCache } : {};
  return async (req) => {
    const r =
      req.kind === "cli"
        ? await host.invoke<WorkOutput>("work.cli", { tool: req.tool, args: req.args, ...(req.stdin == null ? {} : { stdin: req.stdin }), ...cache })
        : await host.invoke<WorkOutput>("work.http", {
            url: req.url,
            method: req.method,
            auth: req.auth,
            tokenEnv: req.tokenEnv,
            ...(req.body == null ? {} : { body: req.body }),
            ...cache,
          });
    if (r.stale === true) onStale?.();
    return r.output;
  };
}

/** Like `runner`, but a read returns its raw bytes as base64 (an image upload). */
export function runBytes(host: HostPort): Run {
  return async (req) => {
    const r =
      req.kind === "cli"
        ? await host.invoke<{ output: string }>("work.cli", { tool: req.tool, args: req.args, encoding: "base64" })
        : await host.invoke<{ output: string }>("work.http", { url: req.url, method: req.method, auth: req.auth, tokenEnv: req.tokenEnv, encoding: "base64" });
    return r.output;
  };
}

/** `https://` for a tracker host; `http://` only for a loopback mock (core allows the same). */
export function origin(host: string, fallback: string): string {
  const h = host || fallback;
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h);
  return `${loopback ? "http" : "https"}://${h}`;
}

export function parseJson<T = unknown>(text: string): T {
  const v = JSON.parse(text) as { errors?: Array<{ message: string }> };
  if (v && Array.isArray(v.errors) && v.errors.length) throw new Error(v.errors.map((e) => e.message).join("; "));
  return v as T;
}

/** Usernames of a view's team: comma/space separated, "@" optional. */
export function members(v: { members: string }): string[] {
  return [...new Set(v.members.split(/[\s,]+/).map((s) => s.replace(/^@/, "")).filter(Boolean))];
}
