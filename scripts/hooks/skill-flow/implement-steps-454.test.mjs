// #454 的測試：implement 的步驟檢查（跑過測試、最後一次通過、先失敗後通過、已開 PR 且開之前載入過 pr）。
// 縫：extractRuns（從 Bash 事件認出執行）、checkCompletion（檢查）、decide（事件進、擋或放行出）、recorder CLI。
// 所有紀錄寫進暫存目錄，不寫真實的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkCompletion, checkImplement, NO_TESTABLE_RE } from './completion-checks.mjs';
import { createFileStore, decide, MAX_BLOCKS } from './completion-gate.mjs';
import { assignmentLogPath } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { realRun, runVerify } from '../../ci/verify-local.mjs';
import { splitStatements } from './command-ops.mjs';
import { classifyStatement, extractRuns } from './test-run-lib.mjs';

const RECORDER = fileURLToPath(new URL('./tool-run-recorder.mjs', import.meta.url));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-454-'));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const mapFile = (enforce) => {
  const f = path.join(tmpDir(), 'skill-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce, skills: [] }));
  return f;
};
const ON = mapFile(true);

// extractRuns

const ev = (command, { stdout, failed = false } = {}) => ({
  hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command },
  tool_response: stdout === undefined ? undefined : { stdout },
});

test('classifyStatement：認得測試、型別檢查、開 PR，含記憶體排程外殼與環境變數', () => {
  assert.deepEqual(classifyStatement('npm test'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('npm test -- scripts/a.test.mjs'), { kind: 'test', scope: 'partial' });
  assert.deepEqual(classifyStatement('npm run test:scripts'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('SKILL_FLOW_LOG_DIR=/tmp/x node --test scripts/hooks/skill-flow/a.test.mjs'), { kind: 'test', scope: 'partial' });
  assert.deepEqual(classifyStatement('scripts/heavy.sh test vitest run'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('scripts/heavy.sh t vitest run src/a.test.ts'), { kind: 'test', scope: 'partial' });
  // #1006：verify 只跑和改動有關的測試，所以是 partial；完整的三項是 verify:full（或 verify.sh --full）
  assert.deepEqual(classifyStatement('npm run verify'), { kind: 'test', scope: 'partial' });
  assert.deepEqual(classifyStatement('scripts/verify.sh'), { kind: 'test', scope: 'partial' });
  assert.deepEqual(classifyStatement('npm run verify:full'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('scripts/verify.sh --full'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('scripts/heavy.sh verify scripts/verify.sh --full'), { kind: 'test', scope: 'full' });
  assert.deepEqual(classifyStatement('npm run typecheck'), { kind: 'typecheck', scope: null });
  assert.deepEqual(classifyStatement('gh pr create --base dev --title x'), { kind: 'pr-create', scope: null });
  assert.deepEqual(classifyStatement('gh -R a/b pr create --base dev'), { kind: 'pr-create', scope: null });
});

test('classifyStatement：sh -c 與 bash -c 包住的測試指令也認得', () => {
  assert.deepEqual(classifyStatement("scripts/heavy.sh t sh -c 'vitest run src/a.test.ts'"), { kind: 'test', scope: 'partial' });
  assert.deepEqual(classifyStatement('bash -c "npm test"'), { kind: 'test', scope: 'full' });
  assert.equal(classifyStatement("sh -c 'echo npm test'"), null);
});

test('classifyStatement：讀檔、搜尋、其他指令都不算', () => {
  for (const c of ['cat package.json', 'grep -n "npm test" README.md', 'echo npm test', 'git commit -m "npm test"', 'gh pr view 3', 'npm install', 'npm run lint']) {
    assert.equal(classifyStatement(c), null, c);
  }
});

test('extractRuns：成功的測試記 true，輸出有失敗標記記 false', () => {
  assert.deepEqual(extractRuns(ev('npm test', { stdout: ' Test Files  1 passed (1)\n      Tests  3 passed (3)' })), [{ kind: 'test', scope: 'full', ok: true }]);
  assert.equal(extractRuns(ev('npm test | tee o.txt', { stdout: ' Test Files  1 failed | 1 passed (2)\n      Tests  2 failed | 3 passed (5)' }))[0].ok, false);
  assert.equal(extractRuns(ev('node --test a.test.mjs', { stdout: '# tests 3\n# pass 2\n# fail 1' }))[0].ok, false);
  assert.equal(extractRuns(ev('node --test a.test.mjs', { stdout: '# tests 3\n# pass 3\n# fail 0' }))[0].ok, true);
  assert.equal(extractRuns(ev('node --test a.test.mjs | grep ℹ', { stdout: 'ℹ tests 597\nℹ pass 592\nℹ fail 5' }))[0].ok, false);
  assert.equal(extractRuns(ev('node --test a.test.mjs | grep ℹ', { stdout: 'ℹ tests 597\nℹ pass 597\nℹ fail 0' }))[0].ok, true);
});

test('extractRuns：結束碼不是 0（PostToolUseFailure）記 false', () => {
  assert.deepEqual(extractRuns(ev('npm test -- a', { failed: true })), [{ kind: 'test', scope: 'partial', ok: false }]);
});

test('extractRuns：一個指令串起多個操作時各記一筆；其他工具與無關指令不記', () => {
  const runs = extractRuns(ev('cd /x && npm run typecheck && npm test', { stdout: 'ok' }));
  assert.deepEqual(runs.map((r) => r.kind), ['typecheck', 'test']);
  assert.deepEqual(extractRuns({ tool_name: 'Read', tool_input: { command: 'npm test' } }), []);
  assert.deepEqual(extractRuns(ev('ls')), []);
  assert.deepEqual(extractRuns(null), []);
});

test('extractRuns：紀錄只有種類、範圍與結果，沒有指令全文與輸出', () => {
  const [r] = extractRuns(ev('npm test -- secret-path/a.test.ts', { stdout: 'TOKEN=abc123 Tests 1 passed' }));
  assert.deepEqual(Object.keys(r).sort(), ['kind', 'ok', 'scope']);
  assert.ok(!JSON.stringify(r).includes('secret'));
});

// checkCompletion

const T = (ok, scope = 'partial') => ({ kind: 'test', scope, ok, ts: '2026-12-03T01:00:00.000Z' });
const PRC = (ts) => ({ kind: 'pr-create', scope: null, ok: true, ts });
const fetchPrState = async (repo, n) => (n === 500 ? 'pr' : n === 502 ? 'issue' : 'missing');
const REPORT = '完成。產出物：#500';
const LOADED = ['tdd', 'code-review', 'pr'];
const check = (over = {}) =>
  checkCompletion({
    skill: 'implement',
    skills: ['implement', 'tdd', 'pr'],
    report: REPORT,
    source: 454,
    fetchPrState,
    loaded: LOADED,
    loadTimes: { pr: '2026-12-03T01:00:00.000Z' },
    toolRuns: [T(false), T(true), PRC('2026-12-03T02:00:00.000Z')],
    ...over,
  });

test('完整做完：先失敗後通過、最後一次通過、已開 PR 且先載入 pr，通過', async () => {
  const r = await check();
  assert.equal(r.ok, true, r.missing.join('\n'));
});

test('真實案例重放：載入了 skill，沒有執行測試就回報完成，擋下並寫出怎麼補', async () => {
  const r = await check({ toolRuns: [PRC('2026-12-03T02:00:00.000Z')] });
  assert.equal(r.ok, false);
  assert.match(r.missing.join('\n'), /沒有執行過測試.*npm run verify/);
  assert.match(r.missing.join('\n'), /先有一次失敗/);
});

test('最後一次測試失敗時擋下', async () => {
  const r = await check({ toolRuns: [T(true), T(false), PRC('2026-12-03T02:00:00.000Z')] });
  assert.match(r.missing.join('\n'), /最後一次測試沒有通過/);
});

test('被指派 tdd：只有通過、沒有先失敗，擋下；沒被指派 tdd 時不要求', async () => {
  const onlyGreen = await check({ toolRuns: [T(true), PRC('2026-12-03T02:00:00.000Z')] });
  assert.equal(onlyGreen.missing.length, 1);
  assert.match(onlyGreen.missing[0], /先有一次失敗的測試執行/);
  const noTdd = await check({ skills: ['implement', 'pr'], toolRuns: [T(true), PRC('2026-12-03T02:00:00.000Z')] });
  assert.equal(noTdd.ok, true);
});

test('先通過、後失敗（沒有失敗之後的通過），擋下', async () => {
  const r = await check({ toolRuns: [T(true), T(false), PRC('2026-12-03T02:00:00.000Z')] });
  assert.ok(r.missing.some((m) => /先有一次失敗/.test(m)));
});

test('沒有 PR 編號時擋下；編號是 issue 時擋下', async () => {
  const none = await check({ report: '完成' });
  assert.match(none.missing.join('\n'), /沒有寫出 PR 的編號/);
  const notPr = await check({ report: '產出物：#502' });
  assert.match(notPr.missing.join('\n'), /#502 是 issue，不是 PR/);
});

test('報告寫的 PR 在 GitHub 上不存在時擋下，訊息寫「報告寫的 PR 不存在」', async () => {
  const r = await check({ report: '產出物：#501' });
  assert.equal(r.ok, false);
  assert.match(r.missing.join('\n'), /報告寫的 PR 不存在：#501/);
  // 寫了多個編號，其中一個是 PR 時放行
  const some = await check({ report: '產出物：#501 #500' });
  assert.equal(some.ok, true);
});

test('查詢本身出錯（gh 出錯、沒有網路、逾時）時丟出 Error，不擋下（decide 會放行）', async () => {
  await assert.rejects(check({ report: '產出物：#501', fetchPrState: async () => 'error' }), /讀不到/);
});

test('沒載入過 pr、或載入晚於開 PR 時擋下', async () => {
  const never = await check({ loadTimes: {} });
  assert.match(never.missing.join('\n'), /沒有載入過 skill「pr」/);
  const late = await check({ loadTimes: { pr: '2026-12-03T03:00:00.000Z' } });
  assert.match(late.missing.join('\n'), /晚於開 PR/);
});

test('票只改文件：報告寫「沒有可測試的變更：理由」，不查測試與 tdd，放行並帶註記', async () => {
  const r = await check({ report: '產出物：#500\n沒有可測試的變更：只改說明文件', toolRuns: [PRC('2026-12-03T02:00:00.000Z')] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.notes, ['no-testable-change']);
  assert.ok(!NO_TESTABLE_RE.test('沒有可測試的變更'));
});

// decide

const handback = (message) => ({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message }, session_id: 's1', agent_id: 'w1', cwd: '/x' });
function setup({ runs = [], skills = ['implement', 'tdd', 'pr'], load = ['tdd', 'code-review', 'pr'] } = {}) {
  const store = createFileStore(tmpDir());
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment', session_id: 's1', assignment_id: 'a1', skill: skills[0], skills, source: 454 });
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment-bound', assignment_id: 'a1', agent_id: 'w1', session_id: 's1' });
  const rec = (type, extra) => appendRecord(loadLogPath(store.dir, 's1'), { ...baseRecord(type, { session_id: 's1', agent_id: 'w1' }), ...extra });
  for (const s of load) rec('load', { skill: s, via: 'skill-tool', path: null });
  for (const r of runs) rec('tool-run', r);
  return store;
}
const deps = (store) => ({ store, mapPath: ON, fetchPrState });

test('decide：真實案例，載入了 skill 沒有測試紀錄，擋下，訊息寫出缺哪一步', async () => {
  const r = await decide(handback(REPORT), deps(setup()));
  assert.equal(r.block, true);
  assert.match(r.message, /沒有執行過測試/);
});

test('decide：照流程做完放行', async () => {
  const r = await decide(handback(REPORT), deps(setup({ runs: [{ kind: 'test', scope: 'partial', ok: false }, { kind: 'test', scope: 'full', ok: true }] })));
  assert.equal(r.block, false);
});

test('decide：同一個工人最多被擋下 2 次，之後放行並留紀錄', async () => {
  const store = setup();
  for (let i = 0; i < MAX_BLOCKS; i++) assert.equal((await decide(handback(REPORT), deps(store))).block, true);
  assert.equal((await decide(handback(REPORT), deps(store))).block, false);
  assert.equal(readJsonl(path.join(store.dir, 'completion.jsonl')).at(-1).type, 'release-after-limit');
});

test('decide：沒有可測試的變更時放行並留一筆紀錄', async () => {
  const store = setup();
  const r = await decide(handback('產出物：#500\n沒有可測試的變更：只改說明文件'), deps(store));
  assert.equal(r.block, false);
  assert.equal(readJsonl(path.join(store.dir, 'completion.jsonl'))[0].notes[0], 'no-testable-change');
});

test('decide：派工同時寫 tdd 在前、implement 在後，仍以 implement 檢查', async () => {
  const r = await decide(handback(REPORT), deps(setup({ skills: ['tdd', 'implement', 'pr'] })));
  assert.equal(r.block, true);
});

test('decide：紀錄壞掉或讀不到 GitHub 時放行並留 error 紀錄', async () => {
  const store = setup();
  fs.writeFileSync(loadLogPath(store.dir, 's1'), '{壞掉\n');
  assert.equal((await decide(handback(REPORT), deps(store))).block, false);
  const s2 = setup({ runs: [{ kind: 'test', scope: 'full', ok: true }], skills: ['implement', 'pr'] });
  const r = await decide(handback('產出物：#501'), { ...deps(s2), fetchPrState: async () => 'error' });
  assert.equal(r.block, false);
  assert.equal(readJsonl(path.join(s2.dir, 'errors.jsonl')).at(-1).type, 'error');
});

// recorder CLI

function runRecorder(event, dir) {
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('SKILL_FLOW_')) delete base[k];
  return spawnSync('node', [RECORDER], { input: JSON.stringify(event), encoding: 'utf8', env: { ...base, SKILL_FLOW_LOG_DIR: dir } });
}

test('recorder CLI：測試與失敗的測試各寫一筆，只含種類、範圍、結果', () => {
  const dir = tmpDir();
  assert.equal(runRecorder({ session_id: 's9', agent_id: 'w9', ...ev('npm test -- a.test.ts', { stdout: 'Tests 1 passed' }) }, dir).status, 0);
  assert.equal(runRecorder({ session_id: 's9', agent_id: 'w9', ...ev('npm test', { failed: true }) }, dir).status, 0);
  assert.equal(runRecorder({ session_id: 's9', ...ev('ls') }, dir).status, 0);
  const rows = readJsonl(loadLogPath(dir, 's9'));
  assert.deepEqual(rows.map((r) => [r.type, r.kind, r.scope, r.ok]), [['tool-run', 'test', 'partial', true], ['tool-run', 'test', 'full', false]]);
  assert.ok(!JSON.stringify(rows).includes('a.test.ts'));
});

test('README 的步驟查證表涵蓋對照表中執行者含工作對話或子代理的每個 skill', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const map = JSON.parse(fs.readFileSync(path.join(dir, 'skill-map.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const section = readme.slice(readme.indexOf('### 步驟查證表'), readme.indexOf('### 指派紀錄與綁定'));
  const expected = map.skills.filter((e) => /工作對話|子代理/.test(e.runIn ?? '')).map((e) => e.name);
  assert.ok(expected.length >= 20);
  for (const name of expected) assert.ok(section.includes(`| \`${name}\` |`), `步驟查證表缺 ${name}`);
  assert.match(section, /靠主控看/);
});

test('settings.json 有掛 PostToolUseFailure，找不到腳本時放行', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  const c = settings.hooks.PostToolUseFailure.filter((e) => e.matcher === 'Bash').flatMap((e) => e.hooks.map((h) => h.command)).find((x) => x.includes('tool-run-recorder.mjs'));
  assert.ok(c);
  assert.match(c, /\|\| exit 0/);
});

test('fetchPrStateWithGh：gh 不在 PATH 時是 error，不是 missing', async () => {
  const { fetchPrStateWithGh } = await import('./completion-checks.mjs');
  const saved = process.env.PATH;
  process.env.PATH = path.dirname(process.execPath);
  try {
    assert.equal(fetchPrStateWithGh('o/r', 1), 'error');
  } finally {
    process.env.PATH = saved;
  }
});

// #1006 審查修正：完成檢查只能一樣嚴或更嚴

const verifyEv = (command, stdout, extra = {}) => ({ ...ev(command, { stdout }), tool_input: { command, ...extra } });
const VERIFY_RAN = 'RESULT mode=related typecheck=0 vitest=0 lint=0 ran=yes\nRESULT run=0 ignored=0 head=abc1234';
const VERIFY_NONE = 'RESULT mode=none typecheck=0 lint=0 ran=no\nRESULT run=0 ignored=0 head=abc1234';

test('S8：verify 的輸出顯示沒有跑到任何測試時，不記成測試通過的紀錄', () => {
  assert.deepEqual(extractRuns(verifyEv('npm run verify', VERIFY_NONE)), []);
  assert.deepEqual(extractRuns(verifyEv('scripts/heavy.sh verify scripts/verify.sh', VERIFY_NONE)), []);
  assert.deepEqual(extractRuns(verifyEv('npm run verify', VERIFY_RAN)), [{ kind: 'test', scope: 'partial', ok: true }]);
  // 沒有 RESULT 行（輸出被截斷或格式不認得）時照舊記錄，不放寬也不多擋
  assert.equal(extractRuns(verifyEv('npm run verify', 'whatever'))[0].ok, true);
  // 失敗的 verify 照樣記成失敗
  assert.equal(extractRuns(ev('npm run verify', { failed: true }))[0].ok, false);
});

test('S8：沒跑到測試的 verify 不能讓「沒有執行過測試」的檢查通過', async () => {
  const runs = extractRuns(verifyEv('npm run verify', VERIFY_NONE)).map((r, i) => ({ ...r, ts: i }));
  const out = await checkImplement({ skills: ['implement'], report: '產出物：#1', source: 'worker', repo: 'o/r', fetchPrState: async () => 'pr', runs, loadTimes: { pr: 1 } });
  assert.ok(out.missing.some((m) => m.includes('沒有執行過測試')));
});

test('S9：背景執行的測試指令不記成通過，前景的照舊', () => {
  assert.deepEqual(extractRuns(verifyEv('npm test', undefined, { run_in_background: true })), []);
  assert.deepEqual(extractRuns(verifyEv('node --test a.test.mjs', '# fail 0', { run_in_background: true })), []);
  assert.deepEqual(extractRuns(verifyEv('npm run verify', VERIFY_RAN, { run_in_background: true })), []);
  assert.equal(extractRuns(verifyEv('npm test', ' Test Files  1 passed (1)', { run_in_background: false }))[0].ok, true);
  // 型別檢查與 PR 不受影響
  assert.equal(extractRuns(verifyEv('npm run typecheck', undefined, { run_in_background: true }))[0].kind, 'typecheck');
});

test('S9：先前景失敗、再背景重跑，最後一次測試仍是失敗', async () => {
  const runs = [...extractRuns(ev('npm test', { failed: true })), ...extractRuns(verifyEv('npm test', '', { run_in_background: true }))].map((r, i) => ({ ...r, ts: i }));
  const out = await checkImplement({ skills: ['implement'], report: '產出物：#1', source: 'worker', repo: 'o/r', fetchPrState: async () => 'pr', runs, loadTimes: { pr: 1 } });
  assert.ok(out.missing.some((m) => m.includes('最後一次測試沒有通過')));
});

test('S7：沒有執行過測試的訊息叫人跑 npm run verify', async () => {
  const out = await checkImplement({ skills: ['implement'], report: '產出物：#1', source: 'worker', repo: 'o/r', fetchPrState: async () => 'pr', runs: [], loadTimes: { pr: 1 } });
  const msg = out.missing.find((m) => m.includes('沒有執行過測試'));
  assert.ok(msg.includes('npm run verify'));
  assert.ok(!msg.includes('回報前再執行一次 `npm test`'));
});

// #1006 審查第 2 輪：完成檢查不得比 origin/dev 鬆。失敗標記先查；ran=no 只略過 verify 那個陳述；背景執行只略過成功的事件。

const FAIL_OUT = ' Test Files  1 failed (1)\n      Tests  2 failed | 10 passed (12)';
const PASS_OUT = ' Test Files  3 passed (3)\n      Tests  12 passed (12)';

test('必改 2：verify 寫 ran=no 但輸出有失敗標記時，仍記 false（失敗先查，不被略過）', () => {
  const runs = extractRuns(verifyEv('npm run verify', `${VERIFY_NONE}\n${FAIL_OUT}`));
  assert.deepEqual(runs, [{ kind: 'test', scope: 'partial', ok: false }]);
  assert.deepEqual(extractRuns(verifyEv('npm run verify', `${VERIFY_NONE}\n# fail 2`)), [{ kind: 'test', scope: 'partial', ok: false }]);
  assert.deepEqual(extractRuns(ev('npm run verify', { failed: true, stdout: VERIFY_NONE })), [{ kind: 'test', scope: 'partial', ok: false }]);
});

test('必改 2：一個指令含兩個測試時，ran=no 只略過 verify 那個陳述，其他測試照記', () => {
  assert.deepEqual(extractRuns(verifyEv('npm run verify; npm test', `${VERIFY_NONE}\n${PASS_OUT}`)), [{ kind: 'test', scope: 'full', ok: true }]);
  assert.deepEqual(extractRuns(verifyEv('npm test; npm run verify', `${PASS_OUT}\n${VERIFY_NONE}`)), [{ kind: 'test', scope: 'full', ok: true }]);
  assert.deepEqual(extractRuns(verifyEv('npm run verify && node --test a.test.mjs', `${VERIFY_NONE}\nℹ tests 3\nℹ fail 0`)), [{ kind: 'test', scope: 'partial', ok: true }]);
  // 兩個都是 verify 時都略過
  assert.deepEqual(extractRuns(verifyEv('npm run verify; npm run verify', VERIFY_NONE)), []);
  // 其中一個測試失敗：整個指令的輸出有失敗標記，兩個陳述都記 false（和 origin/dev 一樣）
  assert.deepEqual(extractRuns(verifyEv('npm run verify; npm test', `${VERIFY_NONE}\n${FAIL_OUT}`)).map((r) => r.ok), [false, false]);
});

test('必改 2：背景執行的測試收到失敗事件時仍記 false，只略過成功的事件', () => {
  const bg = { run_in_background: true };
  assert.deepEqual(extractRuns({ ...ev('npm test', { failed: true }), tool_input: { command: 'npm test', ...bg } }), [{ kind: 'test', scope: 'full', ok: false }]);
  assert.deepEqual(extractRuns(verifyEv('npm test', FAIL_OUT, bg)), [{ kind: 'test', scope: 'full', ok: false }]);
  assert.deepEqual(extractRuns(verifyEv('npm test', PASS_OUT, bg)), []);
  assert.deepEqual(extractRuns(verifyEv('npm run verify', VERIFY_RAN, bg)), []);
  // 型別檢查與 PR 不受影響
  assert.equal(extractRuns(verifyEv('npm run typecheck', undefined, bg))[0].kind, 'typecheck');
});

test('必改 2：背景失敗之後，前景通過之前，最後一次測試是失敗', async () => {
  const runs = [...extractRuns(verifyEv('npm test', PASS_OUT)), ...extractRuns(verifyEv('npm run verify', FAIL_OUT, { run_in_background: true }))].map((r, i) => ({ ...r, ts: i }));
  const out = await checkImplement({ skills: ['implement'], report: '產出物：#1', source: 'worker', repo: 'o/r', fetchPrState: async () => 'pr', runs, loadTimes: { pr: 1 } });
  assert.ok(out.missing.some((m) => m.includes('最後一次測試沒有通過')));
});

// origin/dev 的 extractRuns 判斷 ok 的部分（逐字取自 dev：失敗事件 false；輸出有失敗標記 false；其餘 true），沒有略過任何陳述。
const DEV_FAIL_MARKERS = [/^\s*Test Files\s.*\bfailed\b/m, /^\s*Tests\s.*\bfailed\b/m, /^# fail [1-9]/m, /^ℹ fail [1-9]/m, /^✖ failing tests:/m];
function devExtractRuns(event) {
  if (event?.tool_name !== 'Bash' || typeof event?.tool_input?.command !== 'string') return [];
  const failed = event.hook_event_name === 'PostToolUseFailure';
  const out = typeof event.tool_response === 'string' ? event.tool_response : typeof event.tool_response?.stdout === 'string' ? event.tool_response.stdout : null;
  const runs = [];
  for (const st of splitStatements(event.tool_input.command)) {
    const c = classifyStatement(st.text);
    if (!c) continue;
    let ok = !failed;
    if (ok && c.kind === 'test' && out !== null && DEV_FAIL_MARKERS.some((re) => re.test(out))) ok = false;
    runs.push({ kind: c.kind, ok });
  }
  return runs;
}

test('必改 2：和 origin/dev 逐案比對，沒有一處變鬆（失敗的記錄不少、通過的記錄不多、其他種類不變）', () => {
  const commands = ['npm run verify', 'npm run verify; npm test', 'npm test; npm run verify', 'npm run verify && node --test a.test.mjs', 'npm run typecheck && npm run verify', 'npm test', 'npm run verify:full', 'scripts/verify.sh --full; npm run verify'];
  const outs = [undefined, VERIFY_NONE, VERIFY_RAN, `${VERIFY_NONE}\n${FAIL_OUT}`, `${VERIFY_NONE}\n# fail 2`, FAIL_OUT, PASS_OUT, `${VERIFY_NONE}\n${PASS_OUT}`, `${PASS_OUT}\n${VERIFY_NONE}`, 'ℹ fail 3'];
  let compared = 0;
  for (const command of commands) {
    for (const stdout of outs) {
      for (const failed of [false, true]) {
        for (const background of [false, true]) {
          const event = { ...ev(command, { stdout, failed }), tool_input: { command, ...(background ? { run_in_background: true } : {}) } };
          const dev = devExtractRuns(event);
          const now = extractRuns(event);
          const label = JSON.stringify({ command, stdout: stdout?.slice(0, 30), failed, background });
          const count = (runs, kind, ok) => runs.filter((r) => r.kind === kind && r.ok === ok).length;
          assert.ok(count(now, 'test', false) >= count(dev, 'test', false), `失敗的測試記錄變少：${label}`);
          assert.ok(count(now, 'test', true) <= count(dev, 'test', true), `通過的測試記錄變多：${label}`);
          for (const kind of ['typecheck', 'pr-create']) assert.deepEqual(now.filter((r) => r.kind === kind).map((r) => r.ok), dev.filter((r) => r.kind === kind).map((r) => r.ok), label);
          compared += 1;
        }
      }
    }
  }
  assert.equal(compared, commands.length * outs.length * 4);
});

// 第 3 輪必改 2：verify 失敗但輸出沒有 vitest 的失敗標記、指令接了 `; echo` 或 `| tail`（結束碼 0）時，也要記成失敗。
// 輸出用 verify-local 真的會印的（realRun 加假的 spawn，失敗明細在 stderr 且超過 20 行）。
const detail = (n) => Array.from({ length: n }, (_, i) => `detail line ${i}`).join('\n');
function realVerifyOutput(failing, fakeOut = {}) {
  const scope = { mode: 'related', vitestFiles: ['src/a.test.ts'], nodeGlobs: ['scripts/*.test.mjs'], shellTests: ['scripts/heavy.test.sh'], lintFiles: ['src/a.ts'], reasons: [], message: null };
  const spawn = (cmd, args) => {
    const step = cmd === 'bash' ? 'shell-test' : cmd === 'node' ? 'node-test' : args.includes('typecheck') ? 'typecheck' : args[0] === 'vitest' ? 'vitest' : 'lint';
    const ok = {
      vitest: ' Test Files  1 passed (1)',
      'node-test': 'ℹ tests 5\nℹ pass 5\nℹ fail 0',
      'shell-test': '通過 3，失敗 0',
      typecheck: '',
      lint: '',
    }[step];
    if (step !== failing) return { status: 0, stdout: ok, stderr: '' };
    return { status: 1, stdout: fakeOut[step] ?? '', stderr: detail(40) };
  };
  const lines = [];
  runVerify({ full: false, scope, run: (st) => realRun(st, '/x', spawn), log: (l) => lines.push(l) });
  return lines.join('\n');
}

test('第 3 輪必改 2：verify 的各種失敗（型別檢查、vitest、node、shell、lint），輸出沒有失敗標記也記 false', () => {
  for (const failing of ['typecheck', 'vitest', 'node-test', 'shell-test', 'lint']) {
    const out = realVerifyOutput(failing);
    for (const command of ['npm run verify', 'npm run verify; echo done', 'npm run verify | tail -5']) {
      // `| tail -5`：指令只看得到最後 5 行；截斷後 RESULT mode= 那一行必須還在，結果仍要記失敗
      const fed = command.includes('| tail -5') ? out.split('\n').slice(-5).join('\n') : out;
      if (command.includes('| tail -5')) assert.match(fed, /^RESULT mode=/m, `${failing}：截斷後 RESULT mode= 那一行不見了`);
      const runs = extractRuns({ ...ev(command), tool_response: { stdout: fed } });
      assert.equal(runs.find((r) => r.kind === 'test').ok, false, `${failing}：${command}`);
    }
  }
  // 全部通過時仍記通過；RESULT run=… head=… 那一行以數字開頭的 head 不得拿來判斷
  const pass = `${realVerifyOutput('none')}\nRESULT run=0 ignored=0 head=1234abc`;
  assert.equal(extractRuns({ ...ev('npm run verify'), tool_response: { stdout: pass } })[0].ok, true);
  assert.equal(extractRuns({ ...ev('npm run verify'), tool_response: { stdout: 'RESULT run=0 ignored=0 head=9abc' } })[0].ok, true);
  assert.equal(extractRuns({ ...ev('npm run verify'), tool_response: { stdout: 'RESULT run=1 ignored=0 head=abc' } })[0].ok, true, '只看 RESULT mode= 那一行');
});

test('第 3 輪必改 2：和 origin/dev 比對，兩邊用各自真的會印的輸出，新的一邊失敗的記錄不少', () => {
  // origin/dev 的 verify.sh 失敗時印：tsc 最後 5 行、vitest 的 `Test Files|Tests |FAIL` 行、lint 最後 2 行，最後一行 RESULT typecheck=N test=N lint=N
  const devOutputs = {
    vitest: '== typecheck\n== test\n Test Files  1 failed (1)\n      Tests  2 failed (5)\n== lint\nRESULT typecheck=0 test=1 lint=0 ignored=0 head=abc1234',
    typecheck: '== typecheck\nerror TS2322\n== test\n Test Files  1 passed (1)\nRESULT typecheck=2 test=0 lint=0 ignored=0 head=abc1234',
    lint: '== typecheck\n== test\n Test Files  1 passed (1)\n== lint\n1 problem\nRESULT typecheck=0 test=0 lint=1 ignored=0 head=abc1234',
  };
  for (const [failing, devOut] of Object.entries(devOutputs)) {
    const newOut = realVerifyOutput(failing);
    // `| tail -5` 的案例：兩邊的輸出都先截成最後 5 行再餵（真的接了 tail 時，指令只看得到最後 5 行）
    const lastFive = (text) => text.split('\n').slice(-5).join('\n');
    for (const [command, pick] of [['npm run verify', (t) => t], ['npm run verify; echo x', (t) => t], ['npm run verify | tail -5', lastFive]]) {
      const dev = devExtractRuns({ ...ev(command), tool_response: { stdout: pick(devOut) } });
      const now = extractRuns({ ...ev(command), tool_response: { stdout: pick(newOut) } });
      const count = (runs, ok) => runs.filter((r) => r.kind === 'test' && r.ok === ok).length;
      assert.ok(count(now, false) >= count(dev, false), `${failing}：${command}`);
      assert.ok(count(now, true) <= count(dev, true), `${failing}：${command}`);
    }
  }
});
