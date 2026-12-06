// 整合分支 spec-658 的審查修正（第 5 到 14 條）的測試。第 4 條在 gh-lib.test.mjs。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR），不寫進 repo。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findOperations, findOperationsOrWhole } from './command-ops.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');
const REAL_MAP = JSON.parse(read('skill-map.json'));

// ---------- 第 5 條：findOperations 的備案只有一份 ----------
test('第 5 條：findOperations 丟錯時退回整串比對，只回傳一個操作', () => {
  let calls = 0;
  const classify = (t) => {
    calls += 1;
    if (calls === 1) throw new Error('切不開');
    return t.includes('gh issue close') ? 'close' : null;
  };
  const ops = findOperationsOrWhole('gh issue close 5', classify, { cwd: '/tmp' });
  assert.equal(ops.length, 1);
  assert.deepEqual({ kind: ops[0].kind, text: ops[0].text, heredoc: ops[0].heredoc, cwd: ops[0].cwd }, { kind: 'close', text: 'gh issue close 5', heredoc: null, cwd: '/tmp' });
  assert.equal(findOperationsOrWhole('echo hi', () => null, { cwd: '/tmp' }).length, 0);
  // 沒丟錯時和 findOperations 一樣
  const same = findOperationsOrWhole('cd /tmp && gh issue close 5', (t) => (t.startsWith('gh issue close') ? 'close' : null), { cwd: '/' });
  assert.deepEqual(same.map((o) => [o.kind, o.cwd]), findOperations('cd /tmp && gh issue close 5', (t) => (t.startsWith('gh issue close') ? 'close' : null), { cwd: '/' }).map((o) => [o.kind, o.cwd]));
});

test('第 5 條：備案的寫法只出現在 command-ops.mjs', () => {
  const offenders = fs
    .readdirSync(here)
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'command-ops.mjs')
    .filter((f) => /heredoc: null, cwd(?::[^,}]+)?, written: new Map\(\)/.test(read(f)));
  assert.deepEqual(offenders, []);
});
