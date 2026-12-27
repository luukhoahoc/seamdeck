/* work.js: Work screens. The shipped views (list, board, timeline, MR, pipeline, drawers) keep their layout;
 * what is new here is marked: insight chip on rows (BR-N09), Insight section in drawers, Checks tab on MRs. */

const prioIc = (p) => `<svg class="sd-icon sd-prio" viewBox="0 0 16 16" aria-label="Priority ${p}"><rect x="2" y="9" width="3" height="5" rx="1" fill="${p === 'P3' || p === 'P2' || p === 'P1' ? 'currentColor' : 'var(--sd-border-strong)'}"/><rect x="6.5" y="6" width="3" height="8" rx="1" fill="${p === 'P2' || p === 'P1' ? 'currentColor' : 'var(--sd-border-strong)'}"/><rect x="11" y="2.5" width="3" height="11.5" rx="1" fill="${p === 'P1' ? 'currentColor' : 'var(--sd-border-strong)'}"/></svg>`;
const due = (d, late) => (d ? `<span class="sd-due ${late ? 'sd-due-late' : ''}">${ico('cal')}${esc(d)}</span>` : '');
/* new: per-topic proof chip, shown wherever a ref matches a topic */
function insChip(id, extra = '') {
  const t = id && (TOPICS[id] || EXTRA_TOPICS.find((x) => x.id === id));
  if (!t) return '';
  const c = countsOf(t); const tot = c.ok + c.wait + c.rej + c.blk + c.fail + c.nv;
  const tone = c.rej + c.fail ? 'bad' : staleOf(t) || c.wait ? 'warn' : c.ok === tot ? 'ok' : 'idle';
  return `<span class="sd-proof sd-proof-${tone}" title="${c.ok} of ${tot} confirmed by QC${staleOf(t) ? ', ' + staleOf(t) + ' need a recheck' : ''}">${ico('shield')}${c.ok}/${tot}</span>${extra}`;
}
function issueRow(i, o = {}) {
  return `<button type="button" class="sd-row sd-irow" ${o.cur ? 'aria-current="true"' : ''} ${i.closed ? 'data-closed="true"' : ''}>${prioIc(i.prio)}<span class="sd-key">${o.repo ? i.key : '#' + i.n}</span>${gl(i.status)}
    <span class="sd-row-title"><span class="sd-ellipsis">${esc(i.title)}</span><span class="sd-labels sd-hide-narrow">${i.labels.map(lbl).join('')}</span></span>
    <span class="sd-row-side">${i.topic ? insChip(i.topic) : ''}<span class="sd-cell sd-num sd-cell-sm sd-hide-narrow">${i.comments ? ico('chat', 'sd-icon-xs') + i.comments : ''}</span><span class="sd-cell sd-cell-due sd-hide-narrow">${due(i.due, i.due === 'Dec 12')}</span><span class="sd-cell sd-slot-people">${people(i.who).replace('<span class="sd-faint">Unassigned</span>', '')}</span><time class="sd-cell sd-num sd-muted sd-cell-time">${i.ago}</time></span></button>`;
}
function issueGroups(list, o = {}) {
  return STATUS_ORDER.map(([k, n]) => { const g = list.filter((i) => i.status === k); if (!g.length) return ''; return `<button type="button" class="sd-group" aria-expanded="true">${caret()}${gl(k)}<span class="sd-group-name">${n}</span><span class="sd-nav-count">${g.length}</span></button>${g.map((i) => issueRow(i, { cur: i.n === o.cur })).join('')}`; }).join('');
}
const issueFilters = (extra = '') => `${chip('Assignee: anyone', { icon: 'user' })}${chip('Label', { icon: 'tag' })}${chip('Milestone', { icon: 'cal' })}${chip('Has insight', { icon: 'shield' })}${extra}<span class="sd-toolbar-gap"></span><span class="sd-hint">Group by</span>${chip('Status')}`;
const LAYOUTS = [['list', 'List', 'list'], ['board', 'Board', 'board'], ['timeline', 'Timeline', 'gantt']];
function workApp(o) {
  return app({ nav: o.nav || 'v1', write: o.write, host: o.host, main: `<div class="sd-pane-wrap">${o.head}${o.body}</div>`, overlay: o.overlay || '', banner: o.banner });
}
function issuesPage({ layout = 'list', body, write = true, overlay = '', banner = '', detail = '', filters = true, sub = 'Acme · demo · 6 open', pins = {} }) {
  const head = workHead({ name: 'Team backlog', sub: sub, layouts: LAYOUTS, active: layout, filters: filters ? issueFilters() : '', write });
  return app({ nav: 'v1', write, main: `${head}<div class="sd-work" ${detail ? 'data-detail="split"' : ''}><div class="sd-pane">${body}</div>${detail}</div>`, overlay, banner });
}

SCREENS.push({
  id: 'work-list', group: 'work', title: 'Issues: list', icon: 'issues', refs: ['BR-W04', 'BR-W07', 'AC-W02', 'AC-W06', 'BR-N09'],
  intro: 'The shipped list view, grouped and filterable. One addition: a proof chip on every row whose issue is a ref of an Insight topic (BR-N09), so a lead sees trust level without opening anything.',
  states: [
    { k: 'default', label: 'Default', notes: ['Rows are unchanged from the shipped list (priority, key, status, title, labels, side cells). The only new element is the <b>proof chip</b> (shield + confirmed/total).', 'Chip tone: red if any check is rejected or failing, amber if rechecks or QC waiting, green only when all are confirmed. Hover gives the sentence.', 'Filter "Has insight" is new and cheap: refs already exist.', 'Group by is per view and lives in the URL, same as filters and the open item.'],
      html: () => issuesPage({ body: `<div class="sd-list">${issueGroups(ISSUES)}</div>`, filters: true }) },
    { k: 'loading', label: 'Loading', html: () => issuesPage({ body: skRows(8), sub: 'Loading…' }), notes: ['Skeleton keeps row height 40px so the page does not jump.'] },
    { k: 'empty', label: 'Empty', notes: ['Two different empties: no items at all (create or widen) vs filters hiding everything (clear filters). Never the same message.'],
      html: () => issuesPage({ body: state({ icon: 'search', title: 'No issues match these filters', text: 'Assignee "anyone" and label "bug" leave nothing in this view.', actions: btn('Clear filters', { icon: 'x' }) }), sub: '0 of 6 shown' }) },
    { k: 'error', label: 'Error', notes: ['401 gets its own message and the fix (sign in again or set the token env var, by name only, BR-X03). Other failures show the tracker message and a retry.'],
      html: () => issuesPage({ body: `<div class="sd-pad" style="padding-top:12px">${banner('bad', 'warn', '<b>GitLab says the token has expired.</b> Run <span class="sd-code-inline">glab auth login</span> or set the variable named in Connections. The token value is never shown here.', btn('Retry', { icon: 'retry' }) + btn('Open connection'))}</div>`, filters: false, sub: 'Could not load' }) },
    { k: 'readonly', label: 'Read-only', notes: ['Read-only hides every write control instead of disabling it (AC-W02): no New issue, no drag, no inline edit. The sidebar footer says why.'],
      html: () => issuesPage({ body: `<div class="sd-list">${issueGroups(ISSUES)}</div>`, write: false }) },
    { k: 'group', label: 'Group scope', notes: ['Group views prefix every key with the repo (BR-W06): <code>demo#12</code> instead of <code>#12</code>.'],
      html: () => issuesPage({ body: `<div class="sd-list">${issueGroups(ISSUES.map((i) => ({ ...i, key: i.key })))}</div>`.replace(/<span class="sd-key">#(\d+)<\/span>/g, '<span class="sd-key">demo#$1</span>'), sub: 'Group · acme/web · 6 open' }) },
  ],
});

/* ── board ───────────────────────────────────────────────────────────────── */
function tcard(i, o = {}) {
  return `<button type="button" class="sd-tcard" ${o.cur ? 'aria-current="true"' : ''} ${o.drag ? 'data-dragging="true"' : ''} ${o.busy ? 'data-busy="true"' : ''}><span class="sd-tcard-top">${prioIc(i.prio)}<span class="sd-key">${i.key}</span>${i.topic ? insChip(i.topic) : ''}${o.busy ? ico('refresh', 'sd-spin sd-icon-xs') : ''}</span><span class="sd-tcard-title">${esc(i.title)}</span><span class="sd-tcard-foot"><span class="sd-labels">${i.labels.map(lbl).join('')}</span>${due(i.due, i.due === 'Dec 12')}${people(i.who).replace('<span class="sd-faint">Unassigned</span>', '')}</span></button>`;
}
function board(o = {}) {
  const cols = [['backlog', 'Backlog'], ['doing', 'In progress'], ['review', 'In review'], ['done', 'Done']];
  return `<div class="sd-board">${cols.map(([k, n]) => { const l = ISSUES.filter((i) => i.status === k); return `<section class="sd-col" ${o.drop === k ? 'data-drop="true"' : ''} aria-label="${n}"><div class="sd-col-head">${gl(k)}<span class="sd-group-name">${n}</span><span class="sd-nav-count">${l.length}</span>${o.write === false ? '' : ibtn('plus', 'New in ' + n)}</div><div class="sd-col-list">${l.length ? l.map((i) => tcard(i, { drag: o.drag === i.n, busy: o.busy === i.n })).join('') : '<div class="sd-col-empty">Nothing here</div>'}${o.drop === k ? '<div class="sd-col-empty" style="border-color:var(--sd-accent);color:var(--sd-fg)">Drop to move to ' + n + '</div>' : ''}</div></section>`; }).join('')}</div>`;
}
SCREENS.push({
  id: 'work-board', group: 'work', title: 'Issues: board', icon: 'board', refs: ['BR-W07', 'BR-W06', 'AC-W05'],
  intro: 'Columns are labels, in the order the view defines. A ticket with several column labels sits in the first (BR-W07).',
  states: [
    { k: 'default', label: 'Default', fixed: true, notes: ['Card gets the same proof chip as list rows. Nothing else added: the board stays about flow, not proof.', 'Column "+" creates in that column. Hidden when read-only.'], html: () => issuesPage({ layout: 'board', body: board(), filters: true }) },
    { k: 'dragging', label: 'Dragging', fixed: true, notes: ['Target column gets the accent wash and a drop slot with the destination in words. Source card dims.', 'Keyboard: focus card, <span class="sd-kbd">M</span> opens a move menu. Drag is never the only way (a11y).'], html: () => issuesPage({ layout: 'board', body: board({ drop: 'review', drag: 31 }) }) },
    { k: 'saving', label: 'Saving', fixed: true, notes: ['Optimistic move, card shows a spinner and ignores input until the tracker answers. On failure the card snaps back and a toast says why.'], html: () => issuesPage({ layout: 'board', body: board({ busy: 31 }) }) },
    { k: 'conflict', label: 'Conflict', fixed: true, notes: ['Someone else edited the ticket (BR-W06): nothing is written, the card refreshes to the latest, the toast names the cause. No silent overwrite.'], html: () => issuesPage({ layout: 'board', body: board(), overlay: toast('error', '<b>demo#31</b> was changed by @tuan a moment ago. Showing the latest, nothing was moved.') }) },
    { k: 'readonly', label: 'Read-only', fixed: true, notes: ['No drag handles, no column "+", cards still open. A one-line hint tells the user how to enable write for this host.'], html: () => issuesPage({ layout: 'board', body: `<div class="sd-inset">${banner('info', 'lock', 'This host is read-only. Turn on write for <b>omp</b> in Settings › Hosts to move tickets.', `<a class="sd-linkbtn" href="#">Open settings</a>`)}</div>${board({ write: false })}`, write: false }) },
  ],
});

/* ── timeline ────────────────────────────────────────────────────────────── */
function gantt() {
  const px = 30, days = 'Dec 8,9,10,11,12,13,14,15,16,17,18,19,20,21'.split(',').map((d, i) => i === 0 ? 'Dec 8' : d);
  const rows = [['demo#31', 'Retry-After missing', 1, 5, 'doing', true], ['demo#12', 'Limit failed logins', 0, 7, 'doing'], ['demo#18', 'Export monthly report as CSV', 2, 9, 'review'], ['demo#40', 'Seed 50k rows', 3, 6, 'backlog'], ['demo#25', 'Weekly email digest', 6, 14, 'backlog', false, true]];
  const w = days.length * px;
  return `<div class="sd-tl wf-tl" style="--px:${px}px"><div class="sd-tl-names"><div class="sd-tl-head">Issue</div><div class="sd-tl-grouprow">${ico('down', 'sd-icon-xs')}In progress<span class="sd-nav-count">3</span></div>${rows.map((r) => `<button type="button" class="sd-tl-name">${gl(r[4])}<span class="sd-key">${r[0]}</span><span>${esc(r[1])}</span></button>`).join('')}</div>
   <div class="sd-tl-canvas" style="width:${w}px"><div class="sd-tl-head sd-tl-scale">${days.map((d, i) => `<span class="sd-tl-tick-label ${d === 'Dec 8' || d === 'Dec 15' ? 'sd-tl-tick-major' : ''}" style="left:${i * px}px">${d}</span>`).join('')}<span class="sd-tl-now" style="left:${3 * px + 14}px">Today</span></div>
   <div class="sd-tl-body">${days.map((_, i) => `<i class="sd-tl-tick ${i % 7 === 0 ? 'sd-tl-tick-strong' : ''}" style="left:${i * px}px"></i>`).join('')}<i class="sd-tl-today" style="left:${3 * px + 14}px"></i>
   <div class="sd-tl-row sd-tl-row-group"></div>${rows.map((r) => `<div class="sd-tl-row"><button type="button" class="sd-tl-bar" ${r[5] ? 'data-late="true"' : ''} ${r[6] ? 'data-nodue="true"' : ''} style="left:${r[2] * px}px;width:${(r[3] - r[2]) * px}px;color:var(--sd-accent)"><span>${esc(r[1])}</span></button></div>`).join('')}</div></div></div>`;
}
SCREENS.push({
  id: 'work-timeline', group: 'work', title: 'Issues: timeline', icon: 'gantt', refs: ['BR-W08', 'AC-W08'],
  intro: 'Gantt by due date; without a due date the bar runs from created to closed, minimum 3 days (BR-W08). Unchanged from the shipped view.',
  states: [{ k: 'default', label: 'Default', fixed: true, notes: ['Late items get a red inset ring, not just a red label. Bars with no due date are drawn lighter so no one reads an estimate as a plan.', 'Today is a line plus a pill, readable even when the bar colour matches.'], html: () => issuesPage({ layout: 'timeline', body: `<div style="overflow:auto;height:100%">${gantt()}</div>` }) }],
});

/* ── MRs ─────────────────────────────────────────────────────────────────── */
const STALE_EX = () => staleOf(TOPICS.EX);
const mrGlyph = (m) => gl(m.state === 'merged' ? 'merged' : m.draft ? 'draft' : 'open');
function mrRow(m, o = {}) {
  const stale_ = m.topic === 'EX';
  return `<button type="button" class="sd-row sd-irow" ${o.cur ? 'aria-current="true"' : ''} ${m.state === 'merged' ? 'data-closed="true"' : ''}><span></span><span class="sd-key">${m.key}</span>${mrGlyph(m)}
   <span class="sd-row-title"><span class="sd-ellipsis">${m.draft ? '<span class="sd-tag" style="margin-right:6px">Draft</span>' : ''}${esc(m.title)}</span><span class="sd-branch sd-hide-narrow">${m.branch}</span></span>
   <span class="sd-row-side">${m.topic ? insChip(m.topic, stale_ ? stale(STALE_EX() + ' stale') : '') : ''}<span class="sd-cell sd-hide-narrow"><span class="sd-diffstat"><span class="sd-add">${m.diff.split(' ')[0]}</span><span class="sd-del">${m.diff.split(' ')[1]}</span></span></span>${m.state === 'open' ? `<span class="sd-cell">${gl(m.ci)}</span>` : ''}<span class="sd-cell sd-slot-people">${people(m.who).replace('<span class="sd-faint">Unassigned</span>', '')}</span><time class="sd-cell sd-num sd-muted sd-cell-time">${m.ago}</time></span></button>`;
}
function mrPage(body, o = {}) {
  return app({ nav: 'v3', write: o.write, overlay: o.overlay || '', main: `${workHead({ icon: 'mr', name: 'Review queue', sub: 'Acme · demo · 3 open', filters: `${chip('Author: anyone', { icon: 'user' })}${chip('Pipeline: any', { icon: 'pipeline' })}${chip('Has insight', { icon: 'shield' })}<span class="sd-toolbar-gap"></span><span class="sd-hint">Group by</span>${chip('State')}` })}<div class="sd-work" ${o.detail ? 'data-detail="split"' : ''}><div class="sd-pane">${body}</div>${o.detail || ''}</div>` });
}
SCREENS.push({
  id: 'work-mrs', group: 'work', title: 'Merge requests', icon: 'mr', refs: ['BR-N08', 'BR-N09', 'BR-Q10'],
  intro: 'The review queue. New: proof chip plus a "stale" chip when a topic has checks verified before the MR\'s current head, so the reviewer knows which MRs are safe to skim.',
  states: [
    { k: 'default', label: 'Default', notes: ['The stale chip (a count) is the number of checks whose commit is behind this MR head. It is the one thing a reviewer cannot see from CI.', 'Pipeline glyph keeps the shipped shape set (tick, cross, spinner). Diff stat uses +/− with colour and sign, never colour alone.', 'Draft is a tag, not a muted row, so it still reads in grayscale.'],
      html: () => mrPage(`<div class="sd-list"><button type="button" class="sd-group" aria-expanded="true">${caret()}${gl('open')}<span class="sd-group-name">Open</span><span class="sd-nav-count">3</span></button>${MRS.filter((m) => m.state === 'open').map((m) => mrRow(m)).join('')}<button type="button" class="sd-group" aria-expanded="true">${caret()}${gl('merged')}<span class="sd-group-name">Merged</span><span class="sd-nav-count">1</span></button>${MRS.filter((m) => m.state === 'merged').map((m) => mrRow(m)).join('')}</div>`) },
    { k: 'loading', label: 'Loading', html: () => mrPage(skRows(6)), notes: ['Same skeleton as issues.'] },
    { k: 'empty', label: 'Empty', html: () => mrPage(state({ icon: 'mr', title: 'Nothing to review', text: 'No open merge requests assigned to your team.' })), notes: ['A good empty: say the queue is clear, no illustration needed.'] },
  ],
});

/* ── pipelines ───────────────────────────────────────────────────────────── */
function pipeRow(p) {
  return `<button type="button" class="sd-row sd-irow"><span></span><span class="sd-key">${p.id}</span>${gl(p.status)}<span class="sd-row-title"><span class="sd-ellipsis">${esc(p.status[0].toUpperCase() + p.status.slice(1))}</span><span class="sd-branch">${p.ref}</span>${p.mr ? `<span class="sd-chk-link">${p.mr}</span>` : ''}</span><span class="sd-row-side"><span class="sd-id">${p.sha}</span><span class="sd-cell sd-num sd-muted">${p.dur}</span><time class="sd-cell sd-num sd-muted sd-cell-time">${p.ago}</time></span></button>`;
}
function pipePage(body, o = {}) {
  return app({ nav: 'v4', overlay: o.overlay || '', write: o.write, main: `${workHead({ icon: 'pipeline', name: 'demo CI', sub: 'Acme · demo · all branches', filters: `${chip('Branch: any', { icon: 'branch' })}${chip('Status: any')}` })}<div class="sd-work" ${o.detail ? 'data-detail="split"' : ''}><div class="sd-pane">${body}</div>${o.detail || ''}</div>` });
}
SCREENS.push({
  id: 'work-pipelines', group: 'work', title: 'Pipelines', icon: 'pipeline', refs: ['BR-W04', 'AC-W06'],
  intro: 'GitLab only lists pipelines per project, so a group scope is not allowed here and the view form says so (BR-W04).',
  states: [
    { k: 'default', label: 'Default', notes: ['Status uses 8 glyph shapes (success, failed, running, pending, canceled, manual, skipped, created), each with an accessible name.', 'MR number is a link: pipeline to MR in one click.'], html: () => pipePage(`<div class="sd-list">${PIPES.map(pipeRow).join('')}</div>`) },
    { k: 'one-project', label: 'Needs 1 project', notes: ['Shown when the saved view uses a group. Not an error: an explanation with the one action that fixes it.'], html: () => pipePage(state({ icon: 'pipeline', title: 'Pipelines need exactly one project', text: 'GitLab lists pipelines per project. This view points at the group <b>acme/web</b>. Pick a project to continue.', actions: btn('Edit view', { icon: 'sliders', kind: 'primary' }) })) },
    { k: 'loading', label: 'Loading', html: () => pipePage(skRows(6)), notes: ['Skeleton.'] },
  ],
});

/* ── issue drawer ────────────────────────────────────────────────────────── */
function insightSection(topicId, o = {}) {
  const t = TOPICS[topicId];
  if (!t) return `<div class="sd-section"><div class="sd-section-head"><span>Insight</span></div><div class="sd-banner">${ico('shield')}<p>No insight for this issue. An agent can write one: it appears here once <b>demo#9</b> is in its <span class="sd-code-inline">refs</span>.</p>${btn('Add request to chat', { icon: 'chat' })}</div></div>`;
  const c = countsOf(t);
  const rows = [...t.checks].filter((x) => !x.retired && overall(x) !== 'ok').sort((a, b) => ['rej', 'fail', 'blk', 'nv', 'wait'].indexOf(overall(a)) - ['rej', 'fail', 'blk', 'nv', 'wait'].indexOf(overall(b))).slice(0, 3);
  return `<div class="sd-section"><div class="sd-section-head"><span>Insight · ${esc(t.id)}</span><a class="sd-linkbtn" href="#">Open topic</a></div>
   <div class="sd-card" style="padding:12px 14px;margin:0">${prog(c)}<div style="height:8px"></div>${legend(c)}
   <div class="sd-ct" style="margin-top:10px;border-radius:6px">${rows.map((x) => `<div class="sd-oi" style="grid-template-columns:20px 1fr auto">${cs(overall(x))}<div class="sd-oi-text"><span>${esc(x.text)}</span><div class="sd-oi-meta">${chk(x.id)}${x.qc && x.qc.v === 'fail' ? tag('QC rejected', 'bad') : ''}${x.commit && x.commit !== HEAD ? stale('Recheck') : ''}</div></div><span></span></div>`).join('')}</div>
   <p class="sd-hint" style="margin:8px 0 0">${t.checks.filter((x) => !x.retired).length - rows.length - c.ok} more need a verdict · newest QC receipt ${esc(t.checks[0].qc.at)}</p></div></div>`;
}
function issueDrawer(i, o = {}) {
  const w = o.write !== false;
  return `<aside class="sd-drawer" role="dialog" aria-label="${esc(i.key)}"><div class="sd-drawer-head"><span class="sd-key">${esc(i.key)}</span>${ibtn('copy', 'Copy link')}${ibtn('max', 'Expand')}${ibtn('ext', 'Open in GitLab')}${ibtn('x', 'Close')}</div>
   ${o.banner || ''}
   <div class="sd-drawer-body"><div class="sd-drawer-inner">${o.loading ? `<div class="sd-skeleton" style="height:26px;width:70%"></div><div style="height:14px"></div>${skRows(5)}` : `
    <h2 class="sd-drawer-title">${esc(i.title)}</h2>
    <dl class="sd-props"><dt>Status</dt><dd>${gl(i.status)} ${STATUS_ORDER.find((x) => x[0] === i.status)[1]}</dd><dt>Assignee</dt><dd>${people(i.who)}${i.who.length ? i.who.join(', ') : ''}</dd><dt>Labels</dt><dd>${labels(i.labels)}${w ? '<button type="button" class="sd-chip">+ Label</button>' : ''}</dd><dt>Priority</dt><dd>${prioIc(i.prio)} ${i.prio}</dd><dt>Due</dt><dd>${i.due ? due(i.due, o.late) : '<span class="sd-faint">None</span>'}</dd><dt>Milestone</dt><dd>Sprint 24</dd></dl>
    <div class="sd-section"><div class="sd-section-head"><span>Description</span>${w ? ibtn('edit', 'Edit description') : ''}</div><div class="sd-md"><p>Count failed logins per account in a sliding 10-minute window. The 5th failure locks the account for 15 minutes.</p><ul><li class="sd-md-task"><input type="checkbox" checked disabled>Counter per account</li><li class="sd-md-task"><input type="checkbox" disabled>Shared store across instances</li></ul></div></div>
    ${insightSection(i.topic)}
    <div class="sd-section"><div class="sd-section-head"><span>Activity</span><span class="sd-count">4</span></div>
     <div class="sd-thread"><div class="sd-note">${av('linh')}<div><b>linh</b> <span class="sd-muted">2d ago</span><div class="sd-md"><p>Lockout works on the API. UI timer next.</p></div></div></div><div class="sd-note">${av('mai')}<div><b>mai</b> <span class="sd-muted">1d ago</span><div class="sd-md"><p><span class="sd-code-inline">CHK-RL-03: fail …/screenshot-lockout.png Timer stays at 15:00 after reload.</span></p>${tag('Read as QC receipt', 'ok', 'shieldok')}</div></div></div></div>
     ${w ? `<div class="sd-composer"><textarea class="sd-textarea" placeholder="Write a comment…" aria-label="Comment"></textarea><div class="sd-row-end">${btn('Comment', { kind: 'primary' })}</div></div>` : ''}</div>`}
   </div></div>
   <div class="sd-drawer-foot">${btn('Add to chat', { icon: 'chat' })}${o.saveBar ? '' : ''}<span class="sd-toolbar-gap"></span>${w ? btn('Close issue', { icon: 'okc' }) : '<span class="sd-hint">Read-only</span>'}</div></aside>`;
}
const issueSplit = (d, o = {}) => issuesPage({ body: `<div class="sd-list">${issueGroups(ISSUES, { cur: o.cur || 12 })}</div>`, detail: d, write: o.write });
SCREENS.push({
  id: 'issue-drawer', group: 'work', title: 'Issue drawer', icon: 'issues', refs: ['BR-N09', 'BR-W06', 'AC-W05', 'AC-W02'],
  intro: 'Shipped drawer plus one new section: Insight. It answers "is this issue proven?" without leaving Work, and it is the join between the two features (BR-N09).',
  states: [
    { k: 'default', label: 'Default', notes: ['Split mode: list stays visible on the left, drawer pins on the right. Esc closes. Expand goes full page.', 'New <b>Insight section</b>: proof bar, the worst 3 checks, link to the topic. Sits above activity because it is the answer to "can I trust this?".', 'A QC comment that parses as a receipt gets a small "Read as QC receipt" tag, so QC sees their line was understood (BR-Q03).', 'Description and comments are Markdown, rendered with the shipped Markdown component.'], html: () => issueSplit(issueDrawer(ISSUES[0])) },
    { k: 'no-insight', label: 'No insight', notes: ['When no topic lists this issue in refs, say so and offer the one action. Do not hide the section: absence of proof is information.'], html: () => issueSplit(issueDrawer(ISSUES[4]), { cur: 9 }) },
    { k: 'loading', label: 'Loading', html: () => issueSplit(issueDrawer(ISSUES[0], { loading: true })), notes: ['Header (key, actions) renders from the list row immediately; only the body skeletons.'] },
    { k: 'conflict', label: 'Conflict', notes: ['Ctrl+S after someone else edited: nothing is written (BR-W06, AC-W05). Banner says who and offers <b>Load latest</b>. Your unsaved text stays in the box until you choose.'],
      html: () => issueSplit(issueDrawer(ISSUES[0], { banner: `<div class="sd-inset">${banner('warn', 'warn', '<b>@tuan changed this ticket</b> 2 minutes ago. Your changes were not saved.', btn('Load latest', { icon: 'retry' }) + btn('Keep editing'))}</div>` })) },
    { k: 'readonly', label: 'Read-only', notes: ['No label +, no edit pencil, no composer, no Close issue. "Add to chat" stays: it is not a write.'], html: () => issueSplit(issueDrawer(ISSUES[0], { write: false }), { write: false }) },
    { k: 'narrow', label: 'Full page', fixed: true, notes: ['Below 760px the drawer takes the whole screen (shipped behaviour). Header keeps close and copy; footer sticks.'], html: () => app({ nav: 'v1', main: `<div class="sd-work" data-detail="full"><div class="sd-pane"></div>${issueDrawer(ISSUES[0])}</div>` }) },
  ],
});

/* ── MR drawer ───────────────────────────────────────────────────────────── */
const mrTabs = (a) => `<div class="sd-dtabs" role="tablist">${[['ov', 'Overview'], ['ch', 'Checks', 'ch'], ['df', 'Changes', '5'], ['cm', 'Commits', '4'], ['pl', 'Pipeline']].map(([k, l, c]) => `<button type="button" class="sd-btab" role="tab" aria-current="${k === a}">${l}${c ? `<span class="sd-count">${c === 'ch' ? TOPICS.EX.checks.filter((x) => !x.retired).length : c}</span>` : ''}</button>`).join('')}</div>`;
function mergeBox(o = {}) {
  const dis = o.disabled;
  return `<div class="sd-card" style="margin:16px 0 0;padding:12px 14px"><div class="wf-line">${gl(o.ci || 'success')}<b>${o.msg || 'Pipeline #4826 passed'}</b><span class="sd-id">${o.sha || MR_HEAD}</span></div>
   <div class="wf-line" style="margin-top:6px">${o.mergeable === false ? gl('failed') : gl('success')}<span>${o.mm || 'Ready to merge, no conflicts'}</span></div>
   ${o.stale ? `<div class="wf-line" style="margin-top:6px">${gl('running')}<span><b>${o.stale}</b> ${o.stale === 1 ? 'check was' : 'checks were'} verified before the latest commit. <a href="#">Review</a></span></div>` : ''}
   <div class="sd-row-end" style="justify-content:flex-start">${o.write === false ? '<span class="sd-hint">Read-only: merging is off for this host.</span>' : `<button type="button" class="sd-btn sd-btn-merge" ${dis ? 'disabled' : ''}>${ico('merge')}Merge…</button>${dis ? `<span class="sd-hint">${o.why}</span>` : '<span class="sd-hint">Asks again, sends the exact commit. Never sets auto-merge.</span>'}`}</div></div>`;
}
function mrDrawer(m, tab = 'ov', o = {}) {
  let body = '';
  if (tab === 'ov') body = `<h2 class="sd-drawer-title">${esc(m.title)}</h2><div class="sd-drawer-sub"><span class="sd-branch">${m.branch}</span>${ico('right', 'sd-icon-xs')}<span class="sd-branch">main</span><span class="sd-diffstat"><span class="sd-add">${m.diff.split(' ')[0]}</span><span class="sd-del">${m.diff.split(' ')[1]}</span></span></div>
    ${o.banner || ''}${mergeBox(o.merge || { stale: o.stale ?? staleOf(TOPICS[m.topic] || TOPICS.EX), write: o.write })}
    ${insightMini(o.cov && o.cov.topic ? o.cov.topic : TOPICS[m.topic] || TOPICS.EX, m, o.cov || {})}<div class="sd-section"><div class="sd-section-head"><span>Description</span></div><div class="sd-md">${m.topic === 'RL' ? '<p>Locks an account for 15 minutes after 5 failed logins in 10 minutes. Closes <a href="#">demo#12</a>.</p><pre class="sd-md-code"><code>Covers: CHK-RL-01..06</code></pre>' : '<p>Adds a CSV export for the monthly report. Closes <a href="#">demo#18</a>.</p><pre class="sd-md-code"><code>Covers: CHK-EX-01..06</code></pre>'}</div></div>`;
  else if (tab === 'ch') body = `${banner('info', 'info', `Checks of topic <b>EX</b> compared with this MR's head <span class="sd-id">${MR_HEAD}</span>. Same data as Insight, Review lens.`, `<a class="sd-linkbtn" href="#">Open topic</a>`)}<div style="height:12px"></div>${checkTable(TOPICS.EX.checks.filter((c) => !c.retired), { mode: 'stack', head: MR_HEAD })}
    <div class="sd-row-end" style="justify-content:flex-start">${btn('Add checks to chat', { icon: 'chat' })}${btn('Copy as Markdown', { icon: 'copy' })}</div>`;
  else if (tab === 'df') body = `<div class="sd-udiff"><div class="sd-udiff-head"><span>src/export/csv.ts</span><span class="sd-add">+88</span><span class="sd-del">−6</span>${diffCov('src/export/csv.ts')}</div>${[['', '12', '12', 'export function toCsv(rows: Row[]): string {'], ['d', '14', '', '  return rows.map(join).join("\\n");'], ['a', '', '14', '  const body = rows.map(escapeRow).join("\\r\\n");'], ['a', '', '15', '  return BOM + body;'], ['', '15', '16', '}']].map(([k, a, b, t]) => `<div class="sd-dl ${k}"><i>${a}</i><i>${b}</i><span>${esc(t)}</span></div>`).join('')}</div>
    <div class="sd-udiff"><div class="sd-udiff-head"><span>src/report/monthly.ts</span><span class="sd-add">+12</span><span class="sd-del">−0</span>${diffCov('src/report/monthly.ts')}</div></div>`;
  else if (tab === 'pl') body = pipeBody();
  else body = `<div class="sd-commits">${['c41e7aa  fix(export): escape quotes', 'd09f3b2  test: totals row', '3f2a9c1  feat(export): BOM', '9b8c7d6  feat(export): button'].map((c) => `<li>${ico('commit', 'sd-icon-xs')}<span class="sd-commit-title">${c.slice(9)}</span><span class="sd-id">${c.slice(0, 7)}</span></li>`).join('')}</div>`;
  return `<aside class="sd-drawer" role="dialog" aria-label="${esc(m.key)}"><div class="sd-drawer-head"><span class="sd-key">${esc(m.key)}</span>${ibtn('copy', 'Copy link')}${ibtn('max', 'Expand')}${ibtn('ext', 'Open in GitLab')}${ibtn('x', 'Close')}</div>${mrTabs(tab)}<div class="sd-drawer-body"><div class="sd-drawer-inner">${body}</div></div><div class="sd-drawer-foot">${btn('Add to chat', { icon: 'chat' })}<span class="sd-toolbar-gap"></span>${o.write === false ? '' : btn('Approve', { icon: 'check' })}</div></aside>`;
}
const diffCov = (path) => { const by = coverageOf(TOPICS.EX, [{ path }]).rows[0].by; return by.length ? tag(by.length + (by.length === 1 ? ' check covers this' : ' checks cover this'), 'ok', 'shieldok') : tag('no check covers this', 'bad', 'warn'); };
/* "N changed files have no check covering them" (spec 04 §3.2). One line in the Insight block; click opens the list in place. */
const covChk = (c) => `<a class="sd-chk-link sd-chk-st" href="#">${cs(overall(c))}${esc(c.id)}</a>`;
const covRow = (r, withChecks) => `<li><span class="sd-file-path" title="${esc(r.path)}">${esc(r.path)}</span><span class="sd-diffstat"><span class="sd-add">+${r.add}</span><span class="sd-del">−${r.del}</span></span>${withChecks ? `<span class="sd-cov-by">${r.by.map(covChk).join('')}</span>` : ''}</li>`;
function covLine(t, m, o = {}) {
  const files = MR_FILES[m.key] || [];
  if (o.loading) return `<div class="sd-cov" aria-busy="true" aria-label="Checking which changed files are covered"><span class="sd-skeleton" style="width:14px;height:14px;flex:none"></span><span class="sd-skeleton" style="width:58%;height:11px"></span></div>`;
  if (o.error) return `<div class="sd-cov is-static" role="alert">${ico('warn')}<span class="sd-cov-text"><b>Could not read the changed files</b><span class="sd-hint">GitLab did not return this merge request's diff.</span></span><button type="button" class="sd-btn">${ico('retry')}Retry</button></div>`;
  const cv = coverageOf(t, files);
  if (cv.kind === 'unknown') return `<div class="sd-cov is-static">${ico('help')}<span class="sd-cov-text"><b>Not known which changed files are covered</b><span class="sd-hint">No check in ${t.id} says what it covers. A check names its files in <span class="sd-code-inline">covers</span>.</span></span></div>`;
  const all = cv.kind === 'all', n = all ? files.length : cv.gaps.length;
  const label = all ? (n === 1 ? 'The changed file has a check covering it' : `All ${n} changed files have a check covering them`) : `${n} changed ${n === 1 ? 'file has' : 'files have'} no check covering ${n === 1 ? 'it' : 'them'}`;
  const open = !!o.open;
  return `<div class="sd-cov ${all ? 'is-ok' : 'is-gap'}"><button type="button" class="sd-cov-btn" aria-expanded="${open}">${all ? cs('ok') : `<span class="sd-cs cs-blk" role="img" aria-label="Gap">${ico('warn')}</span>`}<span class="sd-cov-text"><b>${label}</b></span>${ico('right', 'sd-icon-xs sd-cov-chev')}</button>
   <div class="sd-cov-list" ${open ? '' : 'hidden'}><ul>${(all ? cv.rows : cv.gaps).map((r) => covRow(r, all)).join('')}</ul>${all ? '' : `<div class="sd-cov-foot"><span class="sd-hint">${cv.rows.length - n} of ${cv.rows.length} changed files are covered by a check.</span>${btn('Ask the agent to add checks', { icon: 'chat' })}</div>`}</div></div>`;
}
function insightMini(t, m, o = {}) {
  const c = countsOf(t);
  return `<div class="sd-section"><div class="sd-section-head"><span>Insight · ${t.id}</span><a class="sd-linkbtn" href="#">Checks tab</a></div><div class="sd-card sd-card-flush" style="margin:0"><div style="padding:12px 14px 0">${prog(c)}<div style="height:8px"></div>${legend(c)}</div>${covLine(t, m, o)}</div></div>`;
}
const mrSplit = (d, o = {}) => mrPage(`<div class="sd-list">${MRS.filter((m) => m.state === 'open').map((m) => mrRow(m, { cur: m.key === 'demo!41' })).join('')}</div>`, { detail: d, write: o.write, overlay: o.overlay });
SCREENS.push({
  id: 'mr-drawer', group: 'work', title: 'MR drawer', icon: 'mr', refs: ['BR-W05', 'AC-W04', 'BR-N08', 'BR-N11'],
  intro: 'Where review happens. New: a Checks tab that is the Insight Review lens, and a stale line in the merge box. Merge rules are unchanged: only when GitLab says mergeable, always confirm, always send the sha, never auto-merge (BR-W05).',
  states: [
    { k: 'overview', label: 'Overview', notes: ['Merge box answers three questions in order: pipeline, conflicts, proof. A stale-check line sits before the button, so the reviewer sees "3 checks older than this commit" at the moment of merging.', 'Merge button text ends with "…" because it always asks. Helper text says what will be sent.', 'The proof section reuses the topic bar from the issue drawer.', 'Changed in this round: the Insight block ends with one coverage line. Collapsed it is a single row, so the drawer does not grow (spec 04 §3.2).'], isChanged: true, html: () => mrSplit(mrDrawer(MRS[0], 'ov')) },
    { k: 'cov-open', label: 'Coverage: list open', isNew: true, refs: ['04 §3.2'], notes: ['Click opens the list right here. No page change, no new drawer. The chevron turns and the row keeps its place.', 'The list holds only the files with no covering check, with path and +/−, so a reviewer sees what the diff touches without proof.', 'The action inserts a request into the host composer. It does not send and it does not start an agent (BR-X04, D9).', 'Amber with a warning shape, not red: a gap is something to look at, not an error.'], html: () => mrSplit(mrDrawer(MRS[0], 'ov', { cov: { open: true } })) },
    { k: 'cov-all', label: 'Coverage: all covered', isNew: true, refs: ['04 §3.2'], notes: ['Quiet on purpose: one line with the confirmed glyph, no banner, no count of zero. Clicking still lists each file with the checks that cover it.', 'Shown on demo!37 (topic RL). Every one of its 9 files falls inside a <code>covers</code> glob of a live check.'], html: () => mrSplit(mrDrawer(MRS[1], 'ov', { merge: { ci: 'success', msg: 'Pipeline #4831 passed', sha: '3f2a9c1', stale: staleOf(TOPICS.RL) }, cov: { open: false } })) },
    { k: 'cov-unknown', label: 'Coverage: unknown', isNew: true, refs: ['04 §3.2', '04 §2'], notes: ['No check of the topic declares <code>covers</code>. A missing or empty <code>covers</code> means "not known", not "covers everything", so the number is <b>never shown as 0</b>.', 'Neutral help icon and a dashed word, the same "unknown" look as in the check drawer. No amber: nothing is wrong, the data is missing.', 'The hint names the field to fill, so the agent or the author knows the next step.'], html: () => mrSplit(mrDrawer(MRS[0], 'ov', { cov: { topic: withoutCovers(TOPICS.EX) } })) },
    { k: 'cov-loading', label: 'Coverage: loading', isNew: true, refs: ['04 §3.2'], notes: ['The line reserves its height and shows a skeleton while the diff is read, so nothing below it jumps.'], html: () => mrSplit(mrDrawer(MRS[0], 'ov', { cov: { loading: true } })) },
    { k: 'cov-error', label: 'Coverage: error', isNew: true, refs: ['04 §3.2'], notes: ['If GitLab does not return the diff, the line says so and offers Retry. It never falls back to "0 files" or to "all covered".'], html: () => mrSplit(mrDrawer(MRS[0], 'ov', { cov: { error: true } })) },
    { k: 'checks', label: 'Checks tab', notes: ['The Review lens in a drawer: compact columns (state, ID, check, dev verdict). Each stale check says Recheck.', 'Add table to chat and Copy as Markdown give the Before | After table that goes into the MR description (BR-N11).'], html: () => mrSplit(mrDrawer(MRS[0], 'ch')) },
    { k: 'changes', label: 'Changes', notes: ['Diff headers carry how many checks cover the file (<code>covers</code> ∩ diff), from the same join as the Insight line. A file with no covering check is flagged.'], html: () => mrSplit(mrDrawer(MRS[0], 'df')) },
    { k: 'confirm', label: 'Merge confirm', notes: ['Dialog repeats what will happen and the exact commit. It also repeats the stale count so it is never merged blind. Primary is "Merge", default focus is Cancel.', 'No "merge when pipeline succeeds" option exists, by design (BR-W05).'],
      html: () => mrSplit(mrDrawer(MRS[0], 'ov'), { overlay: `<div class="wf-scrim"></div><div class="wf-modal"><div class="sd-dialog" role="alertdialog" aria-label="Merge"><div class="sd-dialog-body"><h2>Merge demo!41?</h2><p>Merge <span class="sd-branch">feat/csv-export</span> into <span class="sd-branch">main</span> at commit <span class="sd-id">${MR_HEAD}</span>.</p>${banner('warn', 'warn', '<b>${STALE_EX()} checks</b> were verified before this commit.')}</div><div class="sd-row-end">${btn('Cancel')}${'<button type="button" class="sd-btn sd-btn-merge">Merge</button>'}</div></div></div>` }) },
    { k: 'sha-moved', label: 'New commit', notes: ['A push landed while the dialog was open. GitLab refuses the sha, nothing is merged (AC-W04). The banner names both commits and the next step is Review, not retry-blindly.'],
      html: () => mrSplit(mrDrawer(MRS[0], 'ov', { banner: `<div style="margin-top:12px">${banner('bad', 'warn', '<b>Not merged: a new commit arrived</b> (<span class="sd-id">c41e7aa</span> → <span class="sd-id">d09f3b2</span>). Review the change, then merge again.', btn('Load latest', { icon: 'retry' }))}</div>` })) },
    { k: 'blocked', label: 'Merge blocked', notes: ['Disabled button keeps its place and says why in words. Not hidden: people need to learn what unblocks it.'], html: () => mrSplit(mrDrawer(MRS[1], 'ov', { merge: { ci: 'failed', msg: 'Pipeline #4822 failed', sha: '3f2a9c1', mergeable: false, mm: 'Needs a rebase on main', disabled: true, why: 'Pipeline must pass and branch must be rebased.' } })) },
    { k: 'readonly', label: 'Read-only', notes: ['No Merge, no Approve. The merge box still shows facts, so a read-only host remains useful for review.'], html: () => mrSplit(mrDrawer(MRS[0], 'ov', { write: false }), { write: false }) },
  ],
});

/* ── pipeline drawer ─────────────────────────────────────────────────────── */
function pipeBody(o = {}) {
  const stages = [['Build', [['compile', 'success'], ['lint', 'success']]], ['Test', [['unit', 'success'], ['api', o.failed ? 'failed' : 'success'], ['e2e', o.failed ? 'skipped' : 'running']]], ['Deploy', [['uat', 'manual']]]];
  return `<div class="sd-stages">${stages.map(([n, jobs]) => `<div class="sd-stage"><div class="sd-stage-name">${n}</div>${jobs.map(([j, s], i) => `<button type="button" class="sd-job" aria-pressed="${o.failed ? j === 'api' : j === 'e2e'}">${gl(s)}<span>${j}</span><span class="sd-muted">${s === 'manual' ? 'play' : '1m 12s'}</span></button>`).join('')}</div>`).join('')}</div>
   <div class="sd-log"><header><span class="sd-mono">${o.failed ? 'api' : 'e2e'}</span><span class="sd-toolbar-gap"></span>${o.failed ? btn('Retry job', { icon: 'retry' }) : ''}${btn('', { icon: 'copy', aria: 'Copy log', kind: 'ghost' })}</header><pre>${o.failed ? '<span class="m">$ pnpm test:api tests/auth</span>\n<span class="o">✓</span> lockout locks on 5th failure\n<span class="o">✓</span> reset after success\n<span class="e">✗ locked account returns 429 with Retry-After</span>\n<span class="e">  expected header "retry-after" to exist</span>\n<span class="m">  at tests/auth/lockout.test.ts:48:11</span>\n\n<span class="e">Tests: 1 failed, 2 passed</span>' : '<span class="m">$ pnpm e2e --project=chromium</span>\nRunning 14 tests using 2 workers\n<span class="o">  ✓</span> export downloads csv (2.1s)\n<span class="o">  ✓</span> totals row matches (1.4s)\n  … running'}</pre></div>`;
}
function pipeDrawer(p, o = {}) {
  return `<aside class="sd-drawer" role="dialog" aria-label="Pipeline ${p.id}"><div class="sd-drawer-head"><span class="sd-key">${p.id}</span>${ibtn('ext', 'Open in GitLab')}${ibtn('x', 'Close')}</div><div class="sd-drawer-body"><div class="sd-drawer-inner"><div class="wf-line">${gl(p.status)}<h2 class="sd-drawer-title">${p.status === 'failed' ? 'Failed' : 'Running'} on <span class="sd-branch">${p.ref}</span></h2></div><div class="sd-drawer-sub"><span class="sd-id">${p.sha}</span>${p.mr ? `<span class="sd-chk-link">${p.mr}</span>` : ''}<span>${p.dur}</span></div>${o.banner || ''}<div style="height:14px"></div>${pipeBody(o)}</div></div><div class="sd-drawer-foot">${btn('Add log to chat', { icon: 'chat' })}<span class="sd-toolbar-gap"></span>${o.write === false ? '' : btn('Retry pipeline', { icon: 'retry' })}</div></aside>`;
}
SCREENS.push({
  id: 'pipeline-drawer', group: 'work', title: 'Pipeline drawer', icon: 'pipeline', refs: ['BR-W02', 'AC-W02'],
  intro: 'Stages as columns of jobs, one log below. The failing job is pre-selected so the first thing visible is the reason.',
  states: [
    { k: 'failed', label: 'Failed', notes: ['Failing job opens by itself with the log scrolled to the first error. "Add log to chat" sends the tail, not the whole log.', 'Retry pipeline is write-only. Cancelling is never done here: it opens GitLab (spec 4.6).'], html: () => pipePage(`<div class="sd-list">${PIPES.map(pipeRow).join('')}</div>`, { detail: pipeDrawer(PIPES[0], { failed: true }) }) },
    { k: 'running', label: 'Running', notes: ['Spinner glyph, live log tail. Refresh every 4s only while the drawer is open.'], html: () => pipePage(`<div class="sd-list">${PIPES.map(pipeRow).join('')}</div>`, { detail: pipeDrawer(PIPES[2]) }) },
    { k: 'readonly', label: 'Read-only', notes: ['No retry buttons. Logs and chat actions remain.'], html: () => pipePage(`<div class="sd-list">${PIPES.map(pipeRow).join('')}</div>`, { detail: pipeDrawer(PIPES[0], { failed: true, write: false }), write: false }) },
  ],
});
