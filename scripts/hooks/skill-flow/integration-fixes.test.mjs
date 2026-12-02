// 整合修正的測試（#330）：SubagentStart 的紀錄與綁定、worktree 內的指派查詢。
// 縫：mark-worker.mjs 的 CLI（事件進、紀錄出）與 dispatch-rules.mjs 的 bindAssignment、findAssignment。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assignmentLogPath, bindAssignment, findAssignment, sharedLogDirs } from './dispatch-rules.mjs';
import { appendRecord } from './lib.mjs';

const MARK = fileURLToPath(new URL('./mark-worker.mjs', import.meta.url));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function seedPending(dir, id, source, sessionId = 's1') {
  appendRecord(assignmentLogPath(dir), { type: 'assignment', session_id: sessionId, assignment_id: id, skill: 'implement', skills: ['implement'], source });
}

// 主要工作目錄與它底下的 worktree。worktree 根目錄的 .git 是一個檔案，指向主要工作目錄的 worktrees 子資料夾。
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

test('sharedLogDirs：worktree 內多一個主要工作目錄的資料夾，其他情況只有自己', () => {
  const { main, wt } = makeWorktreePair();
  assert.deepEqual(sharedLogDirs(wt), [wt, main]);
  assert.deepEqual(sharedLogDirs(main), [main], '主要工作目錄的 .git 是資料夾');
  const plain = tmp('plain');
  assert.deepEqual(sharedLogDirs(plain), [plain], '不在 .claude/skill-flow-loads 下');
  const noGit = path.join(tmp('nogit'), '.claude', 'skill-flow-loads');
  assert.deepEqual(sharedLogDirs(noGit), [noGit], '沒有 .git');
});

test('mark-worker：記下 SubagentStart 事件的欄位名稱（不記內容），並在 worktree 內綁到主要工作目錄的指派', () => {
  const { main, wt } = makeWorktreePair();
  seedPending(main, 'as1', 1);
  seedPending(main, 'as2', 2);
  const secret = '機密欄位內容';
  const mark = spawnSync('node', [MARK], {
    input: JSON.stringify({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'w1', agent_type: 'general-purpose', extra: secret }),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: wt },
  });
  assert.equal(mark.status, 0);
  assert.equal(findAssignment(wt, { agentId: 'w1' }).source, 1);
  const [start] = readJsonl(path.join(wt, 'subagent-starts.jsonl'));
  assert.equal(start.type, 'subagent-start');
  assert.equal(start.agent_id, 'w1');
  assert.deepEqual(start.event_keys, ['agent_id', 'agent_type', 'extra', 'hook_event_name', 'session_id']);
  assert.ok(!JSON.stringify(start).includes(secret));
  assert.ok(!fs.existsSync(assignmentLogPath(wt)), '綁定紀錄寫在指派所在的資料夾');
});

test('bindAssignment：只綁同一個派工者（session_id）的指派，別的主控的指派不綁', () => {
  const { main, wt } = makeWorktreePair();
  seedPending(main, 'other', 9, 'other-session');
  assert.equal(bindAssignment(wt, { agentId: 'w1', sessionId: 's1' }), null);
  seedPending(main, 'mine', 1);
  assert.equal(bindAssignment(wt, { agentId: 'w1', sessionId: 's1' }), 'mine');
  assert.equal(bindAssignment(wt, { agentId: 'w2', sessionId: 's1' }), null, '指派已被綁走');
});

test('已知限制：兩個工人依先後綁定，順序與派工不同時會綁反（事件沒有能比對的欄位）', () => {
  const dir = tmp('order');
  seedPending(dir, 'first', 1);
  seedPending(dir, 'second', 2);
  // 較晚派工的工人先啟動
  bindAssignment(dir, { agentId: 'late-dispatched-but-started-first', sessionId: 's1' });
  assert.equal(findAssignment(dir, { agentId: 'late-dispatched-but-started-first' }).source, 1);
});
