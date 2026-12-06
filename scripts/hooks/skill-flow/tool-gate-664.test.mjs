// #664（S1-01）的測試：所有工具都經過檢查程式，含 MCP 工具與送檔。
// 接縫是 .claude/settings.json 的 PreToolUse 設定：照 Claude Code 的比對規則找出會執行的 hook，真的執行它們，再看紀錄。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decisionLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
const map = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

/** Claude Code 的 matcher 規則：空、省略、* 比對全部；只含英數底線連字號空格逗號與 | 時是名稱清單；其餘是未錨定的正規表示式。 */
const matches = (matcher, tool) => {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).map((s) => s.trim()).includes(tool);
  return new RegExp(matcher).test(tool);
};

/** 對一個 PreToolUse 事件，執行設定檔裡所有會被叫起的 skill-flow hook。回傳每個 hook 的結束碼與紀錄。 */
function fire(event) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-664-'));
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_ROOT: repoRoot, CLAUDE_PROJECT_DIR: repoRoot };
  const codes = [];
  for (const group of settings.hooks.PreToolUse) {
    if (!matches(group.matcher, event.tool_name)) continue;
    for (const h of group.hooks) {
      if (!h.command.includes('skill-flow/')) continue;
      const r = spawnSync('sh', ['-c', h.command], { cwd: repoRoot, env, input: JSON.stringify(event), encoding: 'utf8' });
      codes.push(r.status);
    }
  }
  const file = decisionLogPath(dir, event.session_id);
  const records = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { dir, codes, records, tools: records.filter((r) => r.type === 'check:S1-01') };
}
const ev = (tool_name, tool_input = {}, extra = {}) => ({ session_id: 's664', hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra });

test('MCP 工具呼叫：放行並留一筆紀錄，只含工具名稱與發出者', () => {
  const r = fire(ev('mcp__linear-rent-poc__get_issue', { id: 'MIL-1', secret: '不得出現' }, { agent_id: 'a1', agent_type: 'general-purpose' }));
  assert.ok(r.codes.every((c) => c === 0));
  assert.equal(r.tools.length, 1);
  assert.equal(r.tools[0].tool_name, 'mcp__linear-rent-poc__get_issue');
  assert.equal(r.tools[0].agent_id, 'a1');
  assert.equal(r.tools[0].action, 'allow');
  assert.ok(!JSON.stringify(r.records).includes('不得出現'));
});

test('送檔：放行並留一筆紀錄', () => {
  const r = fire(ev('SendUserFile', { file_path: '/tmp/x.svg' }));
  assert.ok(r.codes.every((c) => c === 0));
  assert.equal(r.tools.length, 1);
  assert.equal(r.tools[0].tool_name, 'SendUserFile');
  assert.ok(!JSON.stringify(r.records).includes('/tmp/x.svg'));
});

test('發佈頁面與對話內的示意：留紀錄，並標出「輸出工具」表的規則', () => {
  for (const tool of ['mcp__claude-artifacts__publish_version', 'Artifact', 'mcp__visualize__show_widget']) {
    const r = fire(ev(tool));
    assert.equal(r.tools.length, 1, tool);
    assert.equal(r.tools[0].reason, 'output-tool-record', tool);
  }
});

test('表上沒有的工具只記錄', () => {
  const r = fire(ev('mcp__figma__get_screenshot'));
  assert.equal(r.tools[0].reason, 'not-in-table');
  assert.ok(r.codes.every((c) => c === 0));
});

test('既有的指令與寫檔照舊受檢：主控建 issue 仍被擋下，同時留工具紀錄', () => {
  const r = fire(ev('Bash', { command: 'gh issue create -R champagne5722/rent-poc --title t --body b' }));
  assert.ok(r.codes.includes(2), '既有的產出物閘門仍擋下');
  assert.equal(r.tools.length, 1);
  assert.equal(r.tools[0].tool_name, 'Bash');
  const w = fire(ev('Write', { file_path: path.join(repoRoot, 'src/app/page.tsx'), content: 'x' }));
  assert.ok(w.codes.includes(2), '主控改程式碼仍被擋下');
  assert.equal(w.tools.length, 1);
});

test('這一條沒有擋下的條件：事件壞掉也放行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-664-'));
  const gate = settings.hooks.PreToolUse.find((g) => g.matcher === undefined || g.matcher === '*');
  const r = spawnSync('sh', ['-c', gate.hooks[0].command], { cwd: repoRoot, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_ROOT: repoRoot }, input: '不是 JSON', encoding: 'utf8' });
  assert.equal(r.status, 0);
});

test('對照表登記 S1-01 為只記錄，並有「輸出工具」表', () => {
  assert.equal(map.checks['S1-01'].status, 'log-only');
  assert.ok(Array.isArray(map.outputTools?.tools) && map.outputTools.tools.length >= 3);
  for (const t of map.outputTools.tools) assert.ok(t.kind && t.match && t.rule, JSON.stringify(t));
});

test('說明文件：檢查表有 S1-01 一列，並寫明出錯之後在表上加規則', () => {
  assert.match(readme, /\| S1-01（#664，狀態 log-only）/);
  const part = readme.split('### 輸出工具表（#664）')[1]?.split('\n## ')[0] ?? '';
  assert.match(part, /輸出工具/);
  assert.match(part, /出錯之後/);
  assert.match(part, /加一條規則/);
});
