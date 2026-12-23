import { useEffect, useState } from "react";
import type { CoreApi } from "../core/api";
import { type Lang, useT } from "../i18n";
import { useNotify } from "../kit/overlay";

/** The language agents write Insight in and people read it in, saved on this machine. */
export function InsightSection({ api }: { api: CoreApi }) {
  const t = useT();
  const notify = useNotify();
  const [language, setLanguage] = useState<Lang | null>(null);

  useEffect(() => {
    void api.language().then(setLanguage);
  }, [api]);

  const change = async (value: string) => {
    try {
      const saved = await api.setLanguage((value || null) as Lang | null);
      setLanguage(saved.language);
      notify(t("insightLang.saved"));
    } catch (e) {
      notify((e as Error).message, "error");
    }
  };

  return (
    <section aria-labelledby="sd-insight-lang-h">
      <h2 id="sd-insight-lang-h" className="sd-visually-hidden">
        {t("settings.tabs.insight")}
      </h2>
      <p className="sd-lead">{t("insightLang.body")}</p>
      <section className="sd-card sd-files">
        <div className="sd-files-row">
          <div className="sd-files-text">
            <label htmlFor="sd-insight-lang">{t("insightLang.label")}</label>
          </div>
          <select id="sd-insight-lang" className="sd-input sd-insight-lang" value={language ?? ""} onChange={(e) => void change(e.target.value)}>
            <option value="">{t("insightLang.auto")}</option>
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
            <option value="zh">中文</option>
          </select>
        </div>
      </section>
    </section>
  );
}
