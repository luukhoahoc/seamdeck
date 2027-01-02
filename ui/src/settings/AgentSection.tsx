import { Check, Copy, Eye, Folder, PenLine, Terminal } from "lucide-react";
import { useState } from "react";
import { copyText } from "../host/clipboard";
import { useT } from "../i18n";
import { useNotify } from "../kit/overlay";

/** The MCP tools `seamdeck mcp` serves (crates/mcp). */
const TOOLS = [
  { name: "seamdeck_map", key: "agent.tool.map", writes: false },
  { name: "seamdeck_why", key: "agent.tool.why", writes: false },
  { name: "seamdeck_path", key: "agent.tool.path", writes: false },
  { name: "seamdeck_arch", key: "agent.tool.arch", writes: false },
  { name: "seamdeck_show", key: "agent.tool.show", writes: false },
  { name: "seamdeck_refresh", key: "agent.tool.refresh", writes: false },
  { name: "seamdeck_record", key: "agent.tool.record", writes: true },
] as const;

/** Each harness keeps MCP servers in its own file and format, so the snippet is per harness. */
const HARNESSES = [
  { id: "claude", name: "Claude Code", file: ".mcp.json", cfg: '{\n  "mcpServers": {\n    "seamdeck": { "command": "seamdeck", "args": ["mcp"] }\n  }\n}' },
  { id: "codex", name: "Codex", file: "~/.codex/config.toml", cfg: '[mcp_servers.seamdeck]\ncommand = "seamdeck"\nargs = ["mcp"]', noteKey: "agent.codexPlugin" },
  { id: "hermes", name: "Hermes", file: "~/.hermes/config.yaml", cfg: "mcp_servers:\n  seamdeck:\n    command: seamdeck\n    args: [mcp]" },
  { id: "omp", name: "omp", file: "omp MCP settings", cfg: '{\n  "mcpServers": {\n    "seamdeck": { "command": "seamdeck", "args": ["mcp"] }\n  }\n}' },
] as const;

/**
 * Agent context (spec 04 §3.1): what an agent may do with seamdeck and the config to paste into
 * each harness. seamdeck never starts an agent and stores nothing about the user (D9, D13).
 */
export function AgentSection() {
  const t = useT();
  const notify = useNotify();
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (h: (typeof HARNESSES)[number]) => {
    try {
      const done = await copyText(h.cfg);
      setOpen(h.id);
      if (done) {
        setCopied(h.id);
        notify(t("agent.copied", { name: h.name }));
      }
    } catch {
      setOpen(h.id);
      notify(t("agent.copyFailed"), "error");
    }
  };
  return (
    <section aria-labelledby="sd-agent-h">
      <h2 id="sd-agent-h" className="sd-visually-hidden">
        {t("settings.tabs.agent")}
      </h2>
      <p className="sd-lead sd-inline-lead">
        <Folder className="sd-icon sd-icon-xs" />
        <span>
          {t("agent.lead.pre")} <span className="sd-code-inline">docs/why/</span> {t("agent.lead.post")}
        </span>
      </p>
      <section className="sd-card">
        <header className="sd-card-head">
          <span>{t("agent.tools")}</span>
          <span className="sd-hint">{t("agent.asks")}</span>
        </header>
        <ul className="sd-ac-tools">
          {TOOLS.map((x) => (
            <li key={x.name}>
              <span className="sd-code-inline">{x.name}</span>
              <span className="sd-hint">{t(x.key)}</span>
              <span className="sd-tag">
                {x.writes ? <PenLine className="sd-icon" /> : <Eye className="sd-icon" />}
                {x.writes ? t("agent.writes") : t("agent.reads")}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {HARNESSES.map((h) => (
        <section key={h.id} className="sd-card" aria-label={h.name}>
          <header className="sd-card-head">
            <span className="sd-inline">
              <Terminal className="sd-icon sd-muted" />
              {h.name}
            </span>
            <span className="sd-hint sd-mono">{h.file}</span>
          </header>
          <p className="sd-hint">{"noteKey" in h ? t(h.noteKey) : t("agent.paste", { name: h.name })}</p>
          <div className="sd-ac-actions">
            <button type="button" className={copied === h.id ? "sd-btn sd-btn-ok" : "sd-btn"} onClick={() => void copy(h)}>
              {copied === h.id ? <Check className="sd-icon" /> : <Copy className="sd-icon" />}
              {copied === h.id ? t("agent.copiedShort") : t("agent.copy")}
            </button>
            <button type="button" className="sd-linkbtn" aria-expanded={open === h.id} onClick={() => setOpen(open === h.id ? null : h.id)}>
              {open === h.id ? t("agent.hide") : t("agent.show")}
            </button>
          </div>
          {open === h.id ? (
            <pre className="sd-code sd-ac-cfg">
              <span className="sd-hint">{h.file}</span>
              {"\n"}
              {h.cfg}
            </pre>
          ) : null}
        </section>
      ))}
    </section>
  );
}
