// #732 的測試：派工綁定、同一個指令的 git add、檢查腳本的路徑、查核代理的完成檢查。
// 接縫：mark-worker.mjs 的 hook 程式（事件進、綁定與交付出）、protected-gate.mjs 的 hook 程式（暫存的真實 git repo）、
// tool-run-recorder 與完成檢查（decide）。紀錄一律寫進暫存目錄。
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCompletion } from './completion-checks.mjs';
import { createFileStore, decide } from './completion-gate.mjs';
import { assignmentLogPath, findAssignment, recordAssignment } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { extractToolRun, extractToolRuns } from './tool-run-recorder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MARK = path.join(here, 'mark-worker.mjs');
const GATE = path.join(here, 'protected-gate.mjs');
const RECORDER = path.join(here, 'tool-run-recorder.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-732b-${n}-`));
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ---------- 派工綁定 ----------
function fixture(skillTexts) {
  const home = tmp('home');
  const logDir = tmp('log');
  const entries = [];
  for (const [name, text] of Object.entries(skillTexts)) {
    const dir = path.join(home, 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
    entries.push({ name, scenario: 's', artifact: 'a', triggers: [name], skillMd: `~/skills/${name}/SKILL.md` });
  }
  const mapFile = path.join(tmp('map'), 'skill-map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: false, skills: entries }));
  return { logDir, env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_ROOT: home } };
}
const assign = (logDir, skill, subagentType) =>
  recordAssignment(logDir, { session_id: 's1', tool_input: { description: 'd', ...(subagentType ? { subagent_type: subagentType } : {}) } }, { skills: [skill], none: false, noneReason: null, ticket: 1, categories: [], start: 'full' });
const startEvent = (id, type = 'general-purpose') => ({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: id, agent_type: type });
const startSync = (env, event) => spawnSync('node', [MARK], { input: JSON.stringify(event), encoding: 'utf8', env });
const startAsync = (env, event) =>
  new Promise((resolve) => {
    const p = spawn('node', [MARK], { env });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => resolve(out));
    p.stdin.end(JSON.stringify(event));
  });

test('同時派出多個子代理時，每個子代理收到自己派工寫的 SKILL.md', () => {
  const f = fixture({ alpha: '# 甲的做法\n甲內容', beta: '# 乙的做法\n乙內容' });
  assign(f.logDir, 'alpha', 'review-a');
  assign(f.logDir, 'beta', 'review-b');
  // 後派工的先啟動：舊做法依先後綁，會綁反
  const second = JSON.parse(startSync(f.env, startEvent('w2', 'review-b')).stdout).hookSpecificOutput.additionalContext;
  const first = JSON.parse(startSync(f.env, startEvent('w1', 'review-a')).stdout).hookSpecificOutput.additionalContext;
  assert.ok(second.includes('乙內容') && !second.includes('甲內容'));
  assert.ok(first.includes('甲內容') && !first.includes('乙內容'));
});

test('同時啟動的多個子代理各綁一筆', async () => {
  const f = fixture({ alpha: 'a' });
  const ids = [assign(f.logDir, 'alpha'), assign(f.logDir, 'alpha'), assign(f.logDir, 'alpha')];
  await Promise.all(['w1', 'w2', 'w3'].map((id) => startAsync(f.env, startEvent(id))));
  const bound = ['w1', 'w2', 'w3'].map((id) => findAssignment(f.logDir, { agentId: id })?.assignment_id);
  assert.equal(new Set(bound).size, 3);
  assert.deepEqual([...bound].sort(), [...ids].sort());
});

test('接續時不重綁：同一個 agent_id 再啟動，不搶走後面的派工', () => {
  const f = fixture({ alpha: 'a' });
  const a1 = assign(f.logDir, 'alpha');
  const a2 = assign(f.logDir, 'alpha');
  startSync(f.env, startEvent('w1'));
  startSync(f.env, startEvent('w1'));
  assert.equal(findAssignment(f.logDir, { agentId: 'w1' }).assignment_id, a1);
  startSync(f.env, startEvent('w2'));
  assert.equal(findAssignment(f.logDir, { agentId: 'w2' }).assignment_id, a2);
});

test('超過 10 分鐘的派工不綁', () => {
  const f = fixture({ alpha: 'a' });
  appendRecord(assignmentLogPath(f.logDir), { type: 'assignment', ts: new Date(Date.now() - 11 * 60 * 1000).toISOString(), session_id: 's1', assignment_id: 'old', skill: 'alpha', skills: ['alpha'], subagent_type: 'general-purpose' });
  startSync(f.env, startEvent('w1'));
  assert.equal(findAssignment(f.logDir, { agentId: 'w1' }), null);
  const fresh = assign(f.logDir, 'alpha');
  startSync(f.env, startEvent('w2'));
  assert.equal(findAssignment(f.logDir, { agentId: 'w2' }).assignment_id, fresh);
});

// ---------- 查核代理的完成檢查 ----------
const ON = (() => {
  const f = path.join(tmp('map'), 'skill-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce: true, skills: [] }));
  return f;
})();
const handback = (extra = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message: '## 漏了\n無' }, session_id: 's1', agent_id: 'w1', cwd: '/x', ...extra });
function seed(store, skill) {
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment', session_id: 's1', assignment_id: 'a1', skill, skills: skill === 'none' ? [] : [skill], source: null });
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment-bound', assignment_id: 'a1', agent_id: 'w1', session_id: 's1' });
}

test('派工寫 `skill：none` 的唯讀決定查核，不套用 `diagram-design` 的完成檢查，放行', async () => {
  const none = createFileStore(tmp('s'));
  seed(none, 'none');
  assert.equal((await decide(handback({ agent_type: 'decision-auditor' }), { store: none, mapPath: ON })).block, false);
  // 綁到畫圖的派工時（綁定的舊錯），子代理類型是 decision-auditor 仍放行
  const wrong = createFileStore(tmp('s'));
  seed(wrong, 'diagram-design');
  assert.equal((await decide(handback({ agent_type: 'decision-auditor' }), { store: wrong, mapPath: ON })).block, false);
  // 對照：同樣綁到畫圖的派工，一般子代理照舊被擋
  const other = createFileStore(tmp('s'));
  seed(other, 'diagram-design');
  assert.equal((await decide(handback({ agent_type: 'general-purpose' }), { store: other, mapPath: ON })).block, true);
});

// ---------- 同一個指令的 git add ----------
function repoSetup({ loaded = [], enforce = true } = {}) {
  const repo = tmp('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'README.md'), 'init');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...REAL_MAP, enforce }));
  for (const skill of loaded) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill });
  const run = (command) => {
    const r = spawnSync('node', [GATE], { input: JSON.stringify({ session_id: 's1', cwd: repo, tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', env: { ...process.env, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir } });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  return { repo, git, run };
}

test('同一個指令先 `git add` 受保護檔案再 `git commit`，負責的 skill 沒載入，擋下', () => {
  const { repo, run } = repoSetup();
  fs.writeFileSync(path.join(repo, 'DESIGN.md'), 'x');
  const out = run('git add DESIGN.md && git commit -m x');
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /分成兩個指令/);
});

test('同一個指令有 git add 與 git commit，沒有改到受保護檔案時也擋下', () => {
  const { repo, run } = repoSetup();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x');
  assert.equal(run('git add a.txt; git commit -m x').permissionDecision, 'deny');
  assert.equal(run('git add -A && git commit -m x').permissionDecision, 'deny');
});

test('分成兩個指令時照舊放行：先 git add，再用另一個指令 git commit', () => {
  const { repo, git, run } = repoSetup({ loaded: ['impeccable'] });
  fs.writeFileSync(path.join(repo, 'DESIGN.md'), 'x');
  git('add', 'DESIGN.md');
  const out = run('git commit -m x');
  assert.equal(out.permissionDecision, undefined);
  assert.match(out.updatedInput.command, /Skill-Loaded: impeccable/);
  // 沒載入時仍照暫存區擋下
  const bare = repoSetup();
  fs.writeFileSync(path.join(bare.repo, 'DESIGN.md'), 'x');
  bare.git('add', 'DESIGN.md');
  assert.equal(bare.run('git commit -m x').permissionDecision, 'deny');
});

test('同一個指令有 git add 與 git commit，總開關是 false 時只記錄，不擋下', () => {
  const { repo, run } = repoSetup({ enforce: false });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x');
  assert.equal(run('git add a.txt && git commit -m x').permissionDecision, undefined);
});

// ---------- 檢查腳本的路徑 ----------
const bash = (command, stdout) => ({ tool_name: 'Bash', tool_input: { command }, tool_response: stdout === undefined ? undefined : { stdout } });
const DIR = 'docs/manual/assets/diagrams';
const LOOP = `D=${DIR}; for f in a b c; do python ~/s/scripts/self_check.py --offline $D/$f.html; done`;
const LOOP_OUT = ['a', 'b', 'c'].map((n) => `OK ${DIR}/${n}.html`).join('\n');

test('用迴圈與變數對多張圖執行檢查腳本，每一張都算執行過，放行', async () => {
  const [run] = extractToolRuns(bash(LOOP, LOOP_OUT));
  assert.deepEqual(run.targets, ['a', 'b', 'c'].map((n) => `${DIR}/${n}.html`));
  assert.equal(run.ok, true);
  const geo = extractToolRuns(bash(`D=${DIR}; for f in a b c; do python ~/s/scripts/self_check.py $D/$f.html; done; python ~/s/scripts/verify_geometry.py $D/*.html`, `${LOOP_OUT}\nSummary: 3 file(s) checked, 0 finding(s).`));
  const root = tmp('root');
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  const files = ['a', 'b', 'c'].flatMap((n) => [`${n}.html`, `${n}.svg`]);
  for (const f of files) fs.writeFileSync(path.join(root, DIR, f), '<svg/>');
  const report = ['a', 'b', 'c'].map((n) => `來源檔：${DIR}/${n}.html\n匯出檔：${DIR}/${n}.svg`).join('\n');
  const r = await checkCompletion({ skill: 'diagram-design', report, root, loaded: ['diagram-design'], toolRuns: geo });
  assert.deepEqual(r.missing.filter((m) => /沒有執行過/.test(m)), []);
  // 只有 a 的檢查紀錄，報告的 b 與 c 對不上時，仍判成沒執行：紀錄的路徑是最後一張 c，報告含 c，所以只要有一張對上就算，這裡用完全無關的路徑對照
  const unrelated = await checkCompletion({ skill: 'diagram-design', report, root, loaded: ['diagram-design'], toolRuns: [{ kind: 'self-check', target: 'x/zz.html', targets: ['x/zz.html'], ok: true }, { kind: 'geometry', target: 'x/zz.html', targets: null, ok: true }] });
  assert.equal(unrelated.missing.filter((m) => /沒有執行過/.test(m)).length, 2);
});

test('迴圈裡有一張圖回報有問題時擋下', async () => {
  const out = `OK ${DIR}/a.html\nFAIL ${DIR}/b.html\n  - 文字溢出\nOK ${DIR}/c.html`;
  const [run] = extractToolRuns(bash(LOOP, out));
  assert.equal(run.ok, false);
  const root = tmp('root');
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  for (const f of ['a.html', 'a.svg']) fs.writeFileSync(path.join(root, DIR, f), '<svg/>');
  const r = await checkCompletion({ skill: 'diagram-design', report: `來源檔：${DIR}/a.html\n匯出檔：${DIR}/a.svg`, root, loaded: ['diagram-design'], toolRuns: [run, { kind: 'geometry', target: null, ok: true }] });
  assert.match(r.missing.join('\n'), /自我檢查.*有問題/);
});

test('同一個指令執行兩支腳本時，兩種檢查都有紀錄，幾何檢查借用自我檢查輸出的路徑', () => {
  const cmd = `python ~/s/scripts/self_check.py a.html b.html && python ~/s/scripts/verify_geometry.py a.html b.html`;
  const runs = extractToolRuns(bash(cmd, 'OK a.html\nOK b.html\nSummary: 2 file(s) checked, 0 finding(s).'));
  assert.deepEqual(runs.map((r) => r.kind), ['self-check', 'geometry']);
  assert.deepEqual(runs[1].targets, ['a.html', 'b.html']);
  assert.equal(extractToolRun(bash(cmd, 'OK a.html')).kind, 'self-check');
  // 寫進紀錄檔也是兩筆
  const dir = tmp('rec');
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('SKILL_FLOW_')) delete base[k];
  spawnSync('node', [RECORDER], { input: JSON.stringify({ session_id: 's9', ...bash(cmd, 'OK a.html\nOK b.html\nSummary: 2 file(s) checked, 1 finding(s).') }), encoding: 'utf8', env: { ...base, SKILL_FLOW_LOG_DIR: dir } });
  const rows = readJsonl(loadLogPath(dir, 's9'));
  assert.deepEqual(rows.map((r) => [r.kind, r.ok]), [['self-check', true], ['geometry', false]]);
});

test('輸出取不到路徑時，用指令裡最後一個 .html 路徑', () => {
  const [run] = extractToolRuns(bash('python ~/s/scripts/self_check.py --offline x/a.html', ''));
  assert.equal(run.target, 'x/a.html');
  assert.equal(run.targets, undefined);
});

test('幾何檢查輸出有多個摘要行時，任一行的問題數不是 0 就算有問題', () => {
  const [run] = extractToolRuns(bash('python ~/s/scripts/verify_geometry.py a.html b.html', 'Summary: 1 file(s) checked, 0 finding(s).\nSummary: 1 file(s) checked, 2 finding(s).'));
  assert.equal(run.ok, false);
});
