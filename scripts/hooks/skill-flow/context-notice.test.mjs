// #676 的測試：R-06 對話超過 30 萬 token 時，在階段的邊界提示。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR）。對話紀錄檔用假的，格式取自真實的 transcript：
// assistant 項目的 message.usage 有 input_tokens、cache_creation_input_tokens、cache_read_input_tokens。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendRecord, loadLogPath } from './lib.mjs';
import { CONTEXT_LIMIT, contextNotice, contextTokens, detectBoundaries } from './context-notice.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** 假的對話紀錄檔：最後一筆主對話 assistant 的 usage 三項相加是 total。 */
function transcript(total, { extra = [] } = {}) {
  const file = path.join(tmp('transcript'), 's1.jsonl');
  const usage = (n) => ({ input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: n - 1002, output_tokens: 50 });
  const lines = [
    { type: 'user', message: { role: 'user', content: 'hi' } },
    { type: 'assistant', message: { role: 'assistant', usage: usage(Math.min(total, 20000)) } },
    { type: 'user', message: { role: 'user', content: 'again' } },
    { type: 'assistant', message: { role: 'assistant', usage: usage(total) } },
    ...extra,
  ];
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}
const bash = (command, transcript_path) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, transcript_path });
const comment = (body) => `gh issue comment 676 -R champagne5722/rent-poc --body "${body}"`;
const env = () => ({ ...process.env, SKILL_FLOW_LOG_DIR: tmp('log') });

test('上限是 30 萬 token', () => {
  assert.equal(CONTEXT_LIMIT, 300000);
});

test('超過上限的對話送出定案留言：輸出含提示，寫明數字、上限、在這個邊界結束對話與下一個對話的讀法', async () => {
  const r = await contextNotice(bash(comment('【定案】決定如下'), transcript(312345)), REAL_MAP, { env: env() });
  assert.ok(r, '必須有提示');
  assert.match(r.message, /312345/);
  assert.match(r.message, /300000/);
  assert.match(r.message, /在這個邊界結束對話/);
  assert.match(r.message, /地圖與票重新讀起/);
  assert.match(r.message, /該開新對話/);
  assert.equal(r.boundary, 'comment-final');
});

test('沒超過上限的對話在邊界不提示', async () => {
  const r = await contextNotice(bash(comment('【定案】決定如下'), transcript(299999)), REAL_MAP, { env: env() });
  assert.equal(r, null);
});

test('超過上限但不在邊界不提示：一般指令、非定案的留言、建立規格 issue', async () => {
  const t = transcript(400000);
  for (const cmd of ['npm test', 'gh issue view 676', comment('【審查】結果'), comment('進度更新'), 'gh issue create --title 規格 --body x']) {
    assert.equal(await contextNotice(bash(cmd, t), REAL_MAP, { env: env() }), null, cmd);
  }
});

test('五種邊界都認得：定案留言、關票、拆票完成、開 PR、合併 PR', () => {
  assert.deepEqual(detectBoundaries(bash(comment('【定案】x'))), ['comment-final']);
  assert.deepEqual(detectBoundaries(bash('gh issue close 676')), ['close']);
  assert.deepEqual(detectBoundaries(bash(comment('拆票完成（2026-12-06）。共 3 張'))), ['tickets-done']);
  assert.deepEqual(detectBoundaries(bash('gh pr create --title t')), ['pr']);
  assert.deepEqual(detectBoundaries(bash('gh pr merge 12 --squash')), ['merge']);
  assert.deepEqual(detectBoundaries(bash('gh issue create --title t')), []);
});

test('子代理的 sidechain 項目不算 context 總量；讀不到時不提示', async () => {
  const sidechain = { type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 999999, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } };
  assert.equal(contextTokens(transcript(100000, { extra: [sidechain] })), 100000);
  const e = env();
  assert.equal(await contextNotice(bash(comment('【定案】x'), '/nonexistent/x.jsonl'), REAL_MAP, { env: e }), null);
  assert.equal(await contextNotice(bash(comment('【定案】x'), undefined), REAL_MAP, { env: e }), null);
  assert.deepEqual(readJsonl(path.join(e.SKILL_FLOW_LOG_DIR, 's1.decisions.jsonl')), [], '讀不到時不留紀錄');
});

test('不擋下：就算有人把 R-06 登記成 block，提示的結果也不是 block', async () => {
  const map = { ...REAL_MAP, checks: { 'R-06': { status: 'block' } } };
  const r = await contextNotice(bash(comment('【定案】x'), transcript(400000)), map, { env: env() });
  assert.ok(r);
  assert.notEqual(r.action, 'block');
});

test('判斷紀錄有 R-06，不含留言內容', async () => {
  const e = env();
  await contextNotice(bash(comment('【定案】SECRET-BODY-1'), transcript(400000)), REAL_MAP, { env: e });
  const recs = readJsonl(path.join(e.SKILL_FLOW_LOG_DIR, 's1.decisions.jsonl'));
  const rec = recs.find((r) => r.check === 'R-06');
  assert.ok(rec);
  assert.equal(rec.reason, 'over-limit');
  assert.ok(!JSON.stringify(rec).includes('SECRET-BODY-1'));
});

test('腳本：閘門在邊界輸出 additionalContext，結束碼 0；沒超過上限時沒有輸出', () => {
  const run = (total) => {
    const logDir = tmp('log');
    // 定案留言要過 R-02（#671，要有依據段）與 S1-03、S1-04、S1-05（#665）：載入 grill-with-docs、使用者回覆、改過文件
    appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill: 'grilling', agent_id: null });
    appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill: 'grill-with-docs', agent_id: null });
    appendRecord(loadLogPath(logDir, 's1'), { type: 'activity', kind: 'user-reply', agent_id: null });
    appendRecord(loadLogPath(logDir, 's1'), { type: 'activity', kind: 'doc-edit', agent_id: null });
    return spawnSync('node', [GATE], {
      input: JSON.stringify(bash(comment('【定案】決定\n\n## 依據\n照 #600'), transcript(total))),
      encoding: 'utf8',
      env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir },
    });
  };
  const over = run(360000);
  assert.equal(over.status, 0);
  const out = JSON.parse(over.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /360000/);
  const under = run(1000);
  assert.equal(under.status, 0);
  assert.equal(under.stdout.trim(), '');
});
