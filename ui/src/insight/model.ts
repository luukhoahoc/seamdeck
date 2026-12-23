import type { Actor } from "@schema/Actor";
import type { Check } from "@schema/Check";
import type { Decision } from "@schema/Decision";
import type { Insight } from "@schema/Insight";
import type { Layer } from "@schema/Layer";
import type { OpenItem } from "@schema/OpenItem";
import type { HostPort } from "../host/port";
import { type Translate, createT } from "../i18n";

/**
 * Insight as the panel reads it (spec 02/03): one topic per `docs/insights/<topic>/insight.json`
 * with Brief, Checks, Open items, Decisions and the Map (diagrams). Pure functions, no React.
 */

export interface Diag {
  severity: "error" | "warning";
  file: string;
  pointer: string;
  rule: string;
  message: string;
}
/** One key for a ref so an issue/MR URL and its `group/project#12` spelling compare equal. */
export function refKey(r: string): string {
  const s = r.trim();
  const p = s.replace(/^https?:\/\/[^/]+/i, "");
  const mr = p.indexOf("-/merge_requests/");
  const issue = p.indexOf("-/issues/");
  const at = mr >= 0 ? mr : issue;
  if (at < 0) return s;
  const isMr = mr >= 0 && (issue < 0 || mr < issue);
  const rest = p.slice(
    at + (isMr ? "-/merge_requests/".length : "-/issues/".length),
  );
  const num = rest.match(/^\d+/)?.[0];
  if (!num) return s;
  const base = p.slice(0, at).replace(/\/+$/, "");
  const marker = isMr ? "!" : "#";
  return base
    ? `${base}${marker}${num}`
    : `${isMr ? "mr" : "issue"}${marker}${num}`;
}

export interface TopicFile {
  file: string;
  dir: string;
  insight: Insight;
  warnings: Diag[];
  diagrams: string[];
  diagramsOmitted: number;
  charts: string[];
  chartsOmitted: number;
}
export interface ReadResult {
  root: string;
  topics: TopicFile[];
  errors: Array<{ file: string; diagnostics: Diag[] }>;
}
export interface StaleRow {
  id: string;
  stale: boolean | null;
  reason: string;
  changed: string[];
}
export interface StaleResult {
  topic: string;
  head: string | null;
  checks: StaleRow[];
}
export type FileResult =
  | { path: string; kind: string; text: string }
  | { path: string; kind: "png"; base64: string };

export function insightApi(h: HostPort, project: string) {
  return {
    read: () => h.invoke<ReadResult>("insight.read", { project }),
    stale: (topic: string) =>
      h.invoke<StaleResult>("insight.stale", { project, topic }),
    file: (path: string) =>
      h.invoke<FileResult>("insight.file", { project, path }),
    forRef: (ref: string) =>
      h.invoke<{ ref: string; topics: TopicFile[] }>("insight.forRef", {
        project,
        ref,
      }),
    remove: (path: string) =>
      h.invoke<{ deleted: string }>("insight.delete", { project, path }),
    coverage: (refs: string[], files: string[]) =>
      h.invoke<Coverage>("insight.coverage", { project, refs, files }),
    gate: (
      q: Selector & { base?: string; files?: string[]; mode?: "lite" | "full" },
    ) => h.invoke<GateResult>("insight.gate", { project, ...q }),
    shipPrompt: (q: {
      ref: string;
      url?: string;
      title?: string;
      branch?: string;
    }) =>
      h.invoke<{ text: string; topic: string | null }>("insight.shipPrompt", {
        project,
        ...q,
      }),
    exportTable: (q: Selector & { format?: "mr" | "csv" }) =>
      h.invoke<{ text: string }>("insight.export", { project, ...q }),
  };
}

/** Which topic a gate, export or prompt is about: one of these. */
export type Selector = { topic?: string; ref?: string; branch?: string };
/** One gate finding (spec 06 §2.1). `diff.uncovered` lists the files. */
export interface GateIssue {
  rule: string;
  message: string;
  fix: string;
  ids: string[];
  files?: string[];
}
export type GateResult =
  | {
      ok: boolean;
      mode: "lite" | "full";
      topic: string;
      file: string;
      changed: number;
      base: string | null;
      merge_base: string | null;
      head: string | null;
      checks: {
        pass: number;
        fail: number;
        not_verified: number;
        touched: string[];
        stale: string[];
      };
      violations: GateIssue[];
      warnings: GateIssue[];
    }
  | { ok: false; topic: null; reason: string; candidates: unknown[] };
/** Changed files of an MR against the `covers` of the checks naming it (spec 04 §3.2). */
export interface Coverage {
  topics: string[];
  /** false: no check declares `covers`, so coverage is unknown (never "0 uncovered"). */
  known: boolean;
  files: number;
  uncovered: string[];
  covered: { file: string; checks: string[] }[];
}
export type InsightApi = ReturnType<typeof insightApi>;

/** Polling redraws only when a file changed (AC-I09 without re-rendering diagrams every tick). */
export const signature = (r: ReadResult): string => JSON.stringify(r);

// ── Checks ───────────────────────────────────────────────────────────────
/** What a check shows. `pass`/`fail` without evidence or time counts as not verified (BR-N03). */
export type Shown = "pass" | "fail" | "not_verified";
export function shown(c: Check): Shown {
  if (c.status === "not_verified") return "not_verified";
  return c.evidence.length && c.checked_at ? c.status : "not_verified";
}
export const missingEvidence = (c: Check): boolean =>
  c.status !== "not_verified" && (!c.evidence.length || !c.checked_at);

export const live = (i: Insight): Check[] => i.checks.filter((c) => !c.retired);
export const LAYERS: Layer[] = ["fe", "be", "qc", "data", "any"];

export interface Counts {
  total: number;
  pass: number;
  fail: number;
  not_verified: number;
}
export function count(checks: Check[]): Counts {
  const n: Counts = { total: checks.length, pass: 0, fail: 0, not_verified: 0 };
  for (const c of checks) n[shown(c)]++;
  return n;
}

/** Open items that hold each check back (BR-N05: blocked checks point to an open item). */
export function blockers(i: Insight): Map<string, OpenItem[]> {
  const m = new Map<string, OpenItem[]>();
  for (const o of i.open_items)
    if (o.status === "open")
      for (const id of o.blocks ?? []) {
        if (!m.has(id)) m.set(id, []);
        m.get(id)?.push(o);
      }
  return m;
}

/** id → the decision that replaced it (AC-N10). */
export function supersededBy(i: Insight): Map<string, Decision> {
  const m = new Map<string, Decision>();
  for (const d of i.decisions) if (d.supersedes) m.set(d.supersedes, d);
  return m;
}

export const actorName = (a?: Actor): string => a?.name ?? a?.harness ?? "";
export const shortSha = (s?: string | null): string =>
  String(s ?? "").slice(0, 8);

/**
 * BR-N08 against a given head (an MR's head in the Review lens). Core answers the same question
 * for the checkout; this one has no `covers`, so any other commit needs a new look.
 */
export function staleAgainst(
  c: Check,
  head: string | null | undefined,
): boolean | null {
  if (c.status === "not_verified" || !head) return null;
  if (!c.commit) return null;
  return !(head.startsWith(c.commit) || c.commit.startsWith(head));
}

export const words = (s: string): number =>
  s.trim().split(/\s+/).filter(Boolean).length;
/** BR-N01: the Brief should fit one screen. */
export const BRIEF_WORDS = 400;
export function briefWords(i: Insight): number {
  const b = i.brief;
  return [
    b.goal,
    ...(b.actors ?? []),
    ...(b.in_scope ?? []),
    ...(b.out_of_scope ?? []),
  ].reduce((n, s) => n + words(s), 0);
}

export function has(
  q: string,
  ...texts: Array<string | null | undefined>
): boolean {
  if (!q) return true;
  return texts.some((x) =>
    String(x ?? "")
      .toLowerCase()
      .includes(q),
  );
}

// ── Tables for QC (BR-Q08) and the agent ─────────────────────────────────
const cell = (s: string): string =>
  s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const STATUS_KEY = {
  pass: "report.pass",
  fail: "report.fail",
  not_verified: "report.notVerified",
} as const;

/** Columns in this order on every export: ID, Check, Layer, How, Dev, Dev evidence, QC, QC evidence. */
const reportColumns = (t: Translate): string[] =>
  (
    [
      "report.id",
      "report.check",
      "report.layer",
      "report.how",
      "report.dev",
      "report.devEvidence",
      "report.qc",
      "report.qcEvidence",
    ] as const
  ).map((key) => t(key));

function reportRow(c: Check, t: Translate): string[] {
  return [
    c.id,
    c.text,
    c.layer,
    c.how,
    t(STATUS_KEY[shown(c)]),
    c.evidence.join(" "),
    "",
    "",
  ];
}

export function reportMarkdown(
  topic: string,
  checks: Check[],
  o: { heading?: string; commit?: string | null; env?: string | null; t?: Translate } = {},
): string {
  const t = o.t ?? createT("en");
  const n = count(checks);
  const head = o.heading ?? `### ${t("report.title")}: ${topic}`;
  const meta = [
    o.commit ? `commit \`${shortSha(o.commit)}\`` : "",
    o.env ? `env ${o.env}` : "",
    t("report.counts", { pass: n.pass, fail: n.fail, nv: n.not_verified }),
  ]
    .filter(Boolean)
    .join(" · ");
  const columns = reportColumns(t);
  return [
    head,
    "",
    meta,
    "",
    `| ${columns.join(" | ")} |`,
    `|${columns.map(() => "---").join("|")}|`,
    ...checks.map((c) => `| ${reportRow(c, t).map(cell).join(" | ")} |`),
  ].join("\n");
}

/** UTF-8 with a BOM so spreadsheets read Vietnamese right (BR-Q08). */
export function reportCsv(checks: Check[], t: Translate = createT("en")): string {
  const q = (s: string) =>
    /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  const rows = [reportColumns(t), ...checks.map((c) => reportRow(c, t))];
  return `\uFEFF${rows.map((row) => row.map(q).join(",")).join("\r\n")}\r\n`;
}

export function checklist(
  topic: string,
  checks: Check[],
  heading?: string,
  t: Translate = createT("en"),
): string {
  return [
    heading ?? `### ${t("report.checklist")}: ${topic}`,
    "",
    ...checks.map(
      (c) =>
        `- [${shown(c) === "pass" ? "x" : " "}] ${c.id} · ${c.text}${c.how ? ` (${c.how.replace(/\r?\n/g, " ")})` : ""}`,
    ),
  ].join("\n");
}

export interface HandOpts {
  file: string;
  env?: { name: string; url?: string; account?: string } | null;
  mr?: { key: string; branch: string; sha: string; url: string } | null;
}

function where(o: HandOpts): string[] {
  const e = o.env;
  return [
    o.mr
      ? `Verify the code of merge request ${o.mr.key} (branch ${o.mr.branch}, commit ${shortSha(o.mr.sha) || "?"}): ${o.mr.url}`
      : "",
    e
      ? [
          `Environment: ${e.name}`,
          e.url,
          e.account ? `log in as ${e.account}` : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
    e?.account
      ? "Use the credentials already available for that account (a vault, a CLI session). Never print, ask for or write down a password."
      : "",
  ].filter(Boolean);
}

/** Verify checks for real and write the verdicts back into insight.json (BR-N03, BR-N04). */
export function verifyPrompt(
  topic: string,
  checks: Check[],
  o: HandOpts,
): string {
  return [
    `Verify these ${checks.length} checks of the insight "${topic}" and record the results.`,
    ...where(o),
    `File: ${o.file}`,
    ...(checks.length > 30
      ? [checks.map((c) => c.id).join(", ")]
      : checks.map(
          (c) => `- ${c.id} · ${c.text}${c.how ? ` · ${c.how}` : ""}`,
        )),
    "For each check:",
    "1. Prove it for real, the way its `how` says: the UI in a browser, the API over HTTP, a test, a reconciliation. A result read from code alone is not a pass.",
    "2. Set status to pass or fail, with evidence (links or paths), checked_at (ISO time), commit (the SHA under test) and by. Keep the id and text.",
    "3. When something is missing (an account, a mock, data), leave status not_verified and add an open item of kind blocker with an owner, listing the check in blocks.",
    "Finally, summarize how many passed, failed and were left not verified, with the cause of each failure.",
  ].join("\n");
}

/** Answer or chase open items. */
export function openItemsPrompt(
  topic: string,
  items: OpenItem[],
  o: HandOpts,
): string {
  return [
    `These ${items.length} open items of the insight "${topic}" are still open.`,
    `File: ${o.file}`,
    ...items.map((x) => `- ${x.id} · ${x.kind} · owner ${x.owner}: ${x.text}`),
    "For each: find the answer in the sources, the code or the tracker. When it is settled, set status resolved with a resolution; when the resolution is a choice, add a decision (append only; supersedes when it replaces one).",
    "When the answer needs a person, draft the question for its owner instead of guessing.",
  ].join("\n");
}

/** Find what in the Brief has no check yet and write checks for it (BR-N02). */
export function writeChecksPrompt(
  topic: string,
  i: Insight,
  o: HandOpts,
): string {
  return [
    `Review the checks of the insight "${topic}" against its Brief and sources.`,
    `File: ${o.file}`,
    `Goal: ${i.brief.goal}`,
    ...(i.brief.in_scope ?? []).map((s) => `- in scope: ${s}`),
    "1. Each requirement or acceptance criterion needs at least one check: a sentence that can pass or fail, with layer, how and status not_verified.",
    "2. Continue the existing CHK id numbering. Never renumber, reuse or delete an id; retire a check with retired: true (BR-Q01).",
    "3. Keep it short: at most 3 checks per requirement and 40 per topic.",
    "Finally, list the checks you added and the requirement each covers.",
  ].join("\n");
}

// ── Test environments: where the agent verifies (kept on this device only) ─
export interface Env {
  name: string;
  url?: string;
  account?: string;
}
const ENV_KEY = "seamdeck.insight.env:";
export function loadEnvs(project: string): { list: Env[]; pick: string } {
  try {
    const v = JSON.parse(localStorage.getItem(ENV_KEY + project) ?? "null");
    if (v && Array.isArray(v.list))
      return { list: v.list, pick: String(v.pick ?? "") };
  } catch {
    // a broken entry is ignored
  }
  return { list: [], pick: "" };
}
export function saveEnvs(
  project: string,
  v: { list: Env[]; pick: string },
): void {
  // never a secret: a field that looks like one is dropped (AC-I07)
  const clean = {
    pick: v.pick,
    list: v.list.map(({ name, url, account }) => ({ name, url, account })),
  };
  localStorage.setItem(ENV_KEY + project, JSON.stringify(clean));
}

// ── Diagrams ─────────────────────────────────────────────────────────────
export type DiagramKind = "mermaid" | "svg" | "png" | "html" | "excalidraw";
export function diagramKind(file: string): DiagramKind | null {
  const ext = file.split(".").pop()?.toLowerCase();
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (ext === "svg" || ext === "png" || ext === "html" || ext === "excalidraw")
    return ext;
  return null;
}
/** "auth-flow.mmd" → "Auth flow". */
export function diagramTitle(file: string): string {
  const base = file
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return base ? base[0]?.toUpperCase() + base.slice(1) : file;
}
