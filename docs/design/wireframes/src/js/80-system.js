/* system.js: overview, first run, palette, shell states, components, keyboard and i18n. */

const luma = (hex) => { const c = hex.replace('#', '').match(/../g).map((x) => parseInt(x, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [luma(a), luma(b)].sort((p, q) => q - p); return ((x + 0.05) / (y + 0.05)).toFixed(1); };
const go_ = (id, st, text, icon = 'right') => `<a href="#" data-go="${id}${st ? '/' + st : ''}">${ico(icon)}${esc(text)}</a>`;

/* ── Overview ────────────────────────────────────────────────────────────── */
const SPEC_MAP = [
  ['BR-W02 / AC-W02', 'Write controls are absent, not disabled, when read-only', 'work-list/readonly · work-board/readonly · mr-drawer/readonly'],
  ['BR-W05 / AC-W04', 'Merge asks, sends the sha, refuses on new commit, never auto-merge', 'mr-drawer/confirm · mr-drawer/sha-moved · mr-drawer/blocked'],
  ['BR-W06 / AC-W05', 'Edit conflict: nothing written, Load latest', 'issue-drawer/conflict · work-board/conflict'],
  ['BR-W04 / AC-W06', 'Pipelines need one project; group items show repo prefix', 'work-pipelines/one-project · work-list/group'],
  ['AC-W07', 'First open imports legacy views, no token copied', 'settings-views/import · first-run/importing'],
  ['BR-X02 / AC-X04', 'Version mismatch: "needs update", no command run', 'shell/version · settings-hosts/mismatch'],
  ['BR-X03 / AC-X05', 'Token value never on screen; only the variable name', 'settings-conn/add · settings-conn/failed'],
  ['BR-X04 / AC-X06', 'Add to chat inserts, does not send; MCP asks first', 'hosts/composer · hosts/mcp · hosts/fallback'],
  ['BR-X06 / AC-X08', 'en/vi, missing string falls back to English', 'components (i18n sample)'],
  ['BR-X07 / AC-X07', 'One serve process, one CDP connection', 'settings-hosts/default'],
  ['BR-I03 / AC-I02', '2 MB per file, 60 diagrams', 'insight-errors · map/limit'],
  ['BR-I04', 'Broken JSON is one card, others keep working', 'topics/default · insight-errors'],
  ['BR-I05 / AC-I03', 'Newer format: read what is known, warn', 'insight-errors'],
  ['BR-I12 / AC-I07', 'Secret-like fields are masked', 'insight-errors'],
  ['BR-N03', 'Pass needs proof; without it, shows Not verified + tag', 'insight-errors · topic/*'],
  ['BR-N05', 'Dev has no "blocked"; a blocker is an open item', 'topic/build · check/blocked'],
  ['BR-N07', 'Decisions append only, changed by superseding; the old one reads "Superseded by"', 'topic/decide · topic/agent-decision'],
  ['BR-N08 / BR-Q10', 'Recheck when commit differs from head', 'topic/review · mr-drawer/checks'],
  ['BR-N09', 'Issue/MR drawers show the topic by refs', 'issue-drawer/default · mr-drawer/checks · work-list/default'],
  ['BR-N11 / BR-Q08', 'Export table with fixed columns, UTF-8 BOM CSV', 'qc-flow/export · mr-drawer/checks'],
  ['BR-N12', 'Legacy testcases shown as checks, read only', 'topics/legacy · insight-errors'],
  ['BR-Q01', 'IDs never reused; retired stay listed', 'check/retired · topic/build'],
  ['BR-Q03', 'Dev and QC verdicts shown separately, never merged', 'topic/* · check/*'],
  ['BR-Q05 / BR-Q06', 'Unreadable receipts listed; fail without proof flagged', 'qc-flow/unread · qc-flow/paste'],
  ['04 §3.2', 'Coverage line in the MR drawer: N files, all covered, or unknown (never 0)', 'mr-drawer/overview · mr-drawer/cov-open · mr-drawer/cov-all · mr-drawer/cov-unknown · mr-drawer/cov-loading · mr-drawer/cov-error'],
  ['04 §3.1 / BR-C04 / AC-I09', 'Agent writes show up within 5 s; only changed rows move; one soft highlight', 'topic/agent-decision · topic/agent-check · topic/live-paused'],
  ['BR-S02 / BR-S03', 'Agent pass needs evidence and commit; a QC verdict never comes from a tool', 'topic/agent-check · check/agent-wrote · check/confirmed'],
  ['BR-C05 / D13', 'MCP only when a host turns it on; host still asks before writes; nothing about the user stored', 'settings-agent/default · settings-agent/all-off · settings-agent/copied · settings-agent/error'],
];
SCREENS.push({
  id: 'overview', group: 'overview', title: 'Product map', icon: 'home', doc: true, isChanged: true, refs: ['01 §3', '04 §1'],
  intro: 'How the screens fit together. Open any item to jump to it. Use <span class="sd-kbd">j</span>/<span class="sd-kbd">k</span> for next/previous screen, <span class="sd-kbd">←</span>/<span class="sd-kbd">→</span> for states, <span class="sd-kbd">n</span> notes, <span class="sd-kbd">t</span> theme, <span class="sd-kbd">w</span> narrow.',
  states: [{ k: 'default', label: 'Map', notes: [], html: () => `<div class="wf-doc-wrap"><h2>seamdeck in one line</h2><p>A plugin for the agent harnesses you already use. It shows <b>what to do</b> (Work), <b>what is proven</b> (Insight) and, for the agent itself, <b>the right context to pick up and a place to write back what it decided</b> (Settings, Agent context). It never runs an agent (D9).</p>
    <div class="wf-chain">
     <div><b>1 · Intent</b><span class="sd-hint">What are we doing, and why</span>${go_('topics', '', 'Topics and Brief', 'shield')}${go_('topic', 'decide', 'Decisions and open items', 'users')}${go_('settings-agent', '', 'Agent context (MCP)', 'bot')}</div>
     <div><b>2 · Change</b><span class="sd-hint">What is being built, by whom</span>${go_('work-list', '', 'Issues', 'issues')}${go_('work-mrs', '', 'Merge requests', 'mr')}${go_('topic', 'agent-decision', 'Decisions written by agents', 'users')}</div>
     <div><b>3 · Proof</b><span class="sd-hint">What is shown to be true</span>${go_('topic', 'build', 'Checks (4 lenses)', 'shieldok')}${go_('check', 'agent-wrote', 'Agent self-check vs QC', 'shieldok')}${go_('qc-flow', '', 'QC round trip', 'upload')}</div>
     <div><b>4 · Ship</b><span class="sd-hint">What goes out</span>${go_('mr-drawer', 'confirm', 'Merge with guard', 'merge')}${go_('mr-drawer', 'cov-open', 'Files with no check', 'files')}${go_('work-pipelines', '', 'Pipelines', 'pipeline')}</div></div>
    <h2>Who looks at what</h2><table class="wf-doc-table wf-matrix"><thead><tr><th>Role</th><th>Starts in</th><th>Needs to know</th><th>Never sees</th></tr></thead><tbody>
     <tr><td>Developer / agent</td><td>${go_('topic', 'build', 'Topic · Build lens')} · ${go_('settings-agent', '', 'Agent context')}</td><td>My layer's checks, what blocks me, the map. An agent gets the same by tool call, and writes back what it decided</td><td>Other layers by default (one click away)</td></tr>
     <tr><td>Reviewer (lead)</td><td>${go_('mr-drawer', 'overview', 'MR drawer · Insight block')} · ${go_('mr-drawer', 'checks', 'Checks tab')}</td><td>Files no check covers (one line), stale checks, new decisions</td><td>Test recipes (Layer, How columns are dropped)</td></tr>
     <tr><td>QC</td><td>${go_('topic', 'verify', 'Topic · Verify lens')}</td><td>What needs a verdict, proof, environments; a table to fill anywhere</td><td>Anything that writes to their tool</td></tr>
     <tr><td>BA / PO</td><td>${go_('topic', 'decide', 'Topic · Decide lens')}</td><td>Open items owned by me, what each unblocks</td><td>Code-level detail</td></tr></tbody></table>
    <h2>Decisions this design makes (for sếp)</h2><div class="wf-two"><div><p><b>Made, reversible</b></p><ul class="sd-bullets"><li>Insight lives beside Work in one sidebar, not as a tab inside Work. Reason: BR-N09 joins them by refs, but QC and BA never open Work.</li><li>Agent writes are shown where the data already lives (decisions list, check table), with who wrote them, not in a separate activity page. A page of events would be one more thing to read.</li><li>Agent self-check and QC confirmation differ in words and icon (bot, shield), not in an extra colour.</li><li>Two verdict cells, never merged (BR-Q03), plus one combined glyph for scanning.</li><li>Unknown is a word with a dashed outline, never a dash or a zero.</li></ul></div>
    <div><p><b>Needs sếp's call (one-way doors)</b></p><ul class="sd-bullets"><li><b>No new colour tokens.</b> Waiting and Cannot-verify reuse <code>--sd-warn</code>, told apart by glyph shape and a hatch. If you want a distinct hue, that is a token change.</li><li><b>New shared components</b> (check state glyph, proof bar, proof chip, owner chip). They would live in <code>kit/</code> and become part of the system.</li><li><b>The MCP command and per-host config</b> (<code>seamdeck mcp</code>; <code>.mcp.json</code>, <code>config.toml</code>, <code>config.yaml</code>) are the proposed shape from plan P2a. The omp file name is not confirmed. Final only when <code>crates/mcp</code> ships.</li></ul></div></div>
    <h2>Gaps found in the spec (not designed around silently)</h2><ul class="sd-bullets"><li><b>Decide lens coverage.</b> Spec 02 §5.2 says "requirement → check coverage", but the schema has no requirement or scope-item id on a check. This design shows coverage by layer only. Needs a field (An / Duy).</li><li><b>Fixture refs.</b> <code>login-rate-limit</code> lists <code>demo#12</code> only. Its MR (<code>demo!37</code>) is not in <code>refs</code>, so the MR drawer would show no topic. Wireframes assume it is added.</li><li><b>QC receipts in the fixture.</b> None exist, so QC states shown here are invented for coverage of all six glyphs.</li><li><b>"Source changed" staleness</b> for non-code topics (no commit) has no field for the source date. Needs one or a rule.</li></ul>
    <h2>Spec traceability</h2><table class="wf-doc-table wf-matrix"><thead><tr><th>Spec</th><th>Behaviour</th><th>Where to see it</th></tr></thead><tbody>${SPEC_MAP.map(([a, b2, c]) => `<tr><td>${esc(a)}</td><td>${esc(b2)}</td><td>${c.split(' · ').map((x) => { const [s, st] = x.split('/'); const id = s.replace(/ ….*/, ''); return SCREENS.find((z) => z.id === id) ? `<a href="#" data-go="${id}${st && st !== '*' ? '/' + st : ''}" class="sd-chk-link">${esc(x)}</a>` : `<span class="sd-code-inline">${esc(x)}</span>`; }).join(' ')}</td></tr>`).join('')}</tbody></table></div>` }],
});

/* ── What changed in this round (D14) ──────────────────────────────────── */
const goW = (id, st, w, text) => `<a href="#" data-go="${id}${st ? '/' + st : ''}" data-w2="${w}" class="sd-chk-link">${text}</a>`;
const bothW = (id, st) => `${goW(id, st, 'd', 'Desktop')} · ${goW(id, st, 'n', 'Narrow')}`;
const REMOVED = [
  ['M1 Review packet', '#/m1 · 4 states', 'Replaced by one coverage line in the MR drawer (04 §3.2).'],
  ['M2 Agent board', '#/m2 · 4 states', 'Shelved (D14): Herdr and Kanban already do it.'],
  ['M3 Release seal', '#/m3 · 3 states', 'Shelved (D14): a report for people, not for the agent.'],
  ['M4 Context pack', '#/m4 · 3 states', 'Replaced by the three MCP tools (04 §3.1). The agent calls them, nobody copies a page.'],
  ['M5 Spend', '#/m5 · 2 states', 'Shelved (D14): the spike gate would likely fail.'],
  ['Sidebar group "Modules"', 'every screen', 'Nothing left to list.'],
  ['Product map: tiles and rows for M1–M5', 'Product map', 'Only Work, Insight and Settings remain. The "Release owner" role row went with M3.'],
  ['"Open review packet" button and "Not shown here" banner', 'Topic · Review lens', 'The pointer now names the MR drawer line instead.'],
  ['"Review packet" button', 'MR drawer · Checks tab', 'Nothing to open any more.'],
];
const CHANGED_STATIC = [
  ['Product map', 'Chain links and role matrix cover Work, Insight and Settings only. New links: agent decisions, agent self-check, files with no check, Agent context.', '04 §3', ['overview', '']],
  ['Every check table (Topic, MR drawer Checks tab)', 'Verdict cells say who in words and icon: <b>Agent passed</b> (bot), <b>Dev passed</b> (user), <b>QC confirmed</b> (shield). Before: "Passed" with a small name.', '04 §2, BR-S03', ['topic', 'build']],
  ['Decisions list (Topic, Decide lens and rail)', 'Row names the writer (agent · harness · session, or a role), the time and the source links. An old decision reads <b>Superseded by D-xx</b>.', '04 §3.1', ['topic', 'decide']],
  ['MR drawer · Changes tab', 'Per-file "N checks cover this" is now derived from <span class="sd-code-inline">covers</span>, the same join as the Insight line.', '04 §3.2', ['mr-drawer', 'changes']],
  ['Settings tab bar', 'New tab <b>Agent context</b>. At narrow width the tab bar scrolls sideways instead of spilling out.', '04 §3.1', ['settings-agent', '']],
  ['Settings · About', 'Features line says agent context (MCP) instead of review packet.', '04 §3', ['settings-about', '']],
];
SCREENS.push({
  id: 'changes', group: 'overview', title: 'What changed (D14)', icon: 'note', doc: true, isNew: true, refs: ['04 §3.1', '04 §3.2', 'D14'],
  intro: 'Round 2, after D14. The yardstick is now: can the agent fetch the right context and write back what was decided, without a person copying and pasting? Anything that fails that is removed or shelved. This page lists what was removed, what changed and what is new, so it can be checked against <span class="sd-code-inline">docs/spec/04-roadmap-modules.md</span> §3.1 and §3.2.',
  states: [{ k: 'default', label: 'Log', notes: [], html: () => {
    const gen = [];
    SCREENS.forEach((sc) => sc.states.forEach((st) => { if (st.isNew || st.isChanged) gen.push([sc, st, st.isNew ? 'New' : 'Changed']); }));
    const refOf = (sc, st) => [...new Set([...(sc.refs || []).filter((r) => /^(04|BR-C|BR-S|D1|AC-I09)/.test(r)), ...(st.refs || [])])].map((r) => `<span class="wf-ref">${esc(r)}</span>`).join('') || '<span class="sd-faint">–</span>';
    return `<div class="wf-doc-wrap"><h2>Removed</h2><p>Gone from the wireframe: screens, navigation entries and the buttons that led to them.</p>
    <table class="wf-doc-table wf-removed"><thead><tr><th>What</th><th>Where it was</th><th>Why (spec 04 §1, §3)</th></tr></thead><tbody>${REMOVED.map(([a, w, y]) => `<tr><td>${esc(a)}</td><td>${esc(w)}</td><td>${y}</td></tr>`).join('')}</tbody></table>
    <h2>Changed, no new state</h2><table class="wf-doc-table"><thead><tr><th>Where</th><th>What changed</th><th>Spec</th><th>Look</th></tr></thead><tbody>${CHANGED_STATIC.map(([a, w, sp, [id, st]]) => `<tr><td>${a}</td><td>${w}</td><td><span class="wf-ref">${esc(sp)}</span></td><td style="white-space:nowrap">${bothW(id, st)}</td></tr>`).join('')}</tbody></table>
    <h2>New and changed states</h2><p>Generated from the screens, so this list cannot drift. Every state opens at both widths: <b>Desktop</b> 1360 px and <b>Narrow</b> 400 px.</p>
    <table class="wf-doc-table"><thead><tr><th>Screen</th><th>State</th><th></th><th>Spec</th><th>Look</th></tr></thead><tbody>${gen.map(([sc, st, k]) => `<tr><td>${esc(sc.title)}</td><td>${esc(st.label)}</td><td><span class="wf-chg wf-chg-${k.toLowerCase()}" style="margin:0">${k}</span></td><td>${refOf(sc, st)}</td><td style="white-space:nowrap">${bothW(sc.id, st.k)}</td></tr>`).join('')}</tbody></table>
    <h2>Unchanged on purpose</h2><ul class="sd-bullets"><li>Direction: Linear/GitHub feel, dark first, one accent, hairline borders, no card inside a card. No new colour token was added.</li><li>Work and Insight keep the shipped UI from <span class="sd-code-inline">ui/</span> (P1 done). New parts reuse its classes; the few new ones are listed on Components and tokens.</li><li>seamdeck still does not start, schedule or stop an agent (D9). The only new write path is the agent writing to <span class="sd-code-inline">docs/insights/</span> through the MCP tools.</li></ul></div>`;
  } }],
});

/* ── Shell states ────────────────────────────────────────────────────────── */
SCREENS.push({
  id: 'shell', group: 'shell', title: 'App shell states', icon: 'layers', isChanged: true, refs: ['BR-X02', 'AC-X04', 'AC-W07'],
  intro: 'The frame around everything: sidebar of views, topic list, connections, settings, and the mode line. These are the states of the frame itself.',
  states: [
    { k: 'default', label: 'Default', notes: ['Sidebar groups: saved Work views by kind (as shipped), then <b>Insight</b>, <b>Connections</b>. The Modules group of the previous round is gone (D14).', '"Needs attention" is a smart view: topics with a rejection, failure, stale check or blocker. The badge is amber, so it reads as "do something", not as a count of things.', 'Footer mode line is always visible: "Can write · omp" or "Read-only · omp".'], html: () => app({ nav: 'topics', crumbs: crumb('Insight', 'Topics'), main: topicsList(tableWrap(topicRow(TOPICS.RL) + topicRow(TOPICS.EX))) }) },
    { k: 'narrow', label: 'Narrow, menu closed', narrow: true, notes: ['Below 760px the sidebar becomes a drawer behind the menu button; every toolbar keeps one row.', 'Table columns that are only context are dropped (Layer, How), but ID and both verdicts stay.'], html: () => app({ nav: 'topics', crumbs: crumb('Insight', 'Topics'), main: topicsList(tableWrap(topicRow(TOPICS.RL) + topicRow(TOPICS.EX))) }) },
    { k: 'navopen', label: 'Narrow, menu open', narrow: true, notes: ['Drawer over a scrim. Esc and scrim click close it; focus returns to the menu button.'], html: () => app({ nav: 'topics', navOpen: true, crumbs: crumb('Insight', 'Topics'), main: topicsList(tableWrap(topicRow(TOPICS.RL))) }) },
    { k: 'loading', label: 'Loading', notes: ['Config and ping load first. The shell shows a quiet message, not a spinner farm.'], html: () => `<div class="sd-page sd-muted" style="padding:24px">Loading…</div>` },
    { k: 'error', label: 'Core unreachable', notes: ['Full-page: if core cannot answer, nothing else on screen can be trusted. Only Retry and diagnostics.'], html: () => state({ icon: 'warn', tone: 'bad', title: 'seamdeck could not start', text: 'The core did not answer. If you started it by hand, check that <span class="sd-code-inline">seamdeck serve</span> is running.', actions: `<div class="wf-line">${btn('Retry', { icon: 'retry', kind: 'primary' })}${btn('Copy diagnostics', { icon: 'copy' })}</div>` }) },
    { k: 'version', label: 'Version mismatch', notes: ['Core and adapter disagree on major version (BR-X02). Nothing is called, so nothing can half work. The message names both versions and the fix (AC-X04).'], html: () => state({ icon: 'warn', tone: 'bad', title: 'This host needs an update', text: 'seamdeck core is <b>2.0</b>, this host\'s adapter supports <b>≥1.0, &lt;2</b>. Update the seamdeck plugin in your host.', actions: `<div class="wf-line">${btn('How to update', { icon: 'book', kind: 'primary' })}${btn('Copy diagnostics', { icon: 'copy' })}</div>` }) },
    { k: 'home', label: 'No views', notes: ['After a connection exists but no view does: one action, create a view. Same shape as the shipped home state.'], html: () => app({ nav: '', crumbs: '', main: state({ icon: 'layers', title: 'Make your first view', text: 'A view is one list of issues, merge requests or pipelines. You can also open Insight without any connection.', actions: `<div class="wf-line">${btn('New view', { icon: 'plus', kind: 'primary' })}${btn('Open Insight', { icon: 'shield' })}</div>` }) }) },
  ],
});

/* ── First run ───────────────────────────────────────────────────────────── */
SCREENS.push({
  id: 'first-run', group: 'shell', title: 'First run', icon: 'sparkle', refs: ['AC-W07', 'BR-X03', 'BR-X09'],
  intro: 'Three steps, each skippable: connect a tracker, make a view, open Insight. Insight works with no connection at all, because it only needs a repo.',
  states: [
    { k: 'welcome', label: '1 · Connect', notes: ['Two doors, not a wizard: Work needs a tracker; Insight needs only a folder. The user picks what they came for.', 'Detects a signed-in CLI and offers it first, because it needs no secret.'], html: () => app({ nav: '', main: state({ icon: 'layers', title: 'Welcome to seamdeck', text: 'See what to do, what is proven, and what is about to ship, next to your agent.', actions: `<div class="wf-line" style="flex-direction:column;align-items:stretch;width:300px"><button type="button" class="sd-btn sd-btn-primary" style="height:34px">${ico('git')}Connect GitLab (glab is signed in as @sam)</button><button type="button" class="sd-btn" style="height:34px">${ico('git')}Connect GitHub or Linear</button><button type="button" class="sd-btn" style="height:34px">${ico('shield')}Just open Insight for this folder</button></div>` }) }) },
    { k: 'view', label: '2 · First view', notes: ['Proposes a sensible first view (issues assigned to me in the project of the open folder) so the user can accept instead of fill a form.'], html: () => app({ nav: '', main: state({ icon: 'issues', title: 'Your first view', text: 'Issues assigned to you in <b>acme/web/demo</b>.', actions: `<div class="wf-line">${btn('Create this view', { kind: 'primary' })}${btn('Choose something else', { icon: 'sliders' })}</div>` }) }) },
    { k: 'importing', label: 'Imported', notes: ['If the host kept views before, they are imported silently and the result is stated (AC-W07).'], html: () => app({ nav: 'v1', main: `<div class="sd-pad" style="padding-top:20px">${banner('info', 'download', '<b>Imported 3 views</b> from omp. Stored in work.json; no token was copied.', btn('See views'))}</div>`, overlay: '' }) },
  ],
});

/* ── Palette ─────────────────────────────────────────────────────────────── */
const pal = (q, groups, sel = 0) => `<div class="wf-scrim" style="z-index:70"></div><div class="sd-palette" style="position:absolute;z-index:71"><div class="sd-pal" role="dialog" aria-label="Command palette"><div class="sd-pal-in">${ico('search')}<input value="${esc(q)}" aria-label="Search" placeholder="Jump to a topic, check, issue or MR"><span class="sd-kbd">Esc</span></div><div class="sd-pal-list">${groups.map(([g, items]) => `<div class="sd-pal-g">${g}</div>${items.map((i, n) => `<div class="sd-pal-i" aria-selected="${g === groups[0][0] && n === sel}">${i[0]}<span>${i[1]}</span><span class="sd-spacer"></span><span class="sd-hint">${i[2] || ''}</span></div>`).join('')}`).join('') || `<div class="sd-pop-empty" style="padding:16px">No match for "${esc(q)}".</div>`}</div><div class="sd-pal-foot"><span>${kbd('↑')} ${kbd('↓')} move</span><span>${kbd('Enter')} open</span><span>${kbd('Shift+Enter')} add to chat</span></div></div></div>`;
SCREENS.push({
  id: 'palette', group: 'shell', title: 'Command palette', icon: 'cmd', refs: ['BR-Q01', 'BR-X05'],
  intro: 'Check IDs are stable and everyone quotes them (BR-Q01), so a typed ID is the fastest way to anywhere. Proposed, not in the spec: it is cheap and every host has a keyboard.',
  states: [
    { k: 'id', label: 'Typing an ID', notes: ['Stable IDs make this possible: "RL-0" finds checks of the RL topic. Result shows the verdict glyph so it doubles as a quick status check.', 'Shift+Enter puts the item in the chat composer, same rule as the button (unsent).'], html: () => `<div style="position:relative;height:100%">${topicPage(TOPICS.RL, 'build')}${pal('RL-0', [['Checks', TOPICS.RL.checks.slice(0, 4).map((c) => [cs(overall(c)), `<span class="sd-id">${c.id}</span> ${esc(c.text.slice(0, 50))}…`, 'check'])], ['Topics', [[ico('shield'), 'RL · Login rate limit', '4 recheck']]]])}</div>` },
    { k: 'empty', label: 'No match', html: () => `<div style="position:relative;height:100%">${topicPage(TOPICS.RL, 'build')}${pal('zzz', [])}</div>`, notes: ['Says it found nothing; no fuzzy guess presented as a result.'] },
    { k: 'actions', label: 'Actions', html: () => `<div style="position:relative;height:100%">${topicPage(TOPICS.RL, 'build')}${pal('>', [['Actions', [[ico('chat'), 'Add this topic to chat'], [ico('download'), 'Export checks for QC'], [ico('refresh'), 'Refresh now'], [ico('sun'), 'Switch theme']]]])}</div>`, notes: ['">" switches to actions. Write actions appear only when the host may write.'] },
  ],
});

/* ── Components and tokens ───────────────────────────────────────────────── */
const TOK = { dark: { bg: '#0f1011', fg2: '#d0d6e0', muted: '#8f959e', faint: '#5d6168', ok: '#4cb782', warn: '#e2b341', danger: '#eb5757', accent: '#7c82ff' }, light: { bg: '#ffffff', fg2: '#3b4148', muted: '#5f6872', faint: '#9aa1a9', ok: '#1a7f37', warn: '#9a6700', danger: '#cf222e', accent: '#5e6ad2' } };
SCREENS.push({
  id: 'components', group: 'system', title: 'Components and tokens', icon: 'table', doc: true, isChanged: true, refs: ['D8', 'AC-X08'],
  intro: 'What is new, what is reused, and the numbers behind the colour choices.',
  states: [{ k: 'default', label: 'Sheet', notes: [], html: () => `<div class="wf-doc-wrap">
   <h2>Check state: six shapes</h2><p>Colour only reinforces. Each state has its own shape and a spoken name (WCAG 1.4.1). The same set is used in the table, the proof bar legend, the drawer and the palette.</p>
   <table class="wf-doc-table"><thead><tr><th>Glyph</th><th>Name</th><th>Meaning (spec 03 §4.4)</th><th>Colour token</th><th>Vietnamese</th></tr></thead><tbody>
   ${[['nv', 'Not verified', 'Nobody has proven it', '--sd-muted', 'Chưa kiểm'], ['wait', 'Waiting for QC', 'Dev or agent passed, QC has not said', '--sd-warn', 'Dev đã kiểm, chờ QC'], ['ok', 'Confirmed', 'Dev pass and QC pass', '--sd-ok', 'Đã xác nhận'], ['rej', 'QC rejected', 'QC says fail (outranks everything)', '--sd-danger', 'QC bác'], ['blk', "QC can't verify", 'QC could not run it; reason shown', '--sd-warn + hatch', 'QC không kiểm được'], ['fail', 'Dev failed', 'The dev or agent check itself failed', '--sd-danger, outline', 'Dev kiểm lỗi']].map(([k, n, m, t, v]) => `<tr><td>${cs(k, true)}</td><td>${n}</td><td>${m}</td><td><code>${t}</code></td><td>${v}</td></tr>`).join('')}</tbody></table>
   <p class="sd-hint">Priority when two verdicts disagree: QC rejected, then QC cannot verify, then dev failed, then confirmed, then waiting, then not verified. Retired checks have no state. A small amber dot on any glyph means that verdict was made at an older commit than the code now (the Recheck chip says the same in words), so a green glyph is never a silent pass (BR-N08).</p>
   <h2>New components</h2><div class="wf-two"><div class="sd-card"><div class="sd-card-head"><span>Proof bar and legend</span></div>${prog(countsOf(TOPICS.RL))}<div style="height:8px"></div>${legend(countsOf(TOPICS.RL))}</div>
    <div class="sd-card"><div class="sd-card-head"><span>Proof chip, stale, tags, owners</span></div><div class="wf-line">${insChip('RL')}${insChip('EX')}${stale('Recheck')}${tag('3f2a9c1')}${tag('no proof', 'warn')}${tag('missing', 'bad')}${tag('P3', '', '')}<span class="sd-owner">BE</span><span class="sd-owner sd-owner-me">PO · you</span><span class="sd-unknown">${ico('help')}unknown</span>${chk('CHK-RL-03')}</div></div></div>
   <h2>Who said it: agent, dev, QC</h2><p>Three different parties can put a verdict on a check. They differ in <b>words and icon</b>, never in an extra colour, and one never turns into another: an agent pass stays a self check until QC says so (BR-Q03, BR-S03).</p>
    <table class="wf-doc-table"><thead><tr><th>Where</th><th>Looks like</th><th>Means</th><th>Written by</th></tr></thead><tbody>
    <tr><td>Dev cell</td><td><span class="wf-line">${ico('bot', 'sd-icon-xs')}<b>Agent passed</b></span></td><td>A self check by an agent. Carries harness, session, commit and evidence.</td><td><span class="sd-code-inline">seamdeck.record_check</span> or the agent's own file edit</td></tr>
    <tr><td>Dev cell</td><td><span class="wf-line">${ico('user', 'sd-icon-xs')}<b>Dev passed</b></span></td><td>A self check by a person.</td><td>The developer, in the file</td></tr>
    <tr><td>QC cell</td><td><span class="wf-line">${ico('shieldok', 'sd-icon-xs')}<b>QC confirmed</b></span></td><td>A receipt from QC, read from the tracker comment. Only this can make a check green.</td><td>QC, on GitLab or in the pasted table. No tool can write it</td></tr>
    <tr><td>Decision</td><td><span class="wf-line">${ico('bot', 'sd-icon-xs')}agent · claude-code · session 8f3a</span></td><td>Recorded by an agent, with the time and links to its sources.</td><td><span class="sd-code-inline">seamdeck.record_decision</span></td></tr>
    <tr><td>Decision</td><td><span class="wf-line">${ico('user', 'sd-icon-xs')}PO</span></td><td>Recorded by a person, same row layout.</td><td>The author, in the file</td></tr></tbody></table>
    <h2>Reused as shipped</h2><p>Sidebar and nav items, toolbar, segmented control, chips, popovers, rows and groups, board cards, drawer, tabs, dialogs, toasts, notices, skeleton, state, label, avatar, pipeline glyphs, diff, log, markdown. Nothing in this set was restyled.</p>
   <h2>Contrast (WCAG, computed here from the shipped tokens)</h2><table class="wf-doc-table"><thead><tr><th>Pair</th><th>Dark</th><th>Light</th><th>Needs</th></tr></thead><tbody>
   ${[['muted text on bg', 'muted', 'bg', '4.5'], ['secondary text on bg', 'fg2', 'bg', '4.5'], ['ok glyph on bg', 'ok', 'bg', '3'], ['warn glyph on bg', 'warn', 'bg', '3'], ['danger glyph on bg', 'danger', 'bg', '3'], ['accent link on bg', 'accent', 'bg', '4.5'], ['faint (decorative only)', 'faint', 'bg', '3']].map(([l, a, b2, need]) => { const d = ratio(TOK.dark[a], TOK.dark[b2]), li = ratio(TOK.light[a], TOK.light[b2]); const f = (v) => (parseFloat(v) >= parseFloat(need) ? `${v}:1 ✓` : `<b class="sd-tone-bad">${v}:1 ✗</b>`); return `<tr><td>${l}</td><td>${f(d)}</td><td>${f(li)}</td><td>${need}:1</td></tr>`; }).join('')}</tbody></table>
   <p class="sd-hint">Anything marked ✗ is not used for text in these screens. <code>--sd-faint</code> is limited to decoration and disabled looks.</p>
   <h2>Language (en and vi)</h2><p>Vietnamese strings run about 20% longer. Chips and cells wrap or grow, never clip, and no verdict is ever shown as an abbreviation.</p>
   <div class="wf-two"><div class="sd-card"><div class="sd-card-head"><span>English</span></div><div class="wf-line">${cs('wait')} Dev passed, waiting for QC</div><div class="wf-line" style="margin-top:6px">${cs('rej')} QC rejected</div><div class="wf-line" style="margin-top:6px">${stale('Recheck')}</div></div><div class="sd-card"><div class="sd-card-head"><span>Tiếng Việt</span></div><div class="wf-line">${cs('wait')} Dev đã kiểm, chờ QC</div><div class="wf-line" style="margin-top:6px">${cs('rej')} QC bác</div><div class="wf-line" style="margin-top:6px">${stale('Cần kiểm lại')}</div></div></div>
   <h2>Keyboard (proposed, only the new parts)</h2><table class="wf-doc-table"><thead><tr><th>Where</th><th>Key</th><th>Does</th></tr></thead><tbody><tr><td>Anywhere</td><td>${kbd('⌘K')}</td><td>Command palette</td></tr><tr><td>Topic</td><td>${kbd('1')}–${kbd('4')}</td><td>Build, Review, Verify, Decide</td></tr><tr><td>Check table</td><td>${kbd('↑')} ${kbd('↓')} ${kbd('Enter')}</td><td>Move, open drawer</td></tr><tr><td>Drawer</td><td>${kbd('J')} ${kbd('K')} ${kbd('Esc')}</td><td>Next or previous check, close</td></tr><tr><td>Board card</td><td>${kbd('M')}</td><td>Move menu (drag is never the only way)</td></tr></tbody></table>
   <h2>Responsive</h2><ul class="sd-bullets"><li>≥ 1100px: sidebar + content + side rail (topic).</li><li>760–1100px: rail drops under the main column.</li><li>&lt; 760px: sidebar becomes a drawer; check rows become two lines (sentence, then both verdicts); drawers go full page; touch targets ≥ 44px via row height.</li></ul></div>` }],
});
