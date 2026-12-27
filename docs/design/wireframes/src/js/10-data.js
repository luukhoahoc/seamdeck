/* data.js: fixture-shaped sample data. Topic RL/EX/DG/BD mirror fixtures/insight-demo; the QC receipts
 * and Work items are invented to exercise every state (the fixture has no receipts, they come from GitLab). */
const HEAD = '3f2a9c1';
const MR_HEAD = 'c41e7aa';
const ME = 'sam';

/* qc: {v:'pass'|'fail'|'blocked', by, at, src, url, note, commit} */
const TOPICS = {
  RL: {
    id: 'RL', slug: 'login-rate-limit', title: 'Login rate limit', refs: ['demo#12'], updated: '2d ago', harness: 'claude-code',
    brief: {
      goal: 'Limit failed logins per account to slow credential stuffing.',
      actors: ['end user', 'support agent'],
      in_scope: ['Per-account counter', 'Lockout message', 'Lockout window config'],
      out_of_scope: ['CAPTCHA', 'IP reputation'],
      sources: ['example.com/specs/login-rate-limit'],
    },
    checks: [
      { id: 'CHK-RL-01', text: 'The 5th failed login in 10 minutes locks the account for 15 minutes.', layer: 'be', how: 'API', self: 'pass', by: ['agent', 'claude-code'], commit: '3f2a9c1', when: '3d ago', ev: 1, auto: 'tests/auth/lockout.test.ts', covers: ['src/auth/**', 'tests/auth/**'], qc: { v: 'pass', by: 'mai', at: '1d ago', src: 'gitlab-note', commit: '3f2a9c1' } },
      { id: 'CHK-RL-02', text: 'A successful login resets the failed-attempt counter.', layer: 'be', how: 'unit test', self: 'pass', by: ['agent', 'claude-code'], commit: '3f2a9c1', when: '3d ago', ev: 1, auto: 'tests/auth/counter.test.ts', covers: ['src/auth/counter.ts'] },
      { id: 'CHK-RL-03', text: 'The login form shows the remaining lockout time.', layer: 'fe', how: 'UI', self: 'pass', by: ['human', 'linh'], commit: '9b8c7d6', when: '5d ago', ev: 1, covers: ['src/ui/login/**'], qc: { v: 'fail', by: 'mai', at: '1d ago', src: 'gitlab-note', url: 'screenshot-lockout.png', note: 'Timer stays at 15:00 after reload.', commit: '3f2a9c1' } },
      { id: 'CHK-RL-04', text: 'A locked account gets HTTP 429 with a Retry-After header.', layer: 'be', how: 'API', self: 'fail', by: ['agent', 'claude-code'], commit: '3f2a9c1', when: '3d ago', ev: 1, covers: ['src/auth/**'] },
      { id: 'CHK-RL-05', text: 'Lockout window is read from config, not hard-coded.', layer: 'be', how: 'code review', self: 'nv', covers: ['src/config/**'], blockedBy: 'OI-01' },
      { id: 'CHK-RL-06', text: 'Support can unlock an account from the admin screen.', layer: 'fe', how: 'UI', self: 'nv', blockedBy: 'OI-01', qc: { v: 'blocked', by: 'mai', at: '1d ago', src: 'gitlab-note', note: 'No admin role on UAT.' } },
      { id: 'CHK-RL-07', text: 'Counter is shared across app instances.', layer: 'be', how: 'integration test', self: 'nv', retired: true },
    ],
    open: [
      { id: 'OI-01', kind: 'blocker', owner: 'BE', text: 'Need a shared store (Redis or DB) before the multi-instance check can run.', blocks: ['CHK-RL-05', 'CHK-RL-06'], status: 'open' },
      { id: 'OI-02', kind: 'question', owner: 'PO', text: 'Should a lockout notify the user by email?', status: 'resolved', resolution: 'No email in v1; revisit after pilot.' },
    ],
    decisions: [
      { id: 'D-01', decision: 'Count failures per account, not per IP.', why: 'IP is shared behind office NAT.', by: 'PO', at: 'Dec 5', sup: null, superseded: false },
      { id: 'D-02', decision: 'Lockout is 15 minutes.', why: 'Matches the existing password-reset window.', by: 'PO', at: 'Dec 7', sup: 'D-01', superseded: false },
    ],
    unread: [
      { line: 'CHK-RL-09: pass', where: 'demo#12 · note by @mai', why: 'CHK-RL-09 does not exist in this topic' },
      { line: 'CHK-RL-03: ok https://…/uploads/x.png', where: 'demo#12 · note by @tuan', why: 'Unknown verdict "ok" (use pass, fail, blocked, đạt, lỗi, chặn)' },
    ],
  },
  EX: {
    id: 'EX', head: 'c41e7aa', slug: 'csv-export', title: 'CSV export of monthly report', refs: ['demo#18', 'demo!41'], updated: '5h ago', harness: 'codex',
    brief: { goal: 'Let finance export the monthly report as CSV that opens correctly in a spreadsheet.', actors: ['finance user'], in_scope: ['Download button', 'UTF-8 BOM', 'Totals row'], out_of_scope: ['XLSX', 'Scheduled export'], sources: ['example.com/specs/csv-export'] },
    checks: [
      { id: 'CHK-EX-01', text: 'Export downloads a .csv named report-YYYY-MM.csv.', layer: 'fe', how: 'UI', self: 'pass', by: ['agent', 'codex'], commit: 'c41e7aa', when: '1d ago', ev: 1, covers: ['src/export/ui/**'], qc: { v: 'pass', by: 'mai', at: '4h ago', src: 'gitlab-note', commit: 'c41e7aa' } },
      { id: 'CHK-EX-02', text: 'CSV starts with a UTF-8 BOM.', layer: 'be', how: 'unit test', self: 'pass', by: ['agent', 'codex'], commit: '3f2a9c1', when: '1d ago', ev: 1, auto: 'tests/export/bom.test.ts', covers: ['src/export/csv.ts'] },
      { id: 'CHK-EX-03', text: 'Vietnamese text opens without mojibake in a spreadsheet.', layer: 'qc', how: 'manual', self: 'pass', by: ['human', 'mai'], commit: '9b8c7d6', when: '4d ago', ev: 1, covers: [], qc: { v: 'pass', by: 'mai', at: '4h ago', src: 'sheet', commit: '3f2a9c1' } },
      { id: 'CHK-EX-04', text: 'Totals row equals the sum of the detail rows to the dong.', layer: 'data', how: 'reconcile with ledger export', self: 'pass', by: ['agent', 'codex'], commit: '3f2a9c1', when: '1d ago', ev: 1, covers: ['src/export/**'] },
      { id: 'CHK-EX-05', text: 'Fields containing commas or quotes are escaped.', layer: 'be', how: 'unit test', self: 'nv', covers: ['src/export/csv.ts'] },
      { id: 'CHK-EX-06', text: 'Export of 50,000 rows finishes under 10 seconds.', layer: 'be', how: 'benchmark', self: 'nv', blockedBy: 'OI-02' },
      { id: 'CHK-EX-07', text: 'Export button is hidden for users without finance role.', layer: 'fe', how: 'UI', self: 'nv', retired: true },
    ],
    open: [
      { id: 'OI-01', kind: 'assumption', owner: 'BA', text: 'Finance opens the file in Excel or Google Sheets only.', status: 'open' },
      { id: 'OI-02', kind: 'blocker', owner: 'QC', text: 'No 50,000-row seed data on the test environment.', blocks: ['CHK-EX-06'], status: 'open' },
    ],
    decisions: [{ id: 'D-01', decision: 'CSV only in v1.', why: 'Finance confirmed no XLSX need.', by: 'BA', at: 'Dec 4', sup: null, superseded: false }],
    unread: [],
  },
  DG: { id: 'DG', slug: 'email-digest', title: 'Weekly email digest', refs: ['demo#25'], updated: '9d ago', harness: 'omp', checks: new Array(6).fill(0), open: [{}], decisions: [], unread: [], counts: { ok: 0, wait: 1, rej: 0, blk: 0, fail: 0, nv: 4, retired: 1 }, stale: 0 },
  BD: { id: 'BD', slug: 'broken-draft', title: 'broken-draft', refs: [], updated: '—', harness: '—', broken: true },
};
const EXTRA_TOPICS = [
  { id: 'PV', slug: 'payroll-v2', title: 'Payroll v2 reconciliation', refs: ['shop#210', 'shop!188'], updated: '1d ago', counts: { ok: 9, wait: 3, rej: 1, blk: 1, fail: 0, nv: 6, retired: 2 }, stale: 2, nonCode: true },
  { id: 'EF', slug: 'order-fulfillment', title: 'Order fulfillment', refs: ['shop#164'], updated: '3d ago', counts: { ok: 14, wait: 4, rej: 0, blk: 0, fail: 1, nv: 3, retired: 0 }, stale: 5 },
];
/* counts per topic, derived from checks where present */
function overall(c) {
  if (c.retired) return 'ret';
  if (c.qc && c.qc.v === 'fail') return 'rej';
  if (c.qc && c.qc.v === 'blocked') return 'blk';
  if (c.self === 'fail') return 'fail';
  if (c.self === 'pass' && c.qc && c.qc.v === 'pass') return 'ok';
  if (c.self === 'pass') return 'wait';
  return 'nv';
}
function countsOf(t) {
  if (t.counts) return t.counts;
  const o = { ok: 0, wait: 0, rej: 0, blk: 0, fail: 0, nv: 0, retired: 0 };
  t.checks.forEach((c) => { const k = overall(c); if (k === 'ret') o.retired++; else o[k]++; });
  return o;
}
function staleOf(t) {
  if (t.stale != null) return t.stale;
  return t.checks.filter((c) => !c.retired && c.commit && c.commit !== (t.head || HEAD)).length;
}
const TOPIC_LIST = [TOPICS.RL, TOPICS.EX, EXTRA_TOPICS[0], EXTRA_TOPICS[1], TOPICS.DG, TOPICS.BD];

/* ── Work ─────────────────────────────────────────────────────────────── */
const ISSUES = [
  { key: 'demo#12', n: 12, title: 'Limit failed logins per account', labels: ['auth', 'be'], who: ['linh'], status: 'doing', prio: 'P2', due: 'Dec 14', topic: 'RL', ago: '2d' },
  { key: 'demo#31', n: 31, title: 'Retry-After missing on locked account response', labels: ['bug', 'auth'], who: ['tuan'], status: 'doing', prio: 'P1', due: 'Dec 12', ago: '5h', comments: 4 },
  { key: 'demo#18', n: 18, title: 'Export the monthly report as CSV', labels: ['finance', 'fe'], who: ['mai', 'linh'], status: 'review', prio: 'P2', due: 'Dec 16', topic: 'EX', ago: '5h', comments: 7 },
  { key: 'demo#25', n: 25, title: 'Weekly email digest of unread notifications', labels: ['notifications'], who: [], status: 'backlog', prio: 'P3', topic: 'DG', ago: '9d' },
  { key: 'demo#9', n: 9, title: 'Admin screen: unlock a locked account', labels: ['fe', 'auth'], who: [], status: 'backlog', prio: 'P3', ago: '12d' },
  { key: 'demo#40', n: 40, title: 'Seed 50k-row dataset on the test environment', labels: ['infra'], who: ['sam'], status: 'backlog', prio: 'P2', due: 'Dec 13', ago: '1d' },
  { key: 'demo#6', n: 6, title: 'Move session store to Redis', labels: ['infra', 'be'], who: ['tuan'], status: 'done', prio: 'P2', ago: '3d', closed: true },
];
const STATUS_ORDER = [['doing', 'In progress'], ['review', 'In review'], ['backlog', 'Backlog'], ['done', 'Done']];
const MRS = [
  { key: 'demo!41', title: 'feat(export): CSV export for the monthly report', branch: 'feat/csv-export', who: ['linh'], pipe: 'success', state: 'open', ci: 'success', mergeable: true, ago: '4h', topic: 'EX', diff: '+212 −9', files: 5 },
  { key: 'demo!37', title: 'feat(auth): lock account after 5 failed logins', branch: 'feat/login-lockout', who: ['tuan'], pipe: 'failed', state: 'open', ci: 'failed', mergeable: false, ago: '2d', topic: 'RL', diff: '+388 −41', files: 9 },
  { key: 'demo!44', title: 'chore(deps): bump pino to 10.1', branch: 'chore/pino', who: ['sam'], pipe: 'running', state: 'open', ci: 'running', mergeable: false, ago: '20m', diff: '+4 −4', files: 2, draft: true },
  { key: 'demo!33', title: 'fix(session): rotate id on login', branch: 'fix/session-rotate', who: ['linh'], pipe: 'success', state: 'merged', ago: '6d', diff: '+57 −12', files: 3 },
];
const PIPES = [
  { id: '#4822', ref: 'feat/login-lockout', sha: '3f2a9c1', status: 'failed', mr: '!37', dur: '4m 12s', ago: '2d' },
  { id: '#4821', ref: 'main', sha: 'a91d2e0', status: 'success', mr: '', dur: '6m 03s', ago: '3d' },
  { id: '#4830', ref: 'chore/pino', sha: 'be22f10', status: 'running', mr: '!44', dur: '1m 48s', ago: '20m' },
  { id: '#4826', ref: 'feat/csv-export', sha: 'c41e7aa', status: 'success', mr: '!41', dur: '5m 21s', ago: '4h' },
  { id: '#4819', ref: 'main', sha: '77bd0c4', status: 'canceled', mr: '', dur: '0m 31s', ago: '4d' },
  { id: '#4817', ref: 'main', sha: '0ac91f3', status: 'manual', mr: '', dur: '—', ago: '5d' },
];

/* Files changed per MR. Coverage is derived from check.covers, never typed by hand (spec 04 §3.2). */
const MR_FILES = {
  'demo!41': [
    { path: 'src/export/csv.ts', add: 88, del: 6 }, { path: 'src/export/ui/ExportButton.tsx', add: 64, del: 3 },
    { path: 'src/export/ledger.ts', add: 41, del: 0 }, { path: 'src/report/monthly.ts', add: 12, del: 0 }, { path: 'src/config/flags.ts', add: 7, del: 0 },
  ],
  'demo!37': [
    { path: 'src/auth/lockout.ts', add: 141, del: 20 }, { path: 'src/auth/counter.ts', add: 58, del: 4 }, { path: 'src/auth/session.ts', add: 22, del: 9 },
    { path: 'src/auth/index.ts', add: 6, del: 2 }, { path: 'src/config/auth.ts', add: 11, del: 0 }, { path: 'tests/auth/lockout.test.ts', add: 96, del: 0 },
    { path: 'tests/auth/counter.test.ts', add: 31, del: 0 }, { path: 'src/ui/login/LockoutTimer.tsx', add: 17, del: 4 }, { path: 'src/ui/login/LoginForm.tsx', add: 6, del: 2 },
  ],
};
const globRe = (g) => new RegExp('^' + g.split('**').map((p) => p.split('*').map((s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
/* kind: 'unknown' (no live check declares covers: never show 0), 'all', or 'gaps' */
function coverageOf(t, files) {
  const live = t.checks.filter((c) => !c.retired);
  const rows = files.map((f) => ({ ...f, by: live.filter((c) => (c.covers || []).some((g) => globRe(g).test(f.path))) }));
  if (!live.some((c) => (c.covers || []).length)) return { kind: 'unknown', rows, gaps: [] };
  const gaps = rows.filter((r) => !r.by.length);
  return { kind: gaps.length ? 'gaps' : 'all', rows, gaps };
}
const withoutCovers = (t) => ({ ...t, checks: t.checks.map((c) => ({ ...c, covers: undefined })) });

/* ── Agent trace (spec 04 §3.1): RL right after an agent called record_decision and record_check ──
 * by = [kind, harness, session]; sources are links. Sample data, invented to exercise the states. */
const AGENT = ['agent', 'claude-code', '8f3a'];
const TOPIC_RL_LIVE = (() => {
  const t = JSON.parse(JSON.stringify(TOPICS.RL));
  t.updated = 'just now'; t.harness = 'claude-code'; t.liveAgo = '3 s';
  t.decisions.push({ id: 'D-03', decision: 'Lockout is 30 minutes after the third lockout in a day.', why: 'Support saw scripts wait out the 15 minute window and retry.', by: AGENT, at: 'Dec 11, 17:31', ago: '12 s ago', sup: 'D-02', src: [{ label: 'demo#12 · note 3391' }, { label: 'support-thread.md' }], tool: 'record_decision', fresh: true });
  const c = t.checks.find((x) => x.id === 'CHK-RL-04');
  Object.assign(c, { self: 'pass', by: AGENT, commit: HEAD, when: '12 s ago', ev: 2, auto: 'tests/auth/retry-after.test.ts', fresh: true, tool: 'record_check' });
  return t;
})();
