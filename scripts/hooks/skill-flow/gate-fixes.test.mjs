// #372 的測試：跨資料夾載入紀錄、一個指令多個操作、內文檔案、enforce=true 的三條路徑、CI 取 dev 的檢查程式。
// 縫：lib 函式（findOperations、readLoads、decideCheckpoints、decideArtifacts）與 hook 腳本（事件進、結束碼與紀錄出）。
// 測試一律帶 SKILL_FLOW_LOG_DIR 指向暫存目錄，不寫真實的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hasLoadedBy, readLoads } from './artifact-gate-lib.mjs';
import { decideCheckpoint, decideCheckpoints } from './checkpoint-lib.mjs';
import { findOperations, splitStatements } from './command-ops.mjs';
import { appendRecord, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const bash = (command, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra });
const loaded = (...names) => ({ hasLoaded: (s) => names.includes(s) });

function makeWorktreePair() {
  const base = tmp('wt');
  const mainRoot = path.join(base, 'main');
  const wtRoot = path.join(mainRoot, '.claude', 'worktrees', 'agent-x');
  const gitdir = path.join(mainRoot, '.git', 'worktrees', 'agent-x');
  fs.mkdirSync(gitdir, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wtRoot, '.git'), `gitdir: ${gitdir}\n`);
  return { main: path.join(mainRoot, '.claude', 'skill-flow-loads'), wt: path.join(wtRoot, '.claude', 'skill-flow-loads') };
}

// ---- 一、載入紀錄跨資料夾 ----

test('worktree 內的工人：載入紀錄在主要工作目錄的資料夾也算（先查自己的，再查主要的）', () => {
  const { main, wt } = makeWorktreePair();
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'to-tickets', agent_id: null });
  assert.equal(hasLoadedBy(wt, { session_id: 's1' }, 'to-tickets'), true);
  appendRecord(loadLogPath(wt, 's1'), { type: 'load', skill: 'pr', agent_id: null });
  assert.equal(hasLoadedBy(wt, { session_id: 's1' }, 'pr'), true);
  assert.equal(hasLoadedBy(wt, { session_id: 's1' }, 'implement'), false);
});

test('載入以發出者自己為準：子代理不能借主控在任一資料夾的載入', () => {
  const { main, wt } = makeWorktreePair();
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'implement', agent_id: null });
  appendRecord(loadLogPath(wt, 's1'), { type: 'load', skill: 'pr', agent_id: null });
  assert.equal(hasLoadedBy(wt, { session_id: 's1', agent_id: 'a1' }, 'implement'), false);
  assert.equal(hasLoadedBy(wt, { session_id: 's1', agent_id: 'a1' }, 'pr'), false);
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'implement', agent_id: 'a1' });
  assert.equal(hasLoadedBy(wt, { session_id: 's1', agent_id: 'a1' }, 'implement'), true);
  assert.equal(hasLoadedBy(wt, { session_id: 's1', agent_id: 'a2' }, 'implement'), false);
});

test('讀不到載入紀錄（檔案是資料夾）：回報 unreadable，不當成「沒載入」；檔案不存在才是沒載入', () => {
  const dir = tmp('log');
  assert.deepEqual(readLoads(dir, { session_id: 's1' }), { records: [], unreadable: false });
  fs.mkdirSync(loadLogPath(dir, 's1'));
  assert.equal(readLoads(dir, { session_id: 's1' }).unreadable, true);
});

// ---- 二、指令切成操作 ----

test('splitStatements：引號內的分隔符、heredoc 內文、$( ) 內文各自處理', () => {
  const cmd = ["cd /r && B=$(cat <<'EOF'", 'gh issue create 在內文裡', 'EOF', ')', 'gh issue comment 1 --body "a; gh issue close 2"', 'echo done'].join('\n');
  const texts = splitStatements(cmd).map((s) => s.text.trim());
  assert.ok(texts.includes('gh issue comment 1 --body "a; gh issue close 2"'));
  assert.ok(!texts.some((t) => t.startsWith('gh issue create')), 'heredoc 內文不是指令');
  assert.ok(texts.includes('echo done'));
});

const closeKind = (t) => (/^gh issue close\b/.test(t.trim()) ? 'close' : /^gh issue comment\b/.test(t.trim()) ? 'comment' : null);

test('findOperations：cd 開頭的關票、後面接 jq，找得到關票', () => {
  const ops = findOperations('cd /repo && gh issue close 300 && jq . x.json', closeKind, { cwd: '/w' });
  assert.deepEqual(ops.map((o) => o.kind), ['close']);
  assert.equal(ops[0].cwd, '/repo');
});

test('findOperations：留言加關票各一個操作；相對路徑以 cd 之後的目錄為準', () => {
  const ops = findOperations('cd sub && gh issue comment 1 --body-file n.md && gh issue close 1 --comment "$(cat n.md)"', closeKind, { cwd: '/w' });
  assert.deepEqual(ops.map((o) => o.kind), ['comment', 'close']);
  assert.equal(ops[0].cwd, '/w/sub');
});

test('findOperations：同一個指令用 heredoc 寫檔，後面用檔案當內文，讀得到', () => {
  const cmd = ["cat > /tmp/note-372.md <<'EOF'", '【定案】結論', 'EOF', 'gh issue comment 1 --body-file /tmp/note-372.md'].join('\n');
  const [op] = findOperations(cmd, closeKind, { cwd: '/w' });
  assert.equal(op.kind, 'comment');
  assert.match(op.written.get('/tmp/note-372.md'), /^【定案】/);
});

test('decideCheckpoints：留言用 heredoc 寫入的檔案傳入，讀得到階段標記', () => {
  const cmd = ["cat > /tmp/note-372.md <<'EOF'", '【審查】內容', 'EOF', 'gh issue comment 1 --body-file /tmp/note-372.md'].join('\n');
  const map = { ...REAL_MAP, enforce: true };
  const [r] = decideCheckpoints(bash(cmd), map, { ...loaded(), readFile: () => { throw new Error('ENOENT'); } });
  assert.equal(r.stage, '審查');
  assert.equal(r.action, 'block');
});

test('decideCheckpoints：cd 開頭的關票有一筆結果；多個操作各一筆', () => {
  const map = { ...REAL_MAP, enforce: true };
  const one = decideCheckpoints(bash('cd /repo && gh issue close 300 && jq . x'), map, loaded());
  assert.equal(one.length, 1);
  assert.equal(one[0].checkpoint, 'close');
  assert.equal(one[0].action, 'block');
  const two = decideCheckpoints(bash('gh issue comment 1 --body "【定案】x" && gh issue close 1'), map, loaded('implement'));
  assert.deepEqual(two.map((r) => [r.checkpoint, r.action]), [['comment', 'block'], ['close', 'allow']]);
  assert.equal(decideCheckpoint(bash('gh issue comment 1 --body "【定案】x" && gh issue close 1'), map, loaded('implement')).action, 'block');
});

test('decideCheckpoints：內文檔案讀不到時擋下，原因是 body-unreadable（#1270）', () => {
  const map = { ...REAL_MAP, enforce: true };
  const [r] = decideCheckpoints(bash('gh issue comment 1 --body-file /nope/x.md'), map, { ...loaded(), readFile: () => { throw new Error('ENOENT'); } });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'body-unreadable');
});

// ---- 三、腳本層：多操作、每個操作一筆紀錄 ----

function run(script, { enforce = true, event, logDir = tmp('log'), skills = [], extraEnv = {}, mapText } = {}) {
  const mapFile = path.join(tmp('map'), 'map.json');
  fs.writeFileSync(mapFile, mapText ?? JSON.stringify({ ...REAL_MAP, enforce }));
  for (const skill of skills) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill, agent_id: null });
  const r = spawnSync('node', [path.join(here, script)], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir, ...extraEnv },
  });
  return { ...r, logDir };
}
// 共用檢查（runCheck，type 是 check:<編號>）的判斷紀錄不算閘門本身的紀錄，例如 S2-05（#681）
const decisions = (logDir) => readJsonl(path.join(logDir, 's1.decisions.jsonl')).filter((x) => !String(x.type).startsWith('check:'));

test('檢查點閘門：cd 開頭的關票（已載入）留一筆 allow 紀錄', () => {
  const r = run('checkpoint-gate.mjs', { skills: ['implement'], event: bash('cd /repo && gh issue close 300 && jq . x') });
  assert.equal(r.status, 0);
  const recs = decisions(r.logDir);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].checkpoint, 'close');
  assert.equal(recs[0].action, 'allow');
});

test('檢查點閘門：留言加關票各留一筆紀錄，關票未載入時整個指令擋下', () => {
  const r = run('checkpoint-gate.mjs', { event: bash('gh issue comment 1 --body "進度" && gh issue close 1') });
  assert.equal(r.status, 2);
  const recs = decisions(r.logDir);
  assert.deepEqual(recs.map((x) => [x.checkpoint, x.action]), [['comment', 'note'], ['close', 'block']]);
});

test('產出物閘門：一個指令建三張 issue，每張一筆紀錄；heredoc 內文的 gh 行不算', () => {
  const body = (n) => `cat > /tmp/i${n}.md <<'EOF'\ngh issue create 這是內文\nEOF`;
  const cmd = ['cd /repo', body(1), 'gh issue create --title a --body-file /tmp/i1.md', 'gh issue create --title b --body b && gh issue create --title c --body c'].join('\n');
  const r = run('artifact-gate.mjs', { enforce: false, event: bash(cmd) });
  assert.equal(r.status, 0);
  const recs = decisions(r.logDir);
  assert.equal(recs.length, 3);
  assert.ok(recs.every((x) => x.type === 'artifact' && x.action === 'warn'));
});

test('產出物閘門：載入 to-tickets 後三張 issue 放行，各留一筆 allow 紀錄', () => {
  const cmd = 'gh issue create --title a --body "依據的決定：沒有" && gh issue create --title b --body "依據的決定：沒有"';
  const r = run('artifact-gate.mjs', { skills: ['to-tickets'], event: bash(cmd) });
  assert.equal(r.status, 0);
  assert.deepEqual(decisions(r.logDir).map((x) => x.action), ['allow', 'allow']);
});

test('產出物閘門：issue 內文檔案讀不到，放行並記 body-unreadable', () => {
  const r = run('artifact-gate.mjs', { skills: ['to-tickets'], event: bash('gh issue create --title a --body-file /nope/b.md') });
  assert.equal(r.status, 0);
  assert.equal(decisions(r.logDir)[0].reason, 'body-unreadable');
});

test('worktree 內的工人：載入在主要工作目錄的資料夾，產出物閘門放行', () => {
  const { main, wt } = makeWorktreePair();
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'to-tickets', agent_id: null });
  const r = run('artifact-gate.mjs', { logDir: wt, event: bash('gh issue create --title a --body "依據的決定：沒有"') });
  assert.equal(r.status, 0);
  assert.equal(decisions(wt)[0].action, 'allow');
});

test('worktree 內的工人：載入在主要工作目錄的資料夾，檢查點閘門放行關票與開 PR', () => {
  const { main, wt } = makeWorktreePair();
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'implement', agent_id: null });
  appendRecord(loadLogPath(main, 's1'), { type: 'load', skill: 'pr', agent_id: null });
  const r = run('checkpoint-gate.mjs', { logDir: wt, event: bash('gh issue close 1 && gh pr create --base dev') });
  assert.equal(r.status, 0);
});

test('載入紀錄讀不到：放行並記 load-log-unreadable', () => {
  const logDir = tmp('log');
  fs.mkdirSync(loadLogPath(logDir, 's1'));
  for (const [script, cmd] of [['checkpoint-gate.mjs', 'gh issue close 1'], ['artifact-gate.mjs', 'gh issue create --title a --body a']]) {
    const r = run(script, { logDir, event: bash(cmd) });
    assert.equal(r.status, 0, script);
  }
  assert.ok(decisions(logDir).every((x) => x.reason === 'load-log-unreadable' && x.action === 'note'));
});

test('腳本出錯放行：tool_input 型別異常、對照表壞掉、對照表不存在', () => {
  assert.equal(run('checkpoint-gate.mjs', { event: { session_id: 's1', tool_name: 'Bash', tool_input: { command: 42 } } }).status, 0);
  const broken = run('artifact-gate.mjs', { mapText: '{壞', event: bash('gh issue create --title a') });
  assert.equal(broken.status, 0);
  assert.equal(readJsonl(path.join(broken.logDir, 'errors.jsonl'))[0].type, 'error');
});

// ---- 四、enforce=true 的主控三條路徑與反例 ----

const HOME = tmp('home');
const SKILL_DIR = path.join(HOME, '.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering');
for (const s of ['implement', 'tdd', 'pr']) {
  fs.mkdirSync(path.join(SKILL_DIR, s), { recursive: true });
  fs.writeFileSync(path.join(SKILL_DIR, s, 'SKILL.md'), `# ${s}\n`);
}
const agentEvent = (prompt) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '實作', prompt } });
const TEMPLATE = [
  'skill：implement',
  `SKILL.md：${SKILL_DIR}/implement/SKILL.md`,
  '票號：#372',
  '類別：無',
  '起點：完整流程',
  '完成條件：驗收條件全部滿足',
].join('\n');

test('enforce=true 放行：載入 to-tickets 後建 issue', () => {
  const r = run('artifact-gate.mjs', { skills: ['to-tickets'], event: bash('gh issue create --title a --body "依據的決定：沒有"') });
  assert.equal(r.status, 0);
});
test('enforce=true 放行：載入四個 skill 之一後關票', () => {
  for (const s of ['wayfinder', 'implement', 'implement-spec', 'code-review']) {
    assert.equal(run('checkpoint-gate.mjs', { skills: [s], event: bash('cd /repo && gh issue close 1') }).status, 0, s);
  }
});
test('enforce=true 放行：照派工範本寫的派工指令', () => {
  const r = run('dispatch-gate.mjs', { event: agentEvent(TEMPLATE), extraEnv: { SKILL_FLOW_HOME: HOME } });
  assert.equal(r.status, 0, r.stderr);
});
test('enforce=true 擋下：沒載入就建 issue、沒載入就關票', () => {
  assert.equal(run('artifact-gate.mjs', { event: bash('gh issue create --title a --body a') }).status, 2);
  assert.equal(run('checkpoint-gate.mjs', { event: bash('gh issue close 1') }).status, 2);
});
test('enforce=true 擋下：派工指令缺 skill 名稱或 SKILL.md 位置', () => {
  const noName = TEMPLATE.replace(/^skill：implement\n/, '').replace('SKILL.md：', '位置：');
  const noPath = TEMPLATE.replace(/^SKILL\.md：.*\n/m, '');
  for (const prompt of [noName, noPath, '請實作 #372']) {
    const r = run('dispatch-gate.mjs', { event: agentEvent(prompt), extraEnv: { SKILL_FLOW_HOME: HOME } });
    assert.equal(r.status, 2, prompt);
  }
});

// ---- 五、CI 從 base 取檢查程式 ----

test('CI：PR 修改檢查程式時，仍用 base（dev）的版本', () => {
  const wf = fs.readFileSync(path.join(repoRoot, '.github/workflows/skill-flow-check.yml'), 'utf8');
  const m = wf.match(/# trusted-run:begin\n([\s\S]*?)# trusted-run:end/);
  assert.ok(m, 'workflow 缺少 trusted-run 區段');
  const script = m[1].replace(/^ {10}/gm, '');
  const repo = tmp('ci');
  const sh = (cmd, env = {}) => spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } });
  const dir = path.join(repo, 'scripts/hooks/skill-flow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill-map.json'), '{"enforce":false}\n');
  fs.writeFileSync(path.join(dir, 'ci-protected-check.mjs'), "console.log('檢查程式版本：base'); process.exit(0);\n");
  sh('git init -q -b dev && git add -A && git -c user.email=a@b -c user.name=t commit -q -m base');
  const baseSha = sh('git rev-parse HEAD').stdout.trim();
  sh('git checkout -q -b pr');
  fs.writeFileSync(path.join(dir, 'ci-protected-check.mjs'), "console.log('檢查程式版本：PR 改過的'); process.exit(0);\n");
  sh('git add -A && git -c user.email=a@b -c user.name=t commit -q -m pr');
  const headSha = sh('git rev-parse HEAD').stdout.trim();
  const r = sh(script, { BASE_SHA: baseSha, HEAD_SHA: headSha, RUNNER_TEMP: tmp('runner') });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /檢查程式版本：base/);
  assert.doesNotMatch(r.stdout, /PR 改過的/);
  assert.match(r.stdout, /PR 修改了檢查程式：是/);
});

test('CI：base 沒有檢查程式時失敗，不退回 PR 的版本', () => {
  const wf = fs.readFileSync(path.join(repoRoot, '.github/workflows/skill-flow-check.yml'), 'utf8');
  const script = wf.match(/# trusted-run:begin\n([\s\S]*?)# trusted-run:end/)[1].replace(/^ {10}/gm, '');
  const repo = tmp('ci2');
  const sh = (cmd, env = {}) => spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x');
  sh('git init -q -b dev && git add -A && git -c user.email=a@b -c user.name=t commit -q -m base');
  const baseSha = sh('git rev-parse HEAD').stdout.trim();
  fs.mkdirSync(path.join(repo, 'scripts/hooks/skill-flow'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'scripts/hooks/skill-flow/ci-protected-check.mjs'), "console.log('PR 版本'); process.exit(0);\n");
  sh('git add -A && git -c user.email=a@b -c user.name=t commit -q -m pr');
  const headSha = sh('git rev-parse HEAD').stdout.trim();
  const r = sh(script, { BASE_SHA: baseSha, HEAD_SHA: headSha, RUNNER_TEMP: tmp('runner') });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /PR 版本/);
});
