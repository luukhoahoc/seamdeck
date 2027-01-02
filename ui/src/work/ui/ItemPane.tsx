import type { ReactNode } from "react";
import { useCallback, useMemo } from "react";
import { useHost } from "../../host/context";
import { useT } from "../../i18n";
import { CompoundForRef } from "../../insight/CompoundForRef";
import { InsightForRef } from "../../insight/InsightForRef";
import { useProject } from "../../insight/InsightPage";
import { MarkdownContext } from "../../kit/Markdown";
import { ItemFacts } from "../../release/ItemFacts";
import { commentOps } from "../comments";
import { people, uploadLoader } from "../extra";
import { type Ticket, issueClient } from "../issues";
import { bodySubject, reactionClient } from "../reactions";
import { type Mr, reviewClient } from "../review";
import { type Target, runner } from "../transport";
import { uploaderFor } from "../upload";
import { IssueDrawer } from "./IssueDrawer";
import { MrDrawer, type MrTab } from "./ReviewDrawers";

/** How a topic's `refs` may name this item: the full path, its short form, the key. */
export function issueRefs(x: Ticket): string[] {
  const full = fullRef(x.raw);
  const tail = full.split("/").pop() ?? "";
  return [...new Set([full, tail, x.key].filter((r) => r && !r.startsWith("#")))];
}
export const mrRefs = (m: Mr): string[] => [...new Set([m.key, fullRef(m.raw)].filter(Boolean))];
const fullRef = (raw: unknown) => String((raw as { references?: { full?: string } } | undefined)?.references?.full ?? "");

const changedPaths = (ds: Array<Record<string, unknown>>) =>
  ds.map((d) => String((d.deleted_file ? d.old_path : d.new_path) ?? d.filename ?? d.old_path ?? "")).filter(Boolean);

/**
 * One issue or merge request in its drawer, with every client it needs built from the target. The
 * saved views, Today and Release open items through this, so an item behaves the same everywhere.
 */
export function ItemPane(props: {
  target: Target;
  item: { kind: "issue"; ticket: Ticket } | { kind: "mr"; mr: Mr };
  write: boolean;
  compound: boolean;
  /** Board columns an issue can move to; none: the status is shown, not changed. */
  columns: string[];
  knownLabels: string[];
  onMove?: (x: Ticket, column: string) => Promise<void>;
  onChange: (x: Ticket | Mr) => void;
  onClose: () => void;
  /** The tab a merge request opens on. */
  tab?: MrTab;
}) {
  const t = useT();
  const host = useHost();
  const { target, item, write, compound, onChange, onClose } = props;
  const [project] = useProject();
  const run = useMemo(() => runner(host), [host]);
  const md = useMemo(() => ({ loadImage: uploadLoader(target, host) }), [target, host]);
  const issues = useMemo(() => issueClient(target, run), [target, run]);
  const review = useMemo(() => (target.platform === "linear" ? null : reviewClient(target, run)), [target, run]);
  const reactions = useMemo(() => reactionClient(target, run), [target, run]);
  const comments = useMemo(() => commentOps(target, run), [target, run]);
  const loadPeople = useCallback((q: string) => people(target, run, q), [target, run]);
  const uploadFor = useMemo(() => uploaderFor(host, target), [host, target]);
  const shared = {
    write,
    onClose,
    reactions,
    comments,
    people: loadPeople,
    peopleKey: `${target.connId}|${target.project}`,
    knownLabels: props.knownLabels,
    noUpload: target.platform === "github" ? t("composer.noUpload.github") : undefined,
  };

  let drawer: ReactNode = null;
  if (item.kind === "issue") {
    const ticket = item.ticket;
    drawer = (
      <IssueDrawer
        {...shared}
        ticket={ticket}
        client={issues}
        columns={props.columns}
        canEditLabels={target.platform !== "linear"}
        onChange={onChange}
        onMove={props.onMove ?? (async () => undefined)}
        facts={<ItemFacts target={target} item={item} />}
        extra={(x) => (compound ? project ? <CompoundForRef project={project} refs={issueRefs(x)} /> : null : <InsightForRef refs={issueRefs(x)} />)}
        subject={bodySubject(target, "issue", ticket.raw, ticket.id)}
        upload={uploadFor(ticket.id)}
        ship={
          project
            ? (x) =>
                host
                  .invoke<{ text: string }>(compound ? "compound.shipPrompt" : "insight.shipPrompt", { project, ref: issueRefs(x)[0] ?? x.key, url: x.url, title: x.title })
                  .then((r) => r.text)
            : undefined
        }
        shipDisabledHint={!project && host.capabilities.projectPicker ? t("ship.needProject") : undefined}
      />
    );
  } else if (review) {
    drawer = (
      <MrDrawer
        {...shared}
        mr={item.mr}
        client={review}
        onChange={onChange}
        tab={props.tab}
        subject={(m) => bodySubject(target, "mr", m.raw, m.id)}
        upload={uploadFor(item.mr.id)}
        facts={<ItemFacts target={target} item={item} />}
        extra={(m) =>
          compound ? (
            project ? <CompoundForRef project={project} refs={mrRefs(m)} /> : null
          ) : (
            <InsightForRef
              refs={mrRefs(m)}
              head={m.sha}
              mr={{ key: m.key, branch: m.source, sha: m.sha, url: m.url, target: m.target }}
              files={() => review.diffs(m.id).then(changedPaths)}
            />
          )
        }
      />
    );
  }
  return <MarkdownContext.Provider value={md}>{drawer}</MarkdownContext.Provider>;
}
