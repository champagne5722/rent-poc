// #389 的測試：派工閘門的判斷紀錄多存 skill 名稱清單與 skill 行原文，不存其他提示內容。
// 在假家目錄與暫存紀錄資料夾執行，不寫真實的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'dispatch-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-389-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const home = tmp('home');
const mapFile = path.join(tmp('map'), 'map.json');
fs.writeFileSync(mapFile, JSON.stringify({ ...loadMap(), enforce: true }));
const implementMd = path.join(home, '.claude/plugins/cache/x/mattpocock-skills/1/skills/engineering/implement/SKILL.md');
fs.mkdirSync(path.dirname(implementMd), { recursive: true });
fs.writeFileSync(implementMd, '# implement\n');

function run(prompt) {
  const logDir = tmp('log');
  const event = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '工作', prompt } };
  const r = spawnSync('node', [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
  });
  const file = path.join(logDir, 's1.decisions.jsonl');
  return { status: r.status, records: fs.existsSync(file) ? readJsonl(file) : [] };
}

test('名稱不在對照表：紀錄存解析出的名稱與 skill 行原文', () => {
  const { records } = run('skill：mattpocock-skills:nonexistent-thing\n票號：#1\n私密內容 SECRET-BODY');
  assert.equal(records.length, 1);
  assert.equal(records[0].reason, 'unknown-skill');
  assert.deepEqual(records[0].parsed_skills, ['nonexistent-thing']);
  assert.equal(records[0].skill_line, 'skill：mattpocock-skills:nonexistent-thing');
});

test('沒有 skill 行：兩項是空值', () => {
  const { records } = run('沒有 skill 的派工 SECRET-BODY');
  assert.equal(records[0].reason, 'no-skill');
  assert.deepEqual(records[0].parsed_skills, []);
  assert.equal(records[0].skill_line, null);
});

test('skill 行超過 200 字元時截斷', () => {
  const long = `skill：implement，${'很長'.repeat(200)}`;
  const { records } = run(`${long}\n票號：#1`);
  assert.equal(records[0].skill_line.length, 200);
  assert.ok(long.startsWith(records[0].skill_line));
});

test('none 加理由的放行紀錄也有兩項', () => {
  const { status, records } = run('skill：none，只查一個檔案的行數\n完成條件：回報');
  assert.equal(status, 0);
  assert.equal(records[0].reason, 'none-with-reason');
  assert.deepEqual(records[0].parsed_skills, []);
  assert.equal(records[0].skill_line, 'skill：none，只查一個檔案的行數');
});

test('放行的派工也留一筆紀錄，帶兩項', () => {
  const { status, records } = run(`skill：implement\nSKILL.md：${implementMd}\n票號：#1\n完成條件：測試通過`);
  assert.equal(status, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].action, 'allow');
  assert.equal(records[0].reason, 'skill-ok');
  assert.deepEqual(records[0].parsed_skills, ['implement']);
  assert.ok(records[0].skill_line.startsWith('skill：implement'));
});

test('紀錄不含 skill 行以外的提示內容', () => {
  for (const prompt of [
    'skill：mattpocock-skills:nonexistent-thing\n票號：#1\n私密內容 SECRET-BODY\n完成條件：SECRET-DONE',
    '沒有 skill 的派工 SECRET-BODY /Users/someone/secret',
    'skill：none，理由充足\nSECRET-BODY',
    `skill：implement\nSKILL.md：${implementMd}\n票號：#1\nSECRET-BODY`,
  ]) {
    const { records } = run(prompt);
    const text = JSON.stringify(records);
    assert.ok(records.length >= 1);
    assert.ok(!text.includes('SECRET'), `紀錄含提示內容：${text}`);
    assert.ok(!text.includes('/Users/someone'));
    assert.ok(!text.includes('票號'), '票號行不得入紀錄');
  }
});
