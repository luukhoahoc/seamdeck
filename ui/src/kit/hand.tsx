import { type ReactNode, createContext, useCallback, useContext, useState } from "react";
import { copyText } from "../host/clipboard";
import { useHost } from "../host/context";
import { useT } from "../i18n";
import { Confirm, useNotify } from "./overlay";

/** What to tell the user after each way of handing text over; the defaults fit any text. */
export interface HandMessages {
  added?: string;
  copied?: string;
  sent?: string;
}

type Ask = (text: string) => Promise<boolean>;
const AskSend = createContext<Ask | null>(null);

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Hand text to the user's agent. A host with a chat box gets it there without sending (BR-X04).
 * A host that can only send (MCP `ui/message`) sends it after the user confirms. Anything else,
 * or a failed send, copies it.
 */
export function useHand() {
  const host = useHost();
  const t = useT();
  const notify = useNotify();
  const ask = useContext(AskSend);
  return useCallback(
    async (text: string, msg: HandMessages = {}) => {
      const copy = async (done: string) => {
        try {
          if (await copyText(text)) notify(done);
        } catch (e) {
          notify(t("drawer.failed", { message: reason(e) }), "error");
        }
      };
      const copied = msg.copied ?? t("ins.copiedPrompt");
      if (host.attachContext) {
        const first = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "Seamdeck";
        const label = first.length > 48 ? `${first.slice(0, 47)}…` : first;
        try {
          await host.attachContext(label, text);
          notify(msg.added ?? t("drawer.added"));
          return;
        } catch {
          // fall through to send/copy when the surface drops updateModelContext
        }
      }
      if (!host.addToChat) return copy(copied);
      if (host.capabilities.composer === "send") {
        if (!ask) return copy(copied);
        if (!(await ask(text))) return;
        try {
          await host.addToChat(text);
          notify(msg.sent ?? t("hand.sent"));
        } catch {
          await copy(t("hand.sentCopied"));
        }
        return;
      }
      try {
        await host.addToChat(text);
        notify(msg.added ?? t("drawer.added"));
      } catch (e) {
        notify(t("drawer.failed", { message: reason(e) }), "error");
      }
    },
    [host, notify, t, ask],
  );
}

/** Asks "send this to the chat?" for hosts that cannot only fill the chat box. */
export function HandProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [pending, setPending] = useState<{ text: string; done: (ok: boolean) => void } | null>(null);
  const ask = useCallback<Ask>((text) => new Promise<boolean>((done) => setPending({ text, done })), []);
  const settle = (ok: boolean) => {
    pending?.done(ok);
    setPending(null);
  };
  return (
    <AskSend.Provider value={ask}>
      {children}
      {pending ? (
        <Confirm
          open
          title={t("hand.sendTitle")}
          confirmLabel={t("hand.send")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => settle(true)}
          onCancel={() => settle(false)}
        >
          <p className="sd-muted">{t("hand.sendBody")}</p>
          <pre className="sd-hand-preview">{pending.text}</pre>
        </Confirm>
      ) : null}
    </AskSend.Provider>
  );
}
