// #303 的單元測試：產出物閘門與角色標記。用固定事件樣本，不啟動 Claude Code。
// 涵蓋四種情況：主控與工作對話的差異、已載入與未載入、閘門自身出錯、無標記視為主控。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideArtifact, detectIssueCreate, hasLoadedBy, isDocPath, markWorker, roleOf } from './artifact-gate-lib.mjs';
import { loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const GATE = path.join(here, 'artifact-gate.mjs');
const MARKER = path.join(here, 'mark-worker.mjs');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const makeMap = (enforce) => ({
  enforce,
  skills: [
    {
      name: 'to-tickets',
      scenario: '把已定案的 spec 拆成可獨立實作的票',
      artifact: '子 issue 加原生阻擋關係',
      triggers: ['拆票'],
      skillMd: '~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/to-tickets/SKILL.md',
    },
  ],
});
const bash = (command, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra });
const edit = (file_path, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path }, ...extra });
const ISSUE = 'gh issue create -R champagne5722/rent-poc --title t --body b';

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';
  const map = makeMap(enforce);
  const ctx = (over = {}) => ({ role: 'worker', hasLoaded: () => false, isCodeFile: () => true, ...over });

  test(`enforce=${enforce}：未載入 to-tickets 就建 issue，${enforce ? '擋下' : '只記錄'}並回傳對照表`, () => {
    const r = decideArtifact(bash(ISSUE), map, ctx());
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'skill-not-loaded');
    assert.equal(r.skill, 'to-tickets');
    assert.match(r.message, /子 issue 加原生阻擋關係/);
  });

  test(`enforce=${enforce}：已載入 to-tickets 建 issue，放行`, () => {
    assert.deepEqual(decideArtifact(bash(ISSUE), map, ctx({ hasLoaded: (s) => s === 'to-tickets' })), { action: 'allow' });
  });

  test(`enforce=${enforce}：無標記（主控）改程式碼，${enforce ? '擋下' : '只記錄'}`, () => {
    const r = decideArtifact(edit('/r/src/a.ts'), map, ctx({ role: 'controller' }));
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'controller-edits-code');
    assert.match(r.message, /to-tickets/);
  });

  test(`enforce=${enforce}：工作對話改程式碼，放行`, () => {
    assert.deepEqual(decideArtifact(edit('/r/src/a.ts'), map, ctx({ role: 'worker' })), { action: 'allow' });
  });

  test(`enforce=${enforce}：主控改文件類檔案或未受版控的檔案，放行`, () => {
    assert.equal(decideArtifact(edit('/r/docs/a.md'), map, ctx({ role: 'controller', isCodeFile: () => false })).action, 'allow');
  });
}

test('Write、MultiEdit、NotebookEdit 都算改程式碼，其他工具不管', () => {
  const map = makeMap(true);
  const c = { role: 'controller', hasLoaded: () => false, isCodeFile: () => true };
  for (const [tool_name, tool_input] of [
    ['Write', { file_path: '/r/a.ts' }],
    ['MultiEdit', { file_path: '/r/a.ts' }],
    ['NotebookEdit', { notebook_path: '/r/a.ipynb' }],
  ]) {
    assert.equal(decideArtifact({ session_id: 's', tool_name, tool_input }, map, c).action, 'block', tool_name);
  }
  assert.equal(decideArtifact({ session_id: 's', tool_name: 'Read', tool_input: { file_path: '/r/a.ts' } }, map, c).action, 'allow');
  assert.equal(decideArtifact(bash('ls'), map, c).action, 'allow');
});

test('對照表沒有 to-tickets 時，建 issue 放行（無從判斷）', () => {
  assert.equal(decideArtifact(bash(ISSUE), { enforce: true, skills: [] }, { role: 'worker', hasLoaded: () => false }).action, 'allow');
});

test('偵測建 issue 的命令：gh issue create 與 gh api POST /issues，不含留言與子 issue 連結', () => {
  assert.ok(detectIssueCreate('gh issue create --title x'));
  assert.ok(detectIssueCreate('gh -R a/b issue create --title x'));
  assert.ok(detectIssueCreate('cd x && gh issue create --title x'));
  assert.ok(detectIssueCreate('gh api repos/a/b/issues -f title=x'));
  assert.ok(detectIssueCreate('gh api -X POST repos/a/b/issues --input f.json'));
  assert.ok(!detectIssueCreate('gh issue view 303'));
  assert.ok(!detectIssueCreate('gh issue comment 303 --body x'));
  assert.ok(!detectIssueCreate('gh api repos/a/b/issues/298/sub_issues -f sub_issue_id=1'));
  assert.ok(!detectIssueCreate('gh api repos/a/b/issues/303/comments -f body=x'));
  assert.ok(!detectIssueCreate('gh api repos/a/b/issues'));
  assert.ok(!detectIssueCreate('git commit -m "gh issue create"'));
});

test('文件類判斷：預設 .md 與 docs/，對照表的 documentPatterns 可覆寫', () => {
  assert.ok(isDocPath('README.md'));
  assert.ok(isDocPath('docs/agents/a.txt'));
  assert.ok(isDocPath('src/x/README.md'));
  assert.ok(!isDocPath('src/a.ts'));
  assert.ok(!isDocPath('scripts/hooks/a.mjs'));
  assert.ok(isDocPath('notes/a.txt', ['notes/*.txt']));
  assert.ok(!isDocPath('README.md', ['notes/*.txt']));
});

test('角色標記：無標記是主控；agent、session、root 三種標記都算工作對話', () => {
  const dir = tmp('roles');
  assert.equal(roleOf(dir, { session_id: 's1', agent_id: 'a1' }), 'controller');
  markWorker(dir, { agentId: 'a1' });
  assert.equal(roleOf(dir, { session_id: 's1', agent_id: 'a1' }), 'worker');
  assert.equal(roleOf(dir, { session_id: 's1', agent_id: 'a2' }), 'controller');
  assert.equal(roleOf(dir, { session_id: 's1' }), 'controller');
  markWorker(dir, { sessionId: 's1' });
  assert.equal(roleOf(dir, { session_id: 's1' }), 'worker');
  assert.equal(roleOf(dir, { session_id: 's2' }), 'controller');
  markWorker(dir, {});
  assert.equal(roleOf(dir, { session_id: 's2' }), 'worker');
});

test('載入紀錄只認同一個 agent_id：子代理不能借主控的載入', () => {
  const dir = tmp('loads');
  fs.writeFileSync(loadLogPath(dir, 's1'), `${JSON.stringify({ type: 'load', skill: 'to-tickets', agent_id: null })}\n`);
  assert.ok(hasLoadedBy(dir, { session_id: 's1' }, 'to-tickets'));
  assert.ok(!hasLoadedBy(dir, { session_id: 's1', agent_id: 'a1' }, 'to-tickets'));
  assert.ok(!hasLoadedBy(dir, { session_id: 's2' }, 'to-tickets'));
  assert.ok(!hasLoadedBy(dir, { session_id: 's1' }, 'other'));
});

// ---- 以子行程餵事件樣本給腳本 ----

const run = (script, event, env, args = []) =>
  spawnSync('node', [script, ...args], { input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } });

function fixture(enforce) {
  const home = tmp('home');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(makeMap(enforce)));
  const repo = tmp('repo');
  spawnSync('git', ['init', '-q'], { cwd: repo });
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.ts\n');
  const env = { SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: repo };
  return { home, logDir, repo, env };
}

for (const enforce of [true, false]) {
  test(`腳本 enforce=${enforce}：無標記改程式碼${enforce ? '結束碼 2' : '結束碼 0'}，並留決策紀錄`, () => {
    const f = fixture(enforce);
    const r = run(GATE, edit(path.join(f.repo, 'src/a.ts'), { agent_id: 'ag', agent_type: 'general-purpose' }), f.env);
    assert.equal(r.status, enforce ? 2 : 0, r.stderr);
    if (enforce) assert.match(r.stderr, /to-tickets/);
    const [d] = readJsonl(path.join(f.logDir, 's1.decisions.jsonl'));
    assert.equal(d.type, 'artifact');
    assert.equal(d.reason, 'controller-edits-code');
    assert.equal(d.action, enforce ? 'block' : 'warn');
    assert.equal(d.agent_id, 'ag');
    assert.equal(d.agent_type, 'general-purpose');
    assert.deepEqual(d.event_keys, ['agent_id', 'agent_type', 'hook_event_name', 'session_id', 'tool_input', 'tool_name']);
    assert.ok(!JSON.stringify(d).includes('src/a.ts'), '紀錄不得含欄位內容');
  });

  test(`腳本 enforce=${enforce}：標記為工作對話後改程式碼放行，建 issue 依載入紀錄決定`, () => {
    const f = fixture(enforce);
    assert.equal(run(MARKER, '', f.env, ['--session', 's1']).status, 0);
    assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts')), f.env).status, 0);
    const miss = run(GATE, bash(ISSUE), f.env);
    assert.equal(miss.status, enforce ? 2 : 0);
    if (enforce) assert.match(miss.stderr, /to-tickets/);
    fs.appendFileSync(loadLogPath(f.logDir, 's1'), `${JSON.stringify({ type: 'load', skill: 'to-tickets', agent_id: null })}\n`);
    assert.equal(run(GATE, bash(ISSUE), f.env).status, 0);
  });
}

test('腳本：文件類與被 .gitignore 排除的檔案，主控改了也放行；repo 外的檔案放行', () => {
  const f = fixture(true);
  assert.equal(run(GATE, edit(path.join(f.repo, 'docs/a.txt')), f.env).status, 0);
  assert.equal(run(GATE, edit(path.join(f.repo, 'README.md')), f.env).status, 0);
  assert.equal(run(GATE, edit(path.join(f.repo, 'ignored.ts')), f.env).status, 0);
  assert.equal(run(GATE, edit(path.join(tmp('outside'), 'a.ts')), f.env).status, 0);
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts')), f.env).status, 2);
});

test('腳本：標記寫在 root 時，該 worktree 內所有對話都是工作對話', () => {
  const f = fixture(true);
  const env = { ...f.env };
  env.SKILL_FLOW_LOG_DIR = path.join(f.repo, '.claude/skill-flow-loads'); // 外部設了 SKILL_FLOW_LOG_DIR 時，仍用 repo 內的預設位置
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts'), { session_id: 'zzz' }), env).status, 2);
  assert.equal(run(MARKER, '', env, ['--root', f.repo]).status, 0);
  assert.ok(fs.existsSync(path.join(f.repo, '.claude/skill-flow-loads/roles/root.json')));
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts'), { session_id: 'zzz' }), env).status, 0);
});

test('腳本：SubagentStart 事件寫入 agent 標記', () => {
  const f = fixture(true);
  const r = run(MARKER, { session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'ag9', agent_type: 'general-purpose' }, f.env);
  assert.equal(r.status, 0);
  assert.equal(roleOf(path.join(f.logDir), { session_id: 's1', agent_id: 'ag9' }), 'worker');
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts'), { agent_id: 'ag9' }), f.env).status, 0);
});

test('閘門自身出錯：事件不是 JSON、對照表壞掉、標記目錄不可讀，一律放行並留錯誤紀錄', () => {
  const f = fixture(true);
  const errFile = path.join(f.logDir, 'errors.jsonl');

  assert.equal(run(GATE, 'not json', f.env).status, 0);
  assert.equal(run(GATE, '', f.env).status, 0);

  fs.writeFileSync(f.env.SKILL_FLOW_MAP, '{壞掉');
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts'), { agent_id: 'ag' }), f.env).status, 0);

  fs.writeFileSync(f.env.SKILL_FLOW_MAP, JSON.stringify(makeMap(true)));
  // roles 是檔案不是目錄，讀取會出錯
  fs.writeFileSync(path.join(f.logDir, 'roles'), 'x');
  assert.equal(run(GATE, edit(path.join(f.repo, 'src/a.ts')), f.env).status, 2, '讀不到標記視為無標記（主控）');

  const errs = readJsonl(errFile);
  assert.ok(errs.length >= 3);
  assert.ok(errs.every((e) => e.type === 'error' && e.hook === 'artifact-gate'));
  const withAgent = errs.find((e) => e.agent_id === 'ag');
  assert.ok(withAgent, '錯誤紀錄含 agent_id');
  assert.ok(Array.isArray(withAgent.event_keys));
});

test('閘門內部拋出例外時放行並記錄', () => {
  const f = fixture(true);
  // tool_input 是字串會讓取欄位的流程出錯以外的路徑：用不存在的 SKILL_FLOW_LOG_DIR 父層（唯讀檔案）逼 appendRecord 失敗
  const blocker = path.join(tmp('ro'), 'file');
  fs.writeFileSync(blocker, 'x');
  const env = { ...f.env, SKILL_FLOW_LOG_DIR: path.join(blocker, 'sub') };
  const r = run(GATE, edit(path.join(f.repo, 'src/a.ts')), env);
  assert.equal(r.status, 0, '連紀錄都寫不了時，放行');
});

test('settings.json：新 hook 與既有項目並存，找不到腳本時放行並留紀錄與警告', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
  const pre = settings.hooks.PreToolUse;
  assert.ok(pre.some((e) => e.matcher === 'Bash' && e.hooks[0].command.includes('guard-heavy.sh')), '既有重命令檢查仍在');
  assert.ok(pre.some((e) => e.matcher === 'Agent|Task'), '既有派工閘門仍在');
  assert.ok(settings.hooks.PostToolUse.some((e) => e.matcher === 'Read|Skill'), '既有載入記錄仍在');
  const gate = pre.find((e) => e.hooks.some((h) => h.command.includes('artifact-gate.mjs')));
  assert.ok(gate, '有產出物閘門');
  assert.match(gate.matcher, /Edit/);
  assert.match(gate.matcher, /Bash/);
  const start = settings.hooks.SubagentStart.find((e) => e.hooks.some((h) => h.command.includes('mark-worker.mjs')));
  assert.ok(start, '有 SubagentStart 標記');

  for (const cmd of [gate.hooks[0].command, start.hooks[0].command]) {
    const root = tmp('noscript');
    const r = spawnSync('sh', ['-c', cmd], { cwd: root, input: '{}', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root, GIT_CEILING_DIRECTORIES: path.dirname(root) } });
    assert.equal(r.status, 0);
    assert.match(r.stderr, /skill-flow/);
    const [e] = readJsonl(path.join(root, '.claude/skill-flow-loads/errors.jsonl'));
    assert.equal(e.type, 'error');
    assert.match(e.message, /找不到腳本/);
  }
});

test('載入紀錄與角色標記放在 .claude/skill-flow-loads/，不納入版本控制', () => {
  const r = spawnSync('git', ['check-ignore', '-q', '.claude/skill-flow-loads/roles/root.json'], { cwd: repoRoot });
  assert.equal(r.status, 0);
});
