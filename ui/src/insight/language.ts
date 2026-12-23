import { useEffect, useMemo, useState } from "react";
import { coreApi } from "../core/api";
import { useHost } from "../host/context";
import { type Translate, createT, useT } from "../i18n";

/**
 * The language people read Insight in: the one chosen in Settings, else the topic's own, else the
 * app's. Text handed to an agent never uses this `t`, it stays English.
 */
export function useInsightT(topicLanguage?: string | null): Translate {
  const app = useT();
  const host = useHost();
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void coreApi(host)
      .language()
      .then((language) => alive && setSaved(language));
    return () => {
      alive = false;
    };
  }, [host]);
  const locale = saved ?? topicLanguage ?? app.locale;
  return useMemo(() => createT(locale), [locale]);
}
