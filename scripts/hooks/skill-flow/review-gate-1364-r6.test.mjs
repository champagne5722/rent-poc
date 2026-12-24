// #1364 小建議的測試：`checkMergeForm(command)` 判定是合併時，CI 檢查與 S2-06 直接跑，不看重切陳述之後的 detectCheckpoint。
// 例：`gh pr comment 5 --body-file r.md # it's reviewed` 換行 `gh pr merge 5 --auto --merge`。
// 註解裡的單引號讓 splitStatements 把後面的合併吞進留言陳述，重切之後看不到合併，CI 檢查與 S2-06 都不跑。
// 測試名稱開頭的 [In] 對應 PR 本文 Evidence 的判斷表。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkMergeForm } from './merge-form.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });

const REQUIRED = '{"data":{"repository":{"pullRequest":{"baseRef":{"branchProtectionRule":{"requiredStatusCheckContexts":["check"]}}}}}}';
const CI_FAIL = `[{"name":"test","bucket":"fail","state":"FAILURE"},{"name":"check","bucket":"pending","state":"QUEUED"}]`;
const CI_PASS = `[{"name":"check","bucket":"pass","state":"SUCCESS"}]`;

/** 在假 gh 之下執行閘門。cwd 有一個內容普通的 r.md（留言內文，沒有階段標記）。 */
function runGate(command, ghBody) {
  const bin = tmp('fakegh');
  const logDir = tmp('log');
  const cwd = tmp('cwd');
  fs.writeFileSync(path.join(cwd, 'r.md'), '一般說明\n');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
  const event = bash(command, { cwd });
  const r = spawnSync(process.execPath, [GATE], { input: JSON.stringify(event), encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir } });
  const decisions = path.join(logDir, 's1.decisions.jsonl');
  return { ...r, records: fs.existsSync(decisions) ? fs.readFileSync(decisions, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
}

const COMMENT_THEN_MERGE = "gh pr comment 5 --body-file r.md # it's reviewed\ngh pr merge 5 --auto --merge";

test('[I1] 註解有單引號、換行後合併：checkMergeForm 看得到合併（前提）', () => {
  const form = checkMergeForm(COMMENT_THEN_MERGE);
  assert.deepEqual([form.kind, form.selector, form.auto], ['merge', '5', true]);
});

test("[I2] CLI：`gh pr comment … # it's reviewed` 換行 `gh pr merge 5 --auto --merge`，CI 失敗時擋下（原本 CI 檢查不跑而放行）", () => {
  const ghBody = `case "$*" in *"pr checks 5"*) echo '${CI_FAIL}'; exit 1;; *"pr checks"*) echo '${CI_PASS}';; *) exit 1;; esac`;
  const r = runGate(COMMENT_THEN_MERGE, ghBody);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /CI 還沒全部通過/);
  const rec = r.records.find((x) => x.type === 'checkpoint' && x.checkpoint === 'merge');
  assert.deepEqual([rec?.reason, rec?.action], ['ci-incomplete', 'block']);
});

// CI 全部通過、PR 改到 ADR、本文沒有擴散清單：S2-06 必須擋下
const SPREAD_GH = [
  'case "$*" in',
  `  *"pr checks"*) echo '${CI_PASS}';;`,
  `  *graphql*) echo '${REQUIRED}';;`,
  `  *"pr view"*"--json number,body"*) echo '{"number":5,"body":"沒有清單"}';;`,
  `  *"/files"*) echo '[[{"filename":"docs/adr/0009-x.md","status":"modified"}]]';;`,
  `  *"issue list"*) echo '[]';;`,
  '  *) exit 1;;',
  'esac',
].join('\n');

test("[I3] CLI：註解有單引號、換行後合併，改到 ADR 而沒有擴散清單時 S2-06 擋下（原本 S2-06 不跑而放行）", () => {
  const r = runGate(COMMENT_THEN_MERGE, SPREAD_GH);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /擴散清單/);
});

test('[I4] CLI：沒有註解的同一組合併照舊被 S2-06 擋下（對照組）', () => {
  const r = runGate('gh pr comment 5 --body-file r.md\ngh pr merge 5 --auto --merge', SPREAD_GH);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /擴散清單/);
});

test('[I5] `gh -R o/r pr merge 5`（-R 在 pr 前面）：擋下，原因 merge-form-selector', () => {
  const form = checkMergeForm('gh -R o/r pr merge 5');
  assert.deepEqual([form.kind, form.reason], ['violation', 'merge-form-selector']);
  const r = runGate('gh -R o/r pr merge 5', 'exit 1');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /可以直接照抄/);
  assert.ok(r.records.some((x) => x.reason === 'merge-form-selector'), JSON.stringify(r.records));
});
