// #732 的測試：切換工作目錄的載入紀錄、「【查核】」開頭的留言。
// 接縫：protected-gate.mjs 的 hook 程式（暫存的真實 git repo 與 worktree）、readLoads、createAuditCheck（注入假的 GitHub 與檔案）。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readLoads } from './artifact-gate-lib.mjs';
import { runCheck } from './check-lib.mjs';
import { createAuditCheck } from './decision-audit-checks.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';
import { appendRecord, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'protected-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-732-${n}-`));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const logDirOf = (root) => path.join(root, '.claude', 'skill-flow-loads');

// 主目錄加一個 worktree，worktree 內有一個已暫存的受保護檔案（DESIGN.md，負責 skill 是 impeccable）
function makeRepos() {
  const base = tmp('repo');
  const main = path.join(base, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'dev');
  git(main, 'config', 'user.email', 't@example.com');
  git(main, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(main, 'README.md'), 'init');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const wt = path.join(base, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', wt);
  fs.writeFileSync(path.join(wt, 'DESIGN.md'), 'x');
  git(wt, 'add', '.');
  const mapFile = path.join(base, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...REAL_MAP, enforce: true }));
  return { main, wt, mapFile };
}
const load = (root, sid, skill) => appendRecord(loadLogPath(logDirOf(root), sid), { type: 'load', skill, session_id: sid, agent_id: null });
const commitInWorktree = ({ wt, mapFile }, sid = 's1') =>
  JSON.parse(
    spawnSync('node', [GATE], {
      input: JSON.stringify({ session_id: sid, cwd: wt, tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }),
      encoding: 'utf8',
      env: { ...process.env, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_ROOT: wt, SKILL_FLOW_LOG_DIR: '' },
    }).stdout,
  ).hookSpecificOutput;

test('載入紀錄在主目錄、在 worktree 內 commit 受保護檔案，放行', () => {
  const r = makeRepos();
  load(r.main, 's1', 'impeccable');
  const out = commitInWorktree(r);
  assert.equal(out.permissionDecision, undefined);
  assert.match(out.updatedInput.command, /Skill-Loaded: impeccable/);
});

test('沒有任何載入紀錄時，在 worktree 內 commit 受保護檔案照舊擋下', () => {
  const r = makeRepos();
  assert.equal(commitInWorktree(r).permissionDecision, 'deny');
});

test('別的對話在別的 worktree 的載入紀錄，不被算成我的載入', () => {
  const r = makeRepos();
  const other = path.join(path.dirname(r.main), 'wt2');
  git(r.main, 'worktree', 'add', '-q', '-b', 'other', other);
  load(other, 'someone-else', 'impeccable');
  load(r.main, 'someone-else', 'impeccable');
  assert.equal(commitInWorktree(r, 's1').permissionDecision, 'deny');
  // 同一個對話在另一個 worktree 載入的，算
  load(other, 's1', 'impeccable');
  assert.equal(commitInWorktree(r, 's1').permissionDecision, undefined);
});

test('載入紀錄在 worktree，回到主目錄時檢查點閘門認得', () => {
  const r = makeRepos();
  load(r.wt, 's1', 'retro');
  const main = logDirOf(r.main);
  assert.ok(sharedLogDirs(main).some((d) => d.endsWith(path.join("wt", ".claude", "skill-flow-loads"))));
  assert.equal(readLoads(main, { session_id: 's1' }).records.some((x) => x.skill === 'retro'), true);
  assert.equal(readLoads(main, { session_id: 'other' }).records.length, 0);
});

// ---------- 【查核】開頭的留言 ----------
const SID = 's732';
const bash = (command) => ({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
const comment = (n, text) => bash(`gh issue comment ${n} -R champagne5722/rent-poc --body-file - <<'EOF'\n${text}\nEOF`);
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-07': { status: 'block' } } };
const makeFs = (files) => () => ({
  list: (rel) => Object.keys(files).filter((f) => f.startsWith(`${rel}/`)).map((f) => f.slice(rel.length + 1)).filter((f) => !f.includes('/')),
  read: (rel) => files[rel] ?? null,
});
const make = ({ comments = {}, files = {} } = {}) => createAuditCheck({ fetchComments: (n) => comments[n] ?? [], fetchIssue: () => null, makeFs: makeFs(files), readAtlas: () => null, readHeadAtlas: () => null });
const run = (check, event) => runCheck(check, event, mapBlock, { env: { ...process.env, SKILL_FLOW_LOG_DIR: tmp('log') } });
const BODY = '【查核】\n查的對象：設計圖 #610\n處理結果：全部已修';

test('設計圖的決策票送出以「【查核】」開頭的留言，擋下並提示改用「【決定查核】」', async () => {
  const r = await run(make({ files: { 'docs/diagrams/drafts/610/flow.html': '<html/>' } }), comment(610, BODY));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-wrong-mark');
  assert.match(r.message, /【決定查核】/);
  assert.match(r.message, /報告原樣/);
});

test('設計圖的決策票：定案留言答「畫」，沒有來源檔也算，「【查核】」留言擋下', async () => {
  const decided = { body: '【定案】照建議。\n圖的答案：畫，放圖冊。使用者原話：「畫」' };
  const r = await run(make({ comments: { 610: [decided] } }), comment(610, BODY));
  assert.equal(r.reason, 'audit-wrong-mark');
});

test('不是設計圖決策票的「【查核】」留言放行', async () => {
  const r = await run(make({ comments: { 611: [{ body: '一般留言' }] } }), comment(611, BODY));
  assert.equal(r.action, 'allow');
});
