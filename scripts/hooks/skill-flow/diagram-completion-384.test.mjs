// #384 的測試：diagram-design 的完成檢查。
// 縫：extractToolRun（從 Bash 事件認出檢查腳本）、checkCompletion（產出物與紀錄檢查）、decide（事件進、擋或放行出）、recorder CLI。
// 所有紀錄寫進暫存目錄，不寫真實的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkCompletion, CHECKLISTS } from './completion-checks.mjs';
import { createFileStore, decide, MAX_BLOCKS, toolRuns } from './completion-gate.mjs';
import { assignmentLogPath } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { extractToolRun } from './tool-run-recorder.mjs';

const RECORDER = fileURLToPath(new URL('./tool-run-recorder.mjs', import.meta.url));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-384-'));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const mapFile = (enforce) => {
  const f = path.join(tmpDir(), 'skill-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce, skills: [] }));
  return f;
};
const ON = mapFile(true);

const PROFILE = `### Semantic roles

| Role | Purpose | Default (light) | Default (dark) |
|---|---|---|---|
| \`paper\` | bg | \`#f7f8f8\` (canvas) | \`#232529\` |
| \`ink\` | text | \`#232529\` (ink) | \`#f7f8f8\` |
| \`accent\` | focal | \`#5c68ce\` | \`#8b93e6\` |
`;

/** 建一個假的 repo 根目錄，內含品牌設定檔、手冊圖的來源檔與匯出檔。 */
function fixtureRoot({ html = '<svg><rect fill="#f7f8f8"/><text fill="#232529"/><path stroke="#5c68ce"/></svg>', svg = true, profile = true } = {}) {
  const root = tmpDir();
  const dir = path.join(root, 'docs/manual/assets/diagrams');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'flow.html'), html);
  if (svg) fs.writeFileSync(path.join(dir, 'flow.svg'), '<svg/>');
  if (profile) {
    fs.mkdirSync(path.join(root, 'docs/agents/diagram-design'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/agents/diagram-design/rent-cloud-admin.md'), PROFILE);
  }
  return root;
}
const GOOD_REPORT = '完成。來源檔：docs/manual/assets/diagrams/flow.html\n匯出檔：docs/manual/assets/diagrams/flow.svg';
const BOTH = [
  { kind: 'self-check', target: 'docs/manual/assets/diagrams/flow.html', ok: true },
  { kind: 'geometry', target: 'docs/manual/assets/diagrams/flow.html', ok: true },
];
const check = (over = {}) =>
  checkCompletion({ skill: 'diagram-design', report: GOOD_REPORT, root: fixtureRoot(), loaded: ['diagram-design'], toolRuns: BOTH, ...over });

// extractToolRun

const bash = (command, stdout) => ({ tool_name: 'Bash', tool_input: { command }, tool_response: stdout === undefined ? undefined : { stdout } });

test('extractToolRun：認得用 python 執行的自我檢查與幾何檢查，並讀出結果', () => {
  assert.deepEqual(extractToolRun(bash('python ~/skill/scripts/self_check.py --offline docs/a/flow.html', 'OK docs/a/flow.html')), {
    kind: 'self-check',
    target: 'docs/a/flow.html',
    ok: true,
  });
  assert.equal(extractToolRun(bash('python /s/scripts/self_check.py --offline f.html', 'FAIL f.html\n  - x')).ok, false);
  assert.equal(extractToolRun(bash('cd x && ~/.venv/bin/python3 /s/verify_geometry.py f.html', 'Summary: 1 file(s) checked, 0 finding(s).')).ok, true);
  assert.equal(extractToolRun(bash('python /s/verify_geometry.py f.html', 'a\nSummary: 1 file(s) checked, 3 finding(s).')).ok, false);
  assert.equal(extractToolRun(bash('python /s/verify_geometry.py f.html')).ok, null);
});

test('extractToolRun：手寫腳本、讀檔、其他工具都不算', () => {
  assert.equal(extractToolRun(bash('python make_diagram.py out.html', 'done')), null);
  assert.equal(extractToolRun(bash('cat ~/skill/scripts/self_check.py')), null);
  assert.equal(extractToolRun(bash('grep -n def verify_geometry.py')), null);
  assert.equal(extractToolRun({ tool_name: 'Read', tool_input: { file_path: '/x/self_check.py' } }), null);
  assert.equal(extractToolRun(null), null);
  assert.equal(extractToolRun({ tool_name: 'Bash', tool_input: {} }), null);
});

// checkCompletion

test('diagram-design 有完成檢查表，並要求載入過 diagram-design', () => {
  assert.ok(CHECKLISTS['diagram-design']);
  assert.deepEqual(CHECKLISTS['diagram-design'].requires, ['diagram-design']);
});

test('照流程做完：兩項檢查都執行過、來源檔與匯出檔存在、品牌顏色都在，通過', async () => {
  assert.deepEqual(await check(), { ok: true, missing: [] });
});

test('真實案例重放：載入了 skill，手寫腳本產生圖，沒執行兩項檢查，擋下並寫出缺哪一項', async () => {
  const r = await check({ toolRuns: [] });
  assert.equal(r.ok, false);
  assert.equal(r.missing.length, 2);
  assert.match(r.missing[0], /自我檢查（self_check\.py）/);
  assert.match(r.missing[1], /幾何檢查（verify_geometry\.py）/);
});

test('只缺一項時，只寫出那一項', async () => {
  const r = await check({ toolRuns: [BOTH[0]] });
  assert.equal(r.missing.length, 1);
  assert.match(r.missing[0], /幾何檢查/);
});

test('檢查腳本最後一次回報有問題時，擋下', async () => {
  const r = await check({ toolRuns: [BOTH[0], { ...BOTH[1], ok: false }] });
  assert.equal(r.ok, false);
  assert.match(r.missing[0], /幾何檢查.*有問題/);
  const fixed = await check({ toolRuns: [{ ...BOTH[1], ok: false }, ...BOTH] });
  assert.equal(fixed.ok, true);
});

test('看不出結果（ok 是 null）時，只要執行過就算通過', async () => {
  const r = await check({ toolRuns: BOTH.map((t) => ({ ...t, ok: null })) });
  assert.equal(r.ok, true);
});

test('檢查的對象是別的檔案時，不算這張圖的檢查', async () => {
  const other = BOTH.map((t) => ({ ...t, target: 'docs/other/else.html' }));
  const r = await check({ toolRuns: other });
  assert.equal(r.missing.length, 2);
});

test('報告沒寫來源檔或匯出檔的位置時，擋下', async () => {
  const none = await check({ report: '做完了' });
  assert.equal(none.ok, false);
  assert.match(none.missing.join('\n'), /來源檔/);
  assert.match(none.missing.join('\n'), /匯出檔/);
  const onlySrc = await check({ report: '來源檔：docs/manual/assets/diagrams/flow.html' });
  assert.deepEqual(onlySrc.missing.length, 1);
  assert.match(onlySrc.missing[0], /匯出檔/);
});

// #659（F-01）：只讀「來源檔：」與「匯出檔：」之後的路徑。

test('F-01 誤報重放：報告只寫圖的檔名、沒有欄位標籤時，擋下並要求用欄位寫路徑', async () => {
  const r = await check({ report: '完成。圖是 flow.html，匯出成 flow.svg。' });
  assert.equal(r.ok, false);
  assert.match(r.missing.join('\n'), /來源檔/);
  assert.match(r.missing.join('\n'), /匯出檔/);
});

test('F-01：報告其他段落提到別的檔名時，照欄位的路徑檢查並放行', async () => {
  const report = `完成。順便參考過 old-draft.html 與 docs/other/ghost.svg，兩者不是這張圖。\n${GOOD_REPORT}\n備註：舊稿 legacy.png 已不用。`;
  assert.deepEqual(await check({ report }), { ok: true, missing: [] });
});

test('F-01：欄位只寫檔名時，訊息要求寫成相對於 repo 的路徑，程式不接到 repo 根目錄去找', async () => {
  const root = fixtureRoot();
  fs.writeFileSync(path.join(root, 'flow.html'), '<svg/>'); // 根目錄剛好有同名檔，也不能因此放行
  const r = await check({ root, report: '來源檔：flow.html\n匯出檔：docs/manual/assets/diagrams/flow.svg' });
  assert.equal(r.ok, false);
  assert.match(r.missing.join('\n'), /flow\.html.*相對於 repo 的路徑/);
});

test('F-01：欄位標籤帶粗體或反引號、一行寫多個路徑時，都讀得到', async () => {
  const report = '**來源檔**：`docs/manual/assets/diagrams/flow.html`\n匯出檔：docs/manual/assets/diagrams/flow.svg、docs/manual/assets/diagrams/flow.svg';
  assert.deepEqual(await check({ report }), { ok: true, missing: [] });
});

test('報告寫的檔案不存在時，擋下並寫出路徑', async () => {
  const r = await check({ root: fixtureRoot({ svg: false }) });
  assert.equal(r.ok, false);
  assert.match(r.missing[0], /flow\.svg.*不存在/);
});

test('絕對路徑的檔案也檢查存在', async () => {
  const root = fixtureRoot();
  const abs = `來源檔：${path.join(root, 'docs/manual/assets/diagrams/flow.html')}\n匯出檔：${path.join(root, 'docs/manual/assets/diagrams/flow.svg')}`;
  const r = await check({ root, report: abs });
  assert.equal(r.ok, true);
});

test('手冊的圖沒套用品牌設定檔的顏色時，擋下', async () => {
  const r = await check({ root: fixtureRoot({ html: '<svg><rect fill="#ff00ff"/><text fill="#00ff00"/></svg>' }) });
  assert.equal(r.ok, false);
  assert.match(r.missing[0], /rent-cloud-admin/);
});

test('程式查不到品牌套用與否時不擋下：設定檔不存在、不是手冊的圖', async () => {
  const noProfile = await check({ root: fixtureRoot({ html: '<svg/>', profile: false }) });
  assert.equal(noProfile.ok, true);
  const root = fixtureRoot({ html: '<svg/>' });
  fs.mkdirSync(path.join(root, 'other'));
  fs.writeFileSync(path.join(root, 'other/a.html'), '<svg/>');
  fs.writeFileSync(path.join(root, 'other/a.svg'), '<svg/>');
  const elsewhere = await check({ root, report: '來源檔：other/a.html\n匯出檔：other/a.svg', toolRuns: BOTH.map((t) => ({ ...t, target: 'other/a.html' })) });
  assert.equal(elsewhere.ok, true);
});

// decide

const handback = (message) => ({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message }, session_id: 's1', agent_id: 'w1', cwd: '/x' });
function seed(store) {
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment', session_id: 's1', assignment_id: 'a1', skill: 'diagram-design', skills: ['diagram-design'], source: null });
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment-bound', assignment_id: 'a1', agent_id: 'w1', session_id: 's1' });
}
function record(store, type, extra, agent = 'w1') {
  appendRecord(loadLogPath(store.dir, 's1'), { ...baseRecord(type, { session_id: 's1', agent_id: agent }), ...extra });
}
function setup({ runs = BOTH, agent = 'w1', root = fixtureRoot() } = {}) {
  const store = createFileStore(tmpDir());
  seed(store);
  record(store, 'load', { skill: 'diagram-design', via: 'skill-tool', path: null });
  for (const r of runs) record(store, 'tool-run', r, agent);
  return { store, root };
}

test('decide：照流程做完的工人放行', async () => {
  const { store, root } = setup();
  const r = await decide(handback(GOOD_REPORT), { store, mapPath: ON, root });
  assert.equal(r.block, false);
});

test('decide：真實案例，載入了 skill 但沒有檢查紀錄，擋下，訊息寫出缺哪一項', async () => {
  const { store, root } = setup({ runs: [] });
  const r = await decide(handback(GOOD_REPORT), { store, mapPath: ON, root });
  assert.equal(r.block, true);
  assert.match(r.message, /自我檢查/);
  assert.match(r.message, /幾何檢查/);
});

test('decide：檢查紀錄只算同一個工人', async () => {
  const { store, root } = setup({ agent: 'other' });
  const r = await decide(handback(GOOD_REPORT), { store, mapPath: ON, root });
  assert.equal(r.block, true);
  assert.deepEqual(toolRuns(store.dir, { session_id: 's1', agent_id: 'w1' }), []);
});

test('decide：同一個工人最多被擋下 2 次，之後放行並留紀錄', async () => {
  const { store, root } = setup({ runs: [] });
  const deps = { store, mapPath: ON, root };
  for (let i = 0; i < MAX_BLOCKS; i++) assert.equal((await decide(handback(GOOD_REPORT), deps)).block, true);
  assert.equal((await decide(handback(GOOD_REPORT), deps)).block, false);
  assert.equal(readJsonl(path.join(store.dir, 'completion.jsonl')).at(-1).type, 'release-after-limit');
});

test('decide：紀錄壞掉、逾時或讀檔失敗時放行並留 error 紀錄', async () => {
  const { store, root } = setup();
  fs.writeFileSync(loadLogPath(store.dir, 's1'), '{壞掉\n');
  const r = await decide(handback(GOOD_REPORT), { store, mapPath: ON, root });
  assert.equal(r.block, false);
  assert.equal(readJsonl(path.join(store.dir, 'errors.jsonl'))[0].type, 'error');
  const s2 = setup();
  const boom = await decide(handback(GOOD_REPORT), { store: s2.store, mapPath: ON, root: s2.root, fileExists: () => { throw new Error('逾時'); } });
  assert.equal(boom.block, false);
  assert.equal(readJsonl(path.join(s2.store.dir, 'errors.jsonl'))[0].type, 'error');
});

// recorder CLI

function runRecorder(event, dir) {
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('SKILL_FLOW_')) delete base[k];
  return spawnSync('node', [RECORDER], { input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: { ...base, SKILL_FLOW_LOG_DIR: dir } });
}

test('recorder CLI：檢查腳本寫一筆 tool-run 紀錄，其他指令不寫', () => {
  const dir = tmpDir();
  const ev = { session_id: 's9', agent_id: 'w9', ...bash('python /s/scripts/self_check.py --offline a.html', 'OK a.html') };
  assert.equal(runRecorder(ev, dir).status, 0);
  assert.equal(runRecorder({ session_id: 's9', ...bash('ls') }, dir).status, 0);
  const rows = readJsonl(loadLogPath(dir, 's9'));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].type, rows[0].kind, rows[0].target, rows[0].ok, rows[0].agent_id], ['tool-run', 'self-check', 'a.html', true, 'w9']);
});

test('recorder CLI：標準輸入壞掉時結束碼 0 並留 error 紀錄', () => {
  const dir = tmpDir();
  assert.equal(runRecorder('{壞掉', dir).status, 0);
  assert.equal(readJsonl(path.join(dir, 'errors.jsonl'))[0].hook, 'tool-run-recorder');
});

test('settings.json 有掛 tool-run-recorder，且找不到腳本時放行', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  const cmds = settings.hooks.PostToolUse.filter((e) => e.matcher === 'Bash').flatMap((e) => e.hooks.map((h) => h.command));
  const c = cmds.find((x) => x.includes('tool-run-recorder.mjs'));
  assert.ok(c);
  assert.match(c, /\|\| exit 0/);
});
