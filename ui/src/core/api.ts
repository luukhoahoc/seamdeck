import type { Connection } from "@schema/Connection";
import type { HostSettings } from "@schema/HostSettings";
import type { View } from "@schema/View";
import type { HostPort, LegacyWork } from "../host/port";
import type { Lang } from "../i18n";

/** The editable part of work.json. Capabilities (`hosts`) are changed one by one, audited. */
export interface WorkDraft {
  connections: Connection[];
  views: View[];
  active: string | null;
}

export interface WorkSettings extends WorkDraft {
  hosts: Record<string, HostSettings>;
}

export interface Pong {
  version: string;
  seamdeck: string;
  host: string;
  transport: string;
  features: string[];
  capabilities: { write: boolean; insightDelete: boolean };
}

/** A repository one of the user's harnesses already knows (`insight.projects`). */
export interface FoundProject {
  path: string;
  name: string;
  sources: string[];
  /** Topics under docs/insights; `null` when the repository has none yet. */
  topics: number | null;
  /** A linked work tree rather than the checkout itself. */
  worktree: boolean;
}

export interface ConnectionCheck {
  id: string;
  ready: boolean;
  problem: string | null;
}

export interface AuditEntry {
  at: number;
  by: string;
  host: string;
  write: boolean;
  insightDelete: boolean;
}

/** Where Download saves on this machine (BR-X13), as core reports it. */
export interface FilesState {
  saveDir: string | null;
  ask: boolean;
  /** The folder a file goes to now (`saveDir`, or the OS default while it is unset or gone). */
  folder: string;
  folderLabel: string;
  defaultFolder: string;
  /** Whether a save dialog can open on this machine. */
  dialog: boolean;
}

export interface FileSaved {
  saved: boolean;
  asked?: boolean;
  path?: string;
  name?: string;
  folder?: string;
}

/** Typed wrappers over the core commands the Settings page uses (spec 4.4). */
export function coreApi(h: HostPort) {
  return {
    ping: () => h.invoke<Pong>("ping"),
    /** Repositories the user's coding harnesses know, Insight ones first. */
    nested: (project: string) => h.invoke<{ roots: string[]; partial: boolean }>("insight.projects", { project }),
    projects: () => h.invoke<{ projects: FoundProject[] }>("insight.projects").then((r) => r.projects),
    getConfig: () => h.invoke<WorkSettings>("work.config.get"),
    /** Problems as core sees them; nothing is written (the rules live in core, BR-X08). */
    problems: (d: WorkDraft) =>
      h.invoke<{ problems: string[] }>("work.config.set", { ...d, dryRun: true }).then((r) => r.problems),
    save: (d: WorkDraft) => h.invoke<{ saved: boolean }>("work.config.set", { ...d }),
    setHost: (host: string, patch: Partial<HostSettings>) =>
      h.invoke<HostSettings & { host: string }>("work.host.set", { host, ...patch }),
    check: () => h.invoke<{ connections: ConnectionCheck[] }>("work.check").then((r) => r.connections),
    /** First run only: core refuses when work.json exists (AC-W07). */
    importLegacy: (w: LegacyWork) =>
      h.invoke<{ imported: boolean; connections?: number; views?: number; notes: string[] }>("work.config.import", { ...w }),
    /** The language Insight is written and read in; `null` follows the chat and the app. */
    language: () =>
      h.invoke<{ language: Lang | null }>("insight.language").then(
        (r) => r.language,
        // an older core has no such command
        () => null,
      ),
    setLanguage: (language: Lang | null) => h.invoke<{ language: Lang | null }>("insight.language", { language }),
    files: () => h.invoke<FilesState>("files.get"),
    setFiles: (patch: { saveDir?: string | null; ask?: boolean }) => h.invoke<FilesState>("files.set", patch),
    /** Opens the OS folder dialog; `null` when the user cancels. Nothing is saved. */
    pickDir: (title: string) => h.invoke<{ path: string | null }>("files.pickDir", { title }).then((r) => r.path),
    /** Writes a file the UI made: through the save dialog (`ask`) or straight to the folder. */
    saveFile: (name: string, data: string, title: string, ask?: boolean) =>
      h.invoke<FileSaved>("files.save", { name, data, title, ...(ask === undefined ? {} : { ask }) }),
    audit: (limit = 10) => h.invoke<{ entries: AuditEntry[] }>("work.audit.list", { limit }).then((r) => r.entries),
  };
}

export type CoreApi = ReturnType<typeof coreApi>;
