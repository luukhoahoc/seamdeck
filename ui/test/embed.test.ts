import { describe, expect, it } from "vitest";
import { memoryRoutes, parseRoute } from "../src/app/route";
import { scopeCss } from "../scripts/scope-css.mjs";

describe("routes in memory", () => {
  it("never touch the host page's URL", () => {
    const before = window.location.href;
    const r = memoryRoutes("#/insight");
    r.go("#/v/a?layout=board", false);
    r.go("#/settings/hosts", true);
    expect(parseRoute(r.get())).toEqual({ page: "settings", tab: "hosts" });
    expect(r.back()).toBe(true);
    expect(parseRoute(r.get()).page).toBe("insight");
    expect(window.location.href).toBe(before);
  });
});

describe("scoped stylesheet", () => {
  it("puts every rule under .sd-scope and narrow-screen rules on the surface width", () => {
    const out: string = scopeCss(`:root { --a: 1 } html, body { height: 100% } * { box-sizing: border-box }
      .x, .y:hover { color: red } @media (prefers-color-scheme: dark) { :root { --a: 2 } }
      @container (max-width: 840px) { .topic { display: flex } }
      @media (max-width: 720px) { .x { display: none } } @keyframes k { from { opacity: 0 } }`);
    expect(out).toContain(".sd-scope { --a: 1 }");
    expect(out).toContain(".sd-scope, .sd-scope { height: 100% }");
    expect(out).toContain(".sd-scope, .sd-scope * {");
    expect(out).toContain(".sd-scope .x, .sd-scope .y:hover {");
    expect(out).toContain("@media (prefers-color-scheme: dark) {\n.sd-scope { --a: 2 }");
    expect(out).toContain("@container sd (max-width: 720px) {\n.sd-scope .x {");
    expect(out).toContain("@container (max-width: 840px) {\n.sd-scope .topic {");
    expect(out).toContain("@keyframes k {");
    expect(out).not.toMatch(/(^|[\s}])(html|body|:root)\b/);
  });
});
