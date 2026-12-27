/* shell.js: app shell + shared Insight components. */
const BRAND = `<div class="sd-brand"><span class="sd-brand-mark">${ico('layers')}</span><span class="sd-nav-text">seamdeck</span><button type="button" class="sd-btn sd-btn-ghost sd-btn-icon" aria-label="New view" title="New view">${ico('plus')}</button></div>`;

const nav = (id, active, icon, text, right = '', href = '#') => `<a class="sd-nav" href="${href}" data-id="${id}" ${active === id ? 'aria-current="page"' : ''}>${ico(icon)}<span class="sd-nav-text">${esc(text)}</span>${right}</a>`;
const cnt = (n) => `<span class="sd-nav-count">${n}</span>`;
const phase = (p) => `<span class="sd-tag sd-tag-dash" title="Appears when the host reports this module">${p}</span>`;

function side(active, o = {}) {
  const write = o.write !== false;
  const host = o.host || 'omp';
  const attn = o.attn ?? 4;
  return `<nav class="sd-side" aria-label="Views">${BRAND}<div class="sd-side-scroll">
    <div class="sd-side-group"><div class="sd-side-label">Issues</div>
      ${nav('v1', active, 'issues', 'Team backlog', cnt(6))}${nav('v2', active, 'issues', 'My issues', cnt(3))}</div>
    <div class="sd-side-group"><div class="sd-side-label">Merge requests</div>
      ${nav('v3', active, 'mr', 'Review queue', cnt(3))}</div>
    <div class="sd-side-group"><div class="sd-side-label">Pipelines</div>
      ${nav('v4', active, 'pipeline', 'demo CI', gl('failed'))}</div>
    <div class="sd-side-group"><div class="sd-side-label">Insight</div>
      ${nav('topics', active, 'shield', 'Topics', cnt(6))}${nav('attn', active, 'warn', 'Needs attention', `<span class="sd-badge sd-bad">${attn}</span>`)}</div>
    <div class="sd-side-group"><div class="sd-side-label">Connections</div>
      <button type="button" class="sd-nav sd-conn"><span class="sd-dot sd-dot-ok"></span><span class="sd-nav-text">GitLab</span><span class="sd-nav-count sd-ellipsis">@sam</span></button>
      <button type="button" class="sd-nav sd-conn"><span class="sd-dot ${o.connBad ? 'sd-dot-bad' : 'sd-dot-ok'}"></span><span class="sd-nav-text">Linear</span><span class="sd-nav-count sd-ellipsis">${o.connBad ? 'sign-in failed' : 'sam@acme'}</span></button>
      <button type="button" class="sd-nav">${ico('plus')}<span class="sd-nav-text">Add connection</span></button></div>
  </div><div class="sd-side-foot">${nav('settings', active, 'sliders', 'Settings')}<div class="sd-mode"><span class="sd-dot ${write ? 'sd-dot-ok' : ''}"></span>${write ? 'Can write' : 'Read-only'} · ${esc(host)}</div></div></nav>`;
}

/* shell: topbar is optional (Work views carry their own toolbar) */
function app(o) {
  const crumbs = o.crumbs ? `<header class="sd-topbar"><button type="button" class="sd-btn sd-btn-ghost sd-btn-icon sd-menu-btn" aria-label="Menu">${ico('menu')}</button><div class="sd-crumbs">${o.crumbs}</div><span class="sd-toolbar-gap"></span>${o.topRight || ''}</header>` : '';
  return `<div class="sd-app" data-nav="${o.navOpen ? 'open' : 'closed'}">${side(o.nav, o)}<div class="sd-scrim"></div><main class="sd-main">${crumbs}${o.banner || ''}<div class="sd-content ${o.pad ? 'sd-pad-top' : ''}">${o.main}</div></main></div>${o.overlay || ''}`;
}
const crumb = (...p) => p.map((x, i) => (i < p.length - 1 ? `<span class="sd-muted">${x}</span>${ico('right', 'sd-icon-xs')}` : `<h1>${x}</h1>`)).join('');

/* Work toolbar: view name, layout switch, search, filters */
function workHead({ icon = 'issues', name, sub, layouts, active, filters = '', write = true, extra = '' }) {
  return `<div class="sd-toolbar sd-viewhead"><button type="button" class="sd-btn sd-btn-ghost sd-btn-icon sd-menu-btn" aria-label="Menu">${ico('menu')}</button>
    <div class="sd-viewpick"><button type="button" class="sd-viewname">${ico(icon, 'sd-muted')}<h1>${esc(name)}</h1>${ico('down', 'sd-icon-xs sd-muted')}</button></div>
    <span class="sd-viewsub sd-muted sd-hide-narrow">${sub}</span><span class="sd-toolbar-gap"></span>
    ${layouts ? seg(layouts, active, 'Layout') : ''}
    ${searchBox('Search', '')}${ibtn('refresh', 'Refresh')}${ibtn('sliders', 'Edit view')}${extra}</div>
    ${filters ? `<div class="sd-toolbar">${filters}</div>` : ''}`;
}

/* ── Insight: components ────────────────────────────────────────────────── */
const LAYER = { be: 'be', fe: 'fe', qc: 'qc', data: 'data', any: 'any' };
const by = (c) => (c.by ? `<span class="wf-by">${ico(c.by[0] === 'agent' ? 'bot' : 'user', 'sd-icon-xs')}${esc(c.by[1])}</span>` : '');

function devCell(c, head = HEAD) {
  if (c.self === 'nv') return `<div class="sd-vd sd-c-dev"><span class="sd-vd-top sd-vd-none">Not verified</span>${c.blockedBy ? `<span class="sd-vd-sub">Blocked by ${esc(c.blockedBy)}</span>` : ''}</div>`;
  const isOld = c.commit !== head;
  const agent = c.by && c.by[0] === 'agent';
  /* who said it is in the words and the icon, not a colour: "Agent passed" (bot) is not "QC confirmed" (shield) */
  const word = (agent ? 'Agent ' : 'Dev ') + (c.self === 'pass' ? 'passed' : 'failed');
  return `<div class="sd-vd sd-c-dev"><span class="sd-vd-top" title="${esc(c.by ? c.by[1] : '')}${c.by && c.by[2] ? ' · session ' + esc(c.by[2]) : ''}">${ico(agent ? 'bot' : 'user', 'sd-icon-xs sd-who')}${word}</span><span class="sd-vd-sub">${esc(c.commit)} · ${esc(c.when)}</span>${isOld ? stale_() : ''}</div>`;
}
const stale_ = () => stale('Recheck');
function qcCell(c) {
  const q = c.qc;
  if (!q) return `<div class="sd-vd sd-c-qc"><span class="sd-vd-top sd-vd-none">${c.self === 'pass' ? `${ico('shield', 'sd-icon-xs')}Awaiting QC` : '—'}</span></div>`;
  const w = { pass: 'QC confirmed', fail: 'QC rejected', blocked: "QC can't verify" }[q.v];
  const sub = q.note ? esc(q.note) : esc(q.src);
  return `<div class="sd-vd sd-c-qc"><span class="sd-vd-top ${q.v === 'fail' ? 'sd-tone-bad' : ''}">${ico('shieldok', 'sd-icon-xs sd-who')}${w}<span class="sd-muted" style="font-weight:400">@${esc(q.by)}</span></span><span class="sd-vd-sub" title="${sub}">${sub}</span></div>`;
}
function checkRow(c, { cur, noCovers, head = HEAD } = {}) {
  const st = overall(c);
  const ev = (c.ev || 0) + (c.qc && c.qc.url ? 1 : 0);
  const subs = [];
  subs.push(`<span class="sd-id sd-only-narrow">${esc(c.id)}</span>`);
  if (c.blockedBy) subs.push(`<span class="sd-tag sd-tag-warn">${ico('lock')}${esc(c.blockedBy)}</span>`);
  if (c.auto) subs.push(`<span class="sd-tag">${ico('play')}${esc(c.auto)}</span>`);
  if (c.covers && c.covers.length && !noCovers) subs.push(`<span class="sd-tag sd-tag-dash" title="${esc(c.covers.join(', '))}">${ico('files')}covers ${esc(c.covers[0])}${c.covers.length > 1 ? ' +' + (c.covers.length - 1) : ''}</span>`);
  if (c.retired) subs.push(`<span class="sd-tag">Retired · ID reserved</span>`);
  const g = st === 'ret' ? `<span class="sd-cs cs-nv" role="img" aria-label="Retired">${ico('slash')}</span>` : cs(st);
  const old = !c.retired && c.commit && c.commit !== head;
  const g2 = old ? `<span class="wf-stalebadge">${g}</span>` : g;
  if (c.fresh) subs.push(`<span class="sd-tag sd-fresh-tag">${ico('refresh')}Updated by ${esc(c.by[1])} · ${esc(c.when)}</span>`);
  return `<div class="sd-cr ${c.retired ? 'is-retired' : ''} ${c.fresh ? 'is-fresh' : ''}" role="row" ${cur ? 'aria-current="true"' : ''}>
    <span class="sd-c-glyph">${g2}</span><span class="sd-c-id sd-id ${c.retired ? 'sd-id-retired' : ''}">${esc(c.id)}</span>
    <div class="sd-cr-text"><span>${esc(c.text)}</span><span class="sd-cr-sub">${subs.join('')}</span></div>
    <span class="sd-c-layer"><span class="sd-tag">${esc(c.layer)}</span></span><span class="sd-c-how sd-muted">${esc(c.how)}</span>
    ${devCell(c, head)}${qcCell(c)}
    <span class="sd-c-ev">${ev ? `<a class="sd-ev" href="#">${ico('link')}${ev}</a>` : `<span class="sd-vd-none">${c.self === 'nv' ? '' : tag('none', 'warn')}</span>`}</span></div>`;
}
const checkHead = () => `<div class="sd-cr sd-ch" role="row"><span class="sd-c-glyph" aria-label="State"></span><span class="sd-c-id">ID</span><span>Check</span><span class="sd-c-layer">Layer</span><span class="sd-c-how">How</span><span class="sd-c-dev">Dev</span><span class="sd-c-qc">QC</span><span class="sd-c-ev">Proof</span></div>`;
/* mode: '', 'ver' (hide layer), 'rev' (hide layer + how), 'compact' */
function checkTable(checks, { mode = '', cur = '', group = '', noCovers, head = HEAD } = {}) {
  const cls = { '': '', ver: 'sd-ct-ver', rev: 'sd-ct-rev', compact: 'sd-ct-compact', stack: 'sd-ct-stack' }[mode];
  let rows = '';
  if (group) {
    const by = {};
    checks.forEach((c) => { (by[c[group]] = by[c[group]] || []).push(c); });
    Object.entries(by).forEach(([k, v]) => { rows += `<div class="sd-group-row">${ico('down', 'sd-icon-xs')}${esc(k)}<span class="sd-count">${v.length}</span></div>` + v.map((c) => checkRow(c, { cur: c.id === cur, noCovers, head })).join(''); });
  } else rows = checks.map((c) => checkRow(c, { cur: c.id === cur, noCovers, head })).join('');
  return `<div class="sd-ct ${cls}" role="table" aria-label="Checks">${checkHead()}${rows}</div>`;
}

const LEG = [['ok', 'Confirmed'], ['wait', 'Waiting for QC'], ['rej', 'QC rejected'], ['blk', "QC can't verify"], ['fail', 'Dev failed'], ['nv', 'Not verified']];
function prog(counts) {
  const live = LEG.filter(([k]) => counts[k] > 0);
  const total = live.reduce((a, [k]) => a + counts[k], 0) || 1;
  return `<div class="sd-prog" role="img" aria-label="${live.map(([k, l]) => counts[k] + ' ' + l).join(', ')}">${live.map(([k]) => `<i class="p-${k}" style="--n:${counts[k]}"></i>`).join('')}</div>`;
}
function legend(counts, on = '') {
  return `<div class="sd-legend">${LEG.filter(([k]) => counts[k] > 0 || on === k).map(([k, l]) => `<button type="button" class="sd-lg ${on === k ? 'is-on' : ''}" aria-pressed="${on === k}">${cs(k)}<span>${l}</span><b>${counts[k]}</b></button>`).join('')}${counts.retired ? `<span class="sd-count">+${counts.retired} retired</span>` : ''}</div>`;
}

function topicHead(t, o = {}) {
  const refs = t.refs.map((r) => `<a class="sd-chk-link" href="#">${esc(r)}</a>`).join('') || `<span class="sd-faint">no refs</span>`;
  return `<div class="sd-thead"><div class="sd-thead-main"><div class="sd-thead-meta" style="margin:0 0 6px"><span class="sd-tag">${esc(t.id)}</span>${refs}</div>
    <h2>${esc(t.title)}</h2>
    <div class="sd-thead-meta"><span>${ico('bot', 'sd-icon-xs')} Last written by ${esc(t.harness)} ${esc(t.updated)}</span><span class="sd-sep">·</span><span>HEAD <span class="sd-id">${t.head || HEAD}</span></span><span class="sd-sep">·</span><span id="sync">${ico('refresh', 'sd-icon-xs')} QC receipts read 2 min ago</span></div></div>
    <div class="sd-thead-actions">${btn('Add to chat', { icon: 'chat' })}${btn('Export', { icon: 'download' })}${ibtn('ext', 'Open insight.json')}${ibtn('more', 'More')}</div></div>`;
}
const LENSES = [['build', 'Build', 'edit', 'Your layer and what blocks you'], ['review', 'Review', 'eye', 'Checks against this MR head'], ['verify', 'Verify', 'shieldok', 'Unproven checks and environments'], ['decide', 'Decide', 'users', 'Open items owned by you']];
function lensBar(active, extra = '', p = '') {
  const cur = LENSES.find((l) => l[0] === active);
  return `<div class="sd-lensbar"><div class="sd-lens" role="tablist" aria-label="Lens">${LENSES.map(([k, l, i]) => `<button type="button" role="tab" data-lens="${k}" aria-pressed="${k === active}">${ico(i)}${l}</button>`).join('')}</div><span class="sd-hint">${cur[3]}</span>${extra}${p}</div>`;
}

const kindIcon = { question: 'help', assumption: 'info', blocker: 'lock', risk: 'warn' };
const owner = (o) => `<span class="sd-owner ${o === 'BE' && false ? 'sd-owner-me' : ''}">${esc(o)}</span>`;
function oiRow(o, { me } = {}) {
  const res = o.status === 'resolved';
  return `<div class="sd-oi ${res ? 'is-resolved' : ''}"><span class="sd-cs ${res ? 'cs-ok' : o.kind === 'blocker' ? 'cs-blk' : 'cs-nv'}">${ico(res ? 'okc' : kindIcon[o.kind])}</span>
    <div class="sd-oi-text"><span>${esc(o.text)}</span><div class="sd-oi-meta"><span class="sd-id">${esc(o.id)}</span><span class="sd-tag">${esc(o.kind)}</span>${res ? '' : o.blocks ? `blocks ${o.blocks.map((b) => chk(b)).join(' ')}` : ''}</div>${res ? `<span class="sd-oi-res">${ico('right', 'sd-icon-xs')} ${esc(o.resolution)}</span>` : ''}</div>
    <span class="sd-owner ${me ? 'sd-owner-me' : ''}">${esc(o.owner)}${me ? ' · you' : ''}</span></div>`;
}
function decRow(d) {
  const agent = Array.isArray(d.by);
  const who = agent
    ? `<span class="wf-by" title="Written with seamdeck.${esc(d.tool || 'record_decision')}">${ico('bot', 'sd-icon-xs')}agent · ${esc(d.by[1])}</span>${d.by[2] ? `<span class="sd-id">session ${esc(d.by[2])}</span>` : ''}`
    : `<span class="wf-by">${ico('user', 'sd-icon-xs')}${esc(d.by)}</span>`;
  const src = d.src ? d.src.map((x) => `<a class="sd-ev" href="#">${ico('link')}${esc(x.label)}</a>`).join('') : '<a class="sd-chk-link" href="#">source</a>';
  return `<div class="sd-dec ${d.supBy ? 'is-superseded' : ''} ${d.fresh ? 'is-fresh' : ''}"><span class="sd-dec-id">${esc(d.id)}</span><div class="sd-dec-main"><span>${esc(d.decision)}</span><span class="sd-dec-why">${esc(d.why)}</span><div class="sd-dec-meta">${who}<span>${esc(d.at)}${d.ago ? ' · ' + esc(d.ago) : ''}</span>${d.sup ? tag('replaces ' + d.sup, '', 'retry') : ''}${d.supBy ? tag('Superseded by ' + d.supBy, '', 'right') : ''}${d.fresh ? `<span class="sd-tag sd-fresh-tag">${ico('refresh')}New</span>` : ''}</div><div class="sd-dec-meta">${src}</div></div></div>`;
}
function briefCard(b, { open = true } = {}) {
  return `<section class="sd-card"><div class="sd-card-head"><span>Brief</span><span class="sd-hint">What the agent understood · under 400 words</span>${ibtn(open ? 'up' : 'down', open ? 'Collapse' : 'Expand')}</div>
   <p style="margin:0 0 12px;font-size:13.5px;color:var(--sd-fg)">${esc(b.goal)}</p>${open ? `<div class="wf-two" style="gap:16px">
    <dl class="sd-kvs" style="grid-template-columns:76px 1fr"><dt>Actors</dt><dd>${(b.actors || []).map((a) => tag(a)).join(' ')}</dd><dt>Sources</dt><dd>${(b.sources || []).map((s) => `<a href="#" class="sd-ev">${ico('ext')}${esc(s)}</a>`).join('<br>')}</dd></dl>
    <div class="wf-two" style="gap:12px"><div><div class="sd-hint">In scope</div><ul class="sd-bullets">${(b.in_scope || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><div><div class="sd-hint">Out of scope</div><ul class="sd-bullets">${(b.out_of_scope || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div></div></div>` : ''}</section>`;
}
const sectionH = (title, count, right = '') => `<h3 class="sd-h">${title}${count != null ? `<span class="sd-count">${count}</span>` : ''}<span class="sd-spacer"></span>${right}</h3>`;
const mapThumb = (title, kind = 'flow') => `<a class="wf-thumb" href="#"><svg viewBox="0 0 240 96" aria-hidden="true"><rect x="8" y="34" width="52" height="26" rx="6"/><rect x="94" y="8" width="56" height="26" rx="6"/><rect x="94" y="60" width="56" height="26" rx="6"/><rect x="180" y="34" width="52" height="26" rx="6"/><path d="M60 47h14l20-26M60 47h14l20 26M150 21l16 26h14M150 73l16-26"/></svg><span>${ico('map')}${esc(title)}<span class="sd-muted">.mmd</span></span></a>`;
