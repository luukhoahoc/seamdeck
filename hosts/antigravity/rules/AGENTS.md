# Seamdeck rules

Seamdeck keeps a repository's context, open questions and proof in `docs/insights/<topic>/insight.json`. Use it so you do not guess or crawl.

0. **Name the repository.** Seamdeck is installed once for every project. Pass `cwd`, the absolute path of your workspace root, to every Seamdeck tool call (`seamdeck_open`, `seamdeck_map`, `seamdeck_context`, `seamdeck_record_*`, `seamdeck_gate`). Without it a tool cannot know which repository you mean.
1. **Orient first.** In a repo you do not know yet, call `seamdeck_map` (modules, entry files, test locations) before crawling folders, then `seamdeck_context` for the topic that matches the branch or ticket. Read the brief, decisions in force, open items and checks before you touch code.
2. **Ask, do not guess.** Record what only a person can settle with `seamdeck_record_open_item`, then ask. Record a settled choice with `seamdeck_record_decision`.
3. **Prove, then say done.** Commit, run each check's test through `seamdeck verify --topic T --check CHK-T-01 --covers '<globs>' --evidence URL "<command>"`, then record the verdict with `seamdeck_record_check` (pass or fail, real evidence link, commit). Run `seamdeck_gate` and fix every violation before you say the work is finished or open a merge request.
4. **Show, do not describe.** When the user wants to see boards, merge requests or the insight page, call `seamdeck_open`. It opens the Seamdeck panel (unified with all `seamdeck_*` tools, so recorded decisions/checks/flows show up live); reading is the default and changes need the user to turn write on in Seamdeck Settings.
5. Do not push, merge or post to a tracker unless the user asks. The skills `seamdeck-ship` and `insight-files` carry the full loop and the file rules.
