import { useEffect, useState } from "react";
import { useHost } from "../host/context";

interface Outcome {
  id: string;
  title: string;
  kind: "decision" | "lesson";
}

export function CompoundForRef({ project, refs }: { project: string; refs: string[] }) {
  const host = useHost();
  const query = JSON.stringify(refs);
  const [result, setResult] = useState<{ project: string; query: string; links: Outcome[]; failed: boolean }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => host.onRevisionChange?.(() => setAttempt((value) => value + 1)), [host]);
  useEffect(() => {
    const selectors = JSON.parse(query) as string[];
    if (!selectors.length) return;
    let closed = false;
    void host.invoke<{ records: Outcome[] }>("compound.forRef", { project, refs: selectors }).then(
      ({ records }) => { if (!closed) setResult({ project, query, links: records, failed: false }); },
      () => { if (!closed) setResult({ project, query, links: [], failed: true }); },
    );
    return () => { closed = true; };
  }, [host, project, query, attempt]);
  if (result?.project !== project || result.query !== query) return null;
  if (result.failed) return <p role="status">Could not read linked records. <button type="button" className="sd-btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p>;
  if (!result.links.length) return null;
  return <section aria-label="Verified decisions and lessons">
    <h3>Verified decisions and lessons</h3>
    <ul>{result.links.map(({ id, title, kind }) => <li key={id}>
      <a href={`#/insight?${new URLSearchParams({repo: project, ci: id})}`}><code>{id}</code> {title}</a> · {kind}
    </li>)}</ul>
  </section>;
}
