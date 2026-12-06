// #658：to-tickets 工人的回報用範圍或多行「產出物：」時，完成檢查必須認得票號。
// 起因：報告寫「產出物：#658」與「#659 到 #690」，完成檢查只取第一行「產出物：」，扣掉來源後沒有編號，兩次擋下。
// 縫：extractIssueNumbers（取編號）與 checkCompletion（含 to-tickets 的產出物檢查）。讀 GitHub 的函式用假的。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkCompletion, extractIssueNumbers } from './completion-checks.mjs';
import { MESSAGE_MAX } from './lib.mjs';

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('#658 範圍「#659 到 #690」展開成每個編號', () => {
  assert.deepEqual(extractIssueNumbers('產出物：#659 到 #690', 658), range(659, 690));
  assert.deepEqual(extractIssueNumbers('產出物：#659～#661、#665', 658), [659, 660, 661, 665]);
  assert.deepEqual(extractIssueNumbers('產出物：#659-690', 658), range(659, 690));
});

test('#658 第一行只寫來源、範圍只在內文時，不取內文的編號', () => {
  const report = '產出物：#658\n\n規格 #658 已拆成 32 張子票，編號 #659 到 #690。';
  assert.deepEqual(extractIssueNumbers(report, 658), []);
});

test('#658 多行「產出物：」都算，不只第一行', () => {
  const report = '產出物：#658\n產出物：#659、#660、#661';
  assert.deepEqual(extractIssueNumbers(report, 658), [659, 660, 661]);
});

test('#658 沒有任何票號時仍是空的；反向與過大的範圍不展開', () => {
  assert.deepEqual(extractIssueNumbers('產出物：沒有\n拆完了', 658), []);
  assert.deepEqual(extractIssueNumbers('產出物：#700 到 #690', 658), [690, 700]);
  assert.deepEqual(extractIssueNumbers('產出物：#1 到 #9999', 658), [1, 9999]);
});

test('#658 to-tickets：產出物行寫範圍或多行時放行，只有來源或沒有票號時擋下', async () => {
  const issues = new Map(
    range(659, 662).map((n) => [n, { number: n, body: '', state: 'OPEN', labels: [], parent: 658, blockedBy: n === 659 ? [] : [n - 1], blocking: n === 662 ? [] : [n + 1] }]),
  );
  const fetchIssue = async (_r, n) => issues.get(n) ?? null;
  const ok = await checkCompletion({ skill: 'to-tickets', report: '產出物：#659 到 #662', source: 658, fetchIssue });
  assert.deepEqual(ok, { ok: true, missing: [] });
  const bodyOnly = await checkCompletion({ skill: 'to-tickets', report: '產出物：#658\n子票編號 #659 到 #662', source: 658, fetchIssue });
  assert.equal(bodyOnly.ok, false);
  assert.match(bodyOnly.missing[0], /只有來源票 #658/);
  assert.match(bodyOnly.missing[0], /產出物：#659 到 #690/);
  assert.ok(bodyOnly.missing[0].length <= MESSAGE_MAX);
  const second = await checkCompletion({ skill: 'to-tickets', report: '產出物：#658\n產出物：#659、#660、#661、#662', source: 658, fetchIssue });
  assert.deepEqual(second, { ok: true, missing: [] });
  const none = await checkCompletion({ skill: 'to-tickets', report: '產出物：#658\n拆好了', source: 658, fetchIssue });
  assert.equal(none.ok, false);
  assert.match(none.missing[0], /只有來源票 #658/);
});
