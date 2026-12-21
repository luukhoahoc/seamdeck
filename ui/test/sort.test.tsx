import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostProvider } from "../src/host/context";
import type { HostPort } from "../src/host/port";
import { I18nProvider } from "../src/i18n";
import type { Thread } from "../src/work/issues";
import { ISSUE_SORT, MR_SORT, PIPE_SORT, type Issue, type MrView, issueTie, readSort, sortBy, sortPatch } from "../src/work/model";
import type { Pipeline } from "../src/work/review";
import { ActivitySort, Threads, orderThreads, useActivityOrder } from "../src/work/ui/drawer";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// Fake data only: the repo is public.
const issue = (p: Partial<Issue>) => ({ title: "t", updatedAt: "2026-12-01", createdAt: "2026-12-01", priority: 4, due: null, comments: 0, ...p }) as Issue;
const ids = (xs: Array<{ title: string }>) => xs.map((x) => x.title).join(",");

describe("sorting lists (issues, merge requests, pipelines)", () => {
  it("issues: the field's own direction first, the other one flips it", () => {
    const xs = [issue({ title: "a", updatedAt: "2026-12-01" }), issue({ title: "b", updatedAt: "2026-12-03" }), issue({ title: "c", updatedAt: "2026-12-02" })];
    expect(ids(sortBy(xs, ISSUE_SORT.updated, ISSUE_SORT.updated.dir, issueTie))).toBe("b,c,a");
    expect(ids(sortBy(xs, ISSUE_SORT.updated, "asc", issueTie))).toBe("a,c,b");
  });

  it("an item with no value stays last in both directions (no due date, no priority)", () => {
    const xs = [issue({ title: "none" }), issue({ title: "late", due: "2026-12-30" }), issue({ title: "soon", due: "2026-12-05" })];
    expect(ids(sortBy(xs, ISSUE_SORT.due, "asc"))).toBe("soon,late,none");
    expect(ids(sortBy(xs, ISSUE_SORT.due, "desc"))).toBe("late,soon,none");
    const ps = [issue({ title: "n", priority: 4 }), issue({ title: "low", priority: 3 }), issue({ title: "urgent", priority: 0 })];
    expect(ids(sortBy(ps, ISSUE_SORT.priority, "asc"))).toBe("urgent,low,n");
    expect(ids(sortBy(ps, ISSUE_SORT.priority, "desc"))).toBe("low,urgent,n");
  });

  it("titles compare by number and ignore case: item 2 before item 10", () => {
    const xs = [issue({ title: "Item 10" }), issue({ title: "item 2" }), issue({ title: "Item 1" })];
    expect(ids(sortBy(xs, ISSUE_SORT.title, "asc"))).toBe("Item 1,item 2,Item 10");
  });

  it("merge requests by change size read GitLab's \"1000+\" as a number", () => {
    const mr = (title: string, changes: string | null) => ({ title, changes, updatedAt: "" }) as unknown as MrView;
    const xs = [mr("small", "3"), mr("huge", "1000+"), mr("unknown", null), mr("mid", "40")];
    expect(ids(sortBy(xs, MR_SORT.size, "desc"))).toBe("huge,mid,small,unknown");
    expect(ids(sortBy(xs, MR_SORT.size, "asc"))).toBe("small,mid,huge,unknown");
  });

  it("pipelines by run time; one that never ran goes last", () => {
    const p = (title: string, duration?: number) => ({ title, raw: duration == null ? {} : { duration }, createdAt: "" }) as unknown as Pipeline & { title: string };
    const xs = [p("fast", 30), p("queued"), p("slow", 900)];
    expect(ids(sortBy(xs, PIPE_SORT.duration, "desc"))).toBe("slow,fast,queued");
  });

  it("the URL keeps only what differs from the view's default, and ignores junk", () => {
    expect(readSort(ISSUE_SORT, "updated", null, null)).toEqual({ sort: "updated", dir: "desc" });
    expect(readSort(ISSUE_SORT, "updated", "title", null)).toEqual({ sort: "title", dir: "asc" });
    expect(readSort(ISSUE_SORT, "updated", "title", "desc")).toEqual({ sort: "title", dir: "desc" });
    expect(readSort(ISSUE_SORT, "updated", "bogus", "sideways")).toEqual({ sort: "updated", dir: "desc" });
    expect(sortPatch(ISSUE_SORT, "updated", "updated", "desc")).toEqual({ sort: null, dir: null });
    expect(sortPatch(ISSUE_SORT, "updated", "title", "desc")).toEqual({ sort: "title", dir: "desc" });
    expect(sortPatch(ISSUE_SORT, "updated", "updated", "asc")).toEqual({ sort: null, dir: "asc" });
  });
});

const note = (id: string, at: string) => ({ id, author: "a", name: "", body: `body ${id}`, createdAt: at, edited: false });
const thread = (id: string, ...ats: string[]): Thread => ({ id, resolvable: false, resolved: false, file: null, notes: ats.map((at, i) => note(`${id}.${i}`, at)) });

describe("system events", () => {
  it("draw as one timeline line with the author, no badge, no card and no reply", () => {
    const host = { id: "web", capabilities: { surfaces: ["page"], composer: "none" }, invoke: async () => ({}), openUrl() {}, locale: () => "en" } as unknown as HostPort;
    const ev: Thread = { id: "e", replyTo: "e", resolvable: false, resolved: false, file: null, notes: [{ ...note("e.0", "2026-12-01"), name: "Ann Lee", kind: "system", body: "added 2 commits\n\n* abc - first" }] };
    const { container, queryByText } = render(
      <HostProvider host={host}>
        <I18nProvider locale="en">
          <Threads threads={[ev]} loading={false} />
        </I18nProvider>
      </HostProvider>,
    );
    expect(container.querySelector(".sd-thread-event .sd-event-line strong")?.textContent).toBe("Ann Lee");
    expect(container.querySelector(".sd-event-line")?.textContent).toContain("added 2 commits");
    expect(container.querySelector(".sd-event-main > .sd-md")?.textContent).toContain("abc - first");
    expect(container.querySelector(".sd-note, .sd-pill, .sd-thread-foot")).toBeNull();
    expect(queryByText("System event")).toBeNull();
  });
});

describe("Activity order", () => {
  const threads = [thread("t1", "2026-12-01", "2026-12-09"), thread("t2", "2026-12-05"), thread("t3", "2026-12-03", "2026-12-04")];

  it("newest first lists a thread by its latest note and keeps replies in order", () => {
    expect(orderThreads(threads, "asc").map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    const desc = orderThreads(threads, "desc");
    expect(desc.map((t) => t.id)).toEqual(["t1", "t2", "t3"]); // t1: 12-09, t2: 12-05, t3: 12-04
    expect(desc[0]?.notes.map((n) => n.id)).toEqual(["t1.0", "t1.1"]);
    expect(orderThreads([thread("a", "2026-12-01"), thread("b", "2026-12-08")], "desc").map((t) => t.id)).toEqual(["b", "a"]);
  });

  const host = { id: "web", capabilities: { surfaces: ["page"], composer: "none" }, invoke: async () => ({}), openUrl() {}, locale: () => "en" } as unknown as HostPort;
  function Probe() {
    const [order, setOrder] = useActivityOrder();
    return (
      <>
        <ActivitySort order={order} onChange={setOrder} />
        <Threads threads={[thread("a", "2026-12-01"), thread("b", "2026-12-08")]} loading={false} order={order} />
      </>
    );
  }
  const mount = () =>
    render(
      <HostProvider host={host}>
        <I18nProvider locale="en">
          <Probe />
        </I18nProvider>
      </HostProvider>,
    );

  it("the toggle flips the list and the pick is remembered", () => {
    const first = mount();
    const bodies = () => [...first.container.querySelectorAll(".sd-md")].map((e) => e.textContent?.trim());
    expect(bodies()).toEqual(["body a.0", "body b.0"]);
    fireEvent.click(first.getByRole("button", { name: /Order of comments/ }));
    expect(bodies()).toEqual(["body b.0", "body a.0"]);
    expect(localStorage.getItem("seamdeck.activityOrder")).toBe("desc");
    cleanup();
    const second = mount();
    expect([...second.container.querySelectorAll(".sd-md")].map((e) => e.textContent?.trim())).toEqual(["body b.0", "body a.0"]);
  });
});
