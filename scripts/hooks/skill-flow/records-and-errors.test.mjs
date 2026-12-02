// #302 追加條件的測試：紀錄欄位（agent_id、agent_type、event_keys）與 hook 出錯時一律放行並留錯誤紀錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'dispatch-gate.mjs');
const RECORDER = path.join(here, 'load-recorder.mjs');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const map = (extra = {}) => ({
  enforce: true,
  skills: [
    {
      name: 'to-tickets',
      scenario: 's',
      artifact: 'a',
      triggers: ['拆票'],
      skillMd: '~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/to-tickets/SKILL.md',
      ...extra,
    },
  ],
});
const agentEvent = (prompt, extra = {}) => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_input: { prompt },
  ...extra,
});
const run = (script, event, env) =>
  spawnSync('node', [script], { input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } });

test('每筆紀錄含 agent_id、agent_type 與頂層欄位名稱，不含欄位內容', () => {
  const home = tmp('home');
  const dir = path.join(home, '.claude/plugins/cache/o/mattpocock-skills/1/skills/engineering/to-tickets');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'x');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(map({ enforce: undefined })));
  const env = { SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir };
  const secret = '機密提示全文拆票';

  run(GATE, agentEvent(secret, { agent_id: 'ag1', agent_type: 'general-purpose' }), env);
  run(RECORDER, { session_id: 's9', tool_name: 'Read', tool_input: { file_path: path.join(dir, 'SKILL.md') } }, env);

  const [d] = readJsonl(path.join(logDir, 's1.decisions.jsonl'));
  assert.equal(d.agent_id, 'ag1');
  assert.equal(d.agent_type, 'general-purpose');
  assert.deepEqual(d.event_keys, ['agent_id', 'agent_type', 'hook_event_name', 'session_id', 'tool_input', 'tool_name']);
  const [l] = readJsonl(path.join(logDir, 's9.jsonl'));
  assert.equal(l.agent_id, null);
  assert.equal(l.agent_type, null);
  assert.deepEqual(l.event_keys, ['session_id', 'tool_input', 'tool_name']);
  for (const file of ['s1.decisions.jsonl', 's9.jsonl']) {
    assert.ok(!fs.readFileSync(path.join(logDir, file), 'utf8').includes(secret), '紀錄不得含提示全文');
  }
});

for (const [label, content] of [
  ['對照表不存在', null],
  ['對照表不是合法 JSON', '{ not json'],
  ['對照表缺少 skills', '{"enforce":true}'],
]) {
  test(`${label}：兩個 hook 都放行並留錯誤紀錄`, () => {
    const logDir = tmp('log');
    const mapFile = path.join(logDir, 'map.json');
    if (content !== null) fs.writeFileSync(mapFile, content);
    const env = { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir };
    const a = run(GATE, agentEvent('拆票', { agent_id: 'x' }), env);
    const b = run(RECORDER, { session_id: 's1', tool_name: 'Read', tool_input: { file_path: '/x' } }, env);
    assert.equal(a.status, 0);
    assert.equal(b.status, 0);
    const errors = readJsonl(path.join(logDir, 'errors.jsonl'));
    assert.deepEqual(errors.map((e) => e.hook), ['dispatch-gate', 'load-recorder']);
    assert.equal(errors[0].type, 'error');
    assert.equal(errors[0].agent_id, 'x');
    assert.ok(errors[0].message.length > 0);
    assert.ok(Array.isArray(errors[0].event_keys));
  });
}

test('標準輸入壞掉：放行並留錯誤紀錄', () => {
  const logDir = tmp('log');
  for (const script of [GATE, RECORDER]) assert.equal(run(script, 'not json', { SKILL_FLOW_LOG_DIR: logDir }).status, 0);
  assert.equal(readJsonl(path.join(logDir, 'errors.jsonl')).length, 2);
});

test('hook 自身例外（對照表的 triggers 是非法正則）：放行並留錯誤紀錄', () => {
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(map({ triggers: ['('] })));
  const r = run(GATE, agentEvent('拆票'), { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir });
  assert.equal(r.status, 0);
  assert.match(readJsonl(path.join(logDir, 'errors.jsonl'))[0].message, /regular expression|Invalid|Unterminated/i);
});

test('紀錄目錄無法寫入：仍然放行（連錯誤紀錄都寫不了）', () => {
  const base = tmp('log');
  const blocker = path.join(base, 'file');
  fs.writeFileSync(blocker, 'x');
  const r = run(GATE, 'not json', { SKILL_FLOW_LOG_DIR: path.join(blocker, 'sub') });
  assert.equal(r.status, 0);
});
