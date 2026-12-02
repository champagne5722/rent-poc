// #390 的測試：閘門統計指令。紀錄全部寫在暫存目錄，不讀不寫真實的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeStats, defaultDirs, formatStats } from './gate-stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, 'gate-stats.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-390-${name}-`));
const rec = (o) => JSON.stringify({ session_id: 's', agent_id: null, agent_type: null, ...o });
const write = (dir, name, lines) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`);
};

/** 假的主要工作目錄：主目錄一個紀錄檔、兩個 worktree 各一個、外加一個封存資料夾。 */
function fixture() {
  const root = tmp('root');
  const main = path.join(root, '.claude', 'skill-flow-loads');
  write(main, 'a.decisions.jsonl', [
    rec({ type: 'dispatch', ts: '2026-12-01T01:00:00Z', reason: 'no-skill', action: 'block', source: 'controller' }),
    rec({ type: 'dispatch', ts: '2026-12-01T02:00:00Z', reason: 'no-skill', action: 'block', source: 'controller' }),
    rec({ type: 'dispatch', ts: '2026-12-02T02:00:00Z', reason: 'skill-ok', action: 'allow', source: 'subagent', agent_id: 'x', agent_type: 'general-purpose' }),
    rec({ type: 'artifact', ts: '2026-12-02T03:00:00Z', reason: 'skill-not-loaded', action: 'warn', role: 'worker', agent_id: 'x', agent_type: 'general-purpose' }),
  ]);
  write(path.join(root, '.claude', 'worktrees', 'w1', '.claude', 'skill-flow-loads'), 'b.decisions.jsonl', [
    rec({ type: 'checkpoint', ts: '2026-12-02T04:00:00Z', reason: 'loaded', action: 'allow' }),
    rec({ type: 'dispatch', ts: '2026-12-03T04:00:00Z', reason: 'no-skill', action: 'block', source: 'subagent', agent_id: 'y', agent_type: 'Explore' }),
  ]);
  write(path.join(root, '.claude', 'worktrees', 'w2', '.claude', 'skill-flow-loads'), 'c.decisions.jsonl', [
    rec({ type: 'dispatch', ts: '2026-12-03T05:00:00Z', reason: 'no-skill', action: 'block', source: 'subagent', agent_id: 'z', agent_type: 'Explore' }),
  ]);
  const archive = tmp('archive');
  write(path.join(archive, 'agent-old'), 'd.decisions.jsonl', [
    rec({ type: 'dispatch', ts: '2026-11-30T05:00:00Z', reason: 'unknown-skill', action: 'warn', source: 'controller' }),
  ]);
  return { root, main, archive };
}

const row = (stats, gate, reason, source, agentType) =>
  stats.groups.find((g) => g.gate === gate && g.reason === reason && g.source === source && g.agent_type === agentType);

test('依閘門、原因代碼、來源、代理類型分組，分開算擋下與放行', () => {
  const { main, root } = fixture();
  const stats = computeStats(defaultDirs({ SKILL_FLOW_LOG_DIR: main }));
  assert.equal(stats.files, 3, '主目錄加兩個 worktree');
  assert.equal(stats.records, 7);
  assert.deepEqual(stats.gates.dispatch, { block: 4, warn: 0, allow: 1, note: 0, total: 5 });
  assert.equal(stats.gates.artifact.warn, 1);
  assert.equal(stats.gates.checkpoint.allow, 1);
  assert.equal(row(stats, 'dispatch', 'no-skill', 'controller', null).block, 2);
  assert.equal(row(stats, 'dispatch', 'no-skill', 'subagent', 'Explore').block, 2);
  assert.equal(row(stats, 'dispatch', 'skill-ok', 'subagent', 'general-purpose').allow, 1);
  assert.equal(row(stats, 'artifact', 'skill-not-loaded', 'worker', 'general-purpose').warn, 1);
  assert.equal(row(stats, 'checkpoint', 'loaded', 'unknown', null).allow, 1);
  assert.ok(root);
});

test('--dir 加讀其他資料夾，封存資料夾往下找得到', () => {
  const { main, archive } = fixture();
  const stats = computeStats([...defaultDirs({ SKILL_FLOW_LOG_DIR: main }), archive]);
  assert.equal(stats.files, 4);
  assert.equal(row(stats, 'dispatch', 'unknown-skill', 'controller', null).warn, 1);
});

test('同一個檔案從兩個路徑讀到只算一次', () => {
  const { main } = fixture();
  const stats = computeStats([main, main, ...defaultDirs({ SKILL_FLOW_LOG_DIR: main })]);
  assert.equal(stats.records, 7);
});

test('日期範圍：含頭含尾，範圍外的另外計數', () => {
  const { main, archive } = fixture();
  const dirs = [...defaultDirs({ SKILL_FLOW_LOG_DIR: main }), archive];
  const stats = computeStats(dirs, { since: '2026-12-02', until: '2026-12-02' });
  assert.equal(stats.records, 3);
  assert.equal(stats.out_of_range, 5);
  assert.equal(computeStats(dirs, { since: '2026-12-03' }).records, 2);
});

test('壞掉與格式不符的行略過並計數，不中斷', () => {
  const dir = tmp('bad');
  write(dir, 'e.decisions.jsonl', [
    '{壞掉的 json',
    '[1,2,3]',
    'null',
    rec({ type: 'dispatch', reason: 'x', action: 'explode' }),
    rec({ reason: 'no-type', action: 'block' }),
    '',
    rec({ type: 'dispatch', ts: '2026-12-01T00:00:00Z', reason: 'no-skill', action: 'block', source: 'controller' }),
  ]);
  const stats = computeStats([dir]);
  assert.equal(stats.records, 1);
  assert.equal(stats.skipped_lines, 5);
  assert.match(formatStats(stats), /略過 5 行/);
});

test('資料夾不存在或沒有紀錄檔時回傳零，不丟錯', () => {
  const stats = computeStats([path.join(tmp('none'), 'missing')]);
  assert.equal(stats.files, 0);
  assert.equal(stats.records, 0);
});

test('輸出不含提示內容、個資與紀錄裡的任意文字', () => {
  const dir = tmp('priv');
  write(dir, 'f.decisions.jsonl', [
    rec({
      type: 'dispatch',
      ts: '2026-12-01T00:00:00Z',
      reason: 'no-skill',
      action: 'block',
      source: 'controller',
      skill_line: 'skill：SECRET-LINE',
      none_reason: 'SECRET-NONE',
      prompt: 'SECRET-PROMPT',
      cwd: '/Users/someone/secret',
      session_id: 'SECRET-SESSION',
    }),
    rec({ type: 'dispatch', ts: '2026-12-01T00:00:00Z', reason: 'a b/c', action: 'block', source: 'controller', agent_type: '私密 agent' }),
  ]);
  const stats = computeStats([dir]);
  for (const text of [JSON.stringify(stats), formatStats(stats)]) {
    assert.ok(!/SECRET/.test(text), text);
    assert.ok(!text.includes('/Users/someone'));
    assert.ok(!text.includes('私密'));
  }
});

test('CLI：--json 輸出合法 JSON，壞行不影響結束碼', () => {
  const { main, archive } = fixture();
  fs.appendFileSync(path.join(main, 'a.decisions.jsonl'), '壞行\n');
  const run = spawnSync('node', [CLI, '--json', '--dir', archive, '--since', '2026-11-30'], {
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: main },
  });
  assert.equal(run.status, 0);
  const out = JSON.parse(run.stdout);
  assert.equal(out.skipped_lines, 1);
  assert.equal(out.records, 8);
  const text = spawnSync('node', [CLI, '--dir', archive], { encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: main } });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /各閘門/);
});
