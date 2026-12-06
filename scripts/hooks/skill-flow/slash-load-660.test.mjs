// #660 的測試：使用者用斜線指令啟動的 skill 算一次載入，查載入的檢查都認得。
// 接縫：skip-flow.mjs（UserPromptSubmit hook）與 checkpoint-gate.mjs 的入口。紀錄一律寫進暫存資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hasLoaded } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROMPT_HOOK = path.join(here, 'skip-flow.mjs');
const CHECKPOINT = path.join(here, 'checkpoint-gate.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-slash-'));
const run = (script, event, logDir) =>
  spawnSync('node', [script], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: logDir } });
const prompt = (text, extra = {}) => ({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: text, ...extra });
const retroComment = {
  session_id: 's1',
  tool_name: 'Bash',
  tool_input: { command: 'gh issue comment 660 -R champagne5722/rent-poc --body "【回顧】做法整理"' },
};

// 真實事件：2026-12-05 16:19 使用者送出 /mattpocock-skills:retro，16:21 的回顧留言被擋下（對話 103f9993）。
// 提示事件的 prompt 欄位內容沒有查證，兩種寫法都要認得：原始斜線文字，與對話紀錄裡的指令包裝。
const FORMS = {
  '/retro': '/retro',
  '/mattpocock-skills:retro': '/mattpocock-skills:retro',
  '包裝：retro': '<command-message>retro</command-message>\n<command-name>/retro</command-name>',
  '包裝：mattpocock-skills:retro': '<command-message>mattpocock-skills:retro</command-message>\n<command-name>/mattpocock-skills:retro</command-name>',
  '帶參數': '/mattpocock-skills:retro 658',
};

test('沒有載入 retro 時，回顧留言被擋下，訊息寫明整個指令沒有執行', () => {
  const logDir = tmp();
  const r = run(CHECKPOINT, retroComment, logDir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /整個指令沒有執行/);
  assert.match(r.stderr, /寫檔/);
});

for (const [name, text] of Object.entries(FORMS)) {
  test(`${name}：寫一筆載入紀錄，回顧留言放行`, () => {
    const logDir = tmp();
    run(PROMPT_HOOK, prompt(text), logDir);
    assert.ok(hasLoaded(logDir, 's1', 'retro'));
    assert.equal(run(CHECKPOINT, retroComment, logDir).status, 0);
  });
}

test('不算載入：句中提到、子代理事件、轉送訊息、對照表沒有的名稱、反引號內', () => {
  for (const [text, extra] of [
    ['請用 /retro 回顧', {}],
    ['/retro', { agent_id: 'a1' }],
    ['<system-reminder>\n/retro</system-reminder>', {}],
    ['/not-in-map', {}],
    ['`/retro`', {}],
  ]) {
    const logDir = tmp();
    run(PROMPT_HOOK, prompt(text, extra), logDir);
    assert.ok(!hasLoaded(logDir, 's1', 'retro'), text);
    assert.ok(!hasLoaded(logDir, 's1', 'not-in-map'), text);
  }
});

test('載入紀錄與 Skill 工具的載入等效：type 是 load，agent_id 是 null，來源標明 slash-command', () => {
  const logDir = tmp();
  run(PROMPT_HOOK, prompt('/mattpocock-skills:retro'), logDir);
  const rec = fs.readFileSync(path.join(logDir, 's1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.type === 'load');
  assert.equal(rec.type, 'load');
  assert.equal(rec.skill, 'retro');
  assert.equal(rec.agent_id, null);
  assert.equal(rec.via, 'slash-command');
});
