// #373 的測試：總開關 enforce 是 true 時，檢查程式自己出錯、讀不到對照表、逾時，仍然放行。
// 測試用暫存的對照表與紀錄資料夾（SKILL_FLOW_MAP、SKILL_FLOW_LOG_DIR），不讀寫真實的 .claude/skill-flow-loads/。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const GATES = {
  'dispatch-gate': { tool_name: 'Agent', tool_input: { description: '工作', prompt: '請用 to-tickets 拆票' } },
  'artifact-gate': { tool_name: 'Bash', tool_input: { command: 'gh issue create --title x --body y' } },
  'checkpoint-gate': { tool_name: 'Bash', tool_input: { command: 'gh pr create --title x --body y' } },
  'protected-gate': { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } },
  'load-recorder': { tool_name: 'Read', tool_input: { file_path: '/x' } },
  'session-start-check': { hook_event_name: 'SessionStart', source: 'startup' },
};
const event = (extra) => ({ session_id: 's-373', hook_event_name: 'PreToolUse', cwd: os.tmpdir(), ...extra });
const run = (gate, input, env) =>
  spawnSync('node', [path.join(here, `${gate}.mjs`)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 20000,
  });

/** enforce 是 true 的對照表，放進暫存資料夾。 */
function enforcedMap(mutate = (m) => m) {
  const dir = tmp('map');
  const file = path.join(dir, 'map.json');
  fs.writeFileSync(file, JSON.stringify(mutate({ ...loadMap(), enforce: true })));
  return file;
}

for (const gate of Object.keys(GATES)) {
  test(`enforce=true：${gate} 遇到壞掉的標準輸入，放行並留錯誤紀錄`, () => {
    const logDir = tmp('log');
    const r = run(gate, 'not json', { SKILL_FLOW_MAP: enforcedMap(), SKILL_FLOW_LOG_DIR: logDir });
    assert.equal(r.status, 0);
    assert.ok(!r.stdout.includes('"deny"'));
    const errors = readJsonl(path.join(logDir, 'errors.jsonl'));
    assert.equal(errors[0].hook, gate);
  });

  for (const [label, content] of [
    ['對照表不存在', null],
    ['對照表不是合法 JSON', '{ not json'],
    ['對照表缺少 skills', '{"enforce":true}'],
  ]) {
    test(`enforce=true：${gate} 遇到「${label}」，放行並留錯誤紀錄`, () => {
      const logDir = tmp('log');
      const mapFile = path.join(tmp('map'), 'map.json');
      if (content !== null) fs.writeFileSync(mapFile, content);
      const r = run(gate, event(GATES[gate]), { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir });
      assert.equal(r.status, 0);
      assert.ok(!r.stdout.includes('"deny"'));
      const errors = readJsonl(path.join(logDir, 'errors.jsonl'));
      assert.equal(errors[0].hook, gate);
      assert.ok(errors[0].message.length > 0);
    });
  }
}

test('enforce=true：dispatch-gate 自己丟出例外（triggers 是非法正則），放行並留錯誤紀錄', () => {
  const logDir = tmp('log');
  const mapFile = enforcedMap((m) => ({ ...m, skills: m.skills.map((s) => ({ ...s, triggers: ['('] })) }));
  const r = run('dispatch-gate', event(GATES['dispatch-gate']), { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir });
  assert.equal(r.status, 0);
  assert.equal(readJsonl(path.join(logDir, 'errors.jsonl'))[0].hook, 'dispatch-gate');
});

test('對照表讀得到時，enforce=true 的 dispatch-gate 會擋下（對照組，證明上面的放行不是因為閘門沒作用）', () => {
  const logDir = tmp('log');
  const r = run('dispatch-gate', event({ tool_name: 'Agent', tool_input: { description: 'x', prompt: '查一下檔案' } }), {
    SKILL_FLOW_MAP: enforcedMap(),
    SKILL_FLOW_LOG_DIR: logDir,
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /派工被擋下/);
});

test('逾時：hook 被 Claude Code 終止時，結束碼不是 2，視為放行', async () => {
  // 標準輸入一直不關，hook 就停在讀取。測試模擬 Claude Code 的逾時終止。
  const child = spawn('node', [path.join(here, 'dispatch-gate.mjs')], {
    env: { ...process.env, SKILL_FLOW_MAP: enforcedMap(), SKILL_FLOW_LOG_DIR: tmp('log') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  setTimeout(() => child.kill('SIGTERM'), 300);
  const { code } = await exited;
  assert.notEqual(code, 2);
  assert.equal(stdout, '');
});

test('每個 skill-flow hook 在 .claude/settings.json 都設了逾時（上限 30 秒）', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  const seen = [];
  for (const groups of Object.values(settings.hooks)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        if (!String(h.command).includes('skill-flow')) continue;
        seen.push(h.command);
        assert.ok(Number.isFinite(h.timeout) && h.timeout > 0 && h.timeout <= 30, `逾時缺少或過長：${h.command.slice(0, 80)}`);
      }
    }
  }
  assert.ok(seen.length >= 8);
});

test('對照表的 enforce 是 true，AGENTS.md 與說明文件同步', () => {
  assert.equal(loadMap().enforce, true);
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /`enforce` 目前是 `true`/);
});

test('說明文件寫出打開、關閉與被擋下時的處理，AGENTS.md 指向它們', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  for (const h of ['## 目前狀態', '## 未完成的項目', '## 打開與關閉', '## 被擋下時怎麼處理']) assert.ok(readme.includes(h), h);
  assert.match(readme, /把 `skill-map\.json` 的 `enforce` 改回 `false` 並合併/);
  assert.ok(!readme.includes('## 尚未實作'));
  for (const s of ['被擋下時怎麼處理', '打開與關閉']) assert.ok(agents.includes(s), s);
});
