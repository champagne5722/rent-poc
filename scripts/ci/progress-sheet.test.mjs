// 專案進度的計算（#677）：功能清單的格式、規格的進度、功能的狀態與送給試算表的 payload。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { MIN_ROWS, buildPayload, computeSheetRows, demoLine, featureStatus, issueFacts, parseFeatureList, specProgress } from '../progress-sheet.mjs';

const facts = (state, closed, total, direction = false) => ({ state, closed, total, direction });

test('功能清單的格式正確，每份規格有票號或 legacyProgress', () => {
  const list = parseFeatureList(fs.readFileSync(new URL('../../docs/agents/feature-list.json', import.meta.url), 'utf8'));
  assert.ok(list.features.length > 0);
  assert.throws(() => parseFeatureList('{"features":[{"id":"F1","goal":"","name":"","phase":"","note":"","specs":[{"name":"x","issue":null}]}]}'), /legacyProgress/);
});

test('規格的進度由票算出', () => {
  const spec = { issue: 1 };
  assert.equal(specProgress(facts('OPEN', 0, 0, true), spec), '方向已定');
  assert.equal(specProgress(facts('OPEN', 0, 0), spec), '規格中');
  assert.equal(specProgress(facts('OPEN', 0, 3), spec), '已拆票');
  assert.equal(specProgress(facts('CLOSED', 2, 3), spec), '實作中');
  assert.equal(specProgress(facts('CLOSED', 3, 3), spec), '已完成');
  assert.equal(specProgress(null, { issue: null, legacyProgress: '已完成' }), '已完成');
  assert.throws(() => specProgress(undefined, spec), /#1/);
});

test('方向票的判斷：wayfinder 標籤，或沒有子票而且不是規格', () => {
  const issue = (title, labels, total) => ({ state: 'OPEN', title, labels: { nodes: labels.map((name) => ({ name })) }, subIssuesSummary: { total, completed: 0 } });
  assert.equal(issueFacts(issue('x', ['wayfinder:map'], 5)).direction, true);
  assert.equal(issueFacts(issue('x', [], 0)).direction, true);
  assert.equal(issueFacts(issue('Spec：x', [], 0)).direction, false);
  assert.equal(issueFacts(issue('x', ['ready-for-agent'], 0)).direction, false);
});

test('功能的狀態由規格決定，暫緩的固定是 Backlog', () => {
  assert.equal(featureStatus({}, []), 'Backlog');
  assert.equal(featureStatus({}, ['已完成', '已完成']), 'Done');
  assert.equal(featureStatus({}, ['已完成', '規格中']), 'In progress');
  assert.equal(featureStatus({}, ['已拆票']), 'To do');
  assert.equal(featureStatus({ deferred: true }, ['已完成']), 'Backlog');
});

test('payload 有兩個分頁，列數補到固定值，多出的舊列由空白清掉', () => {
  const list = { features: [{ id: 'F1', goal: 'g', name: 'n', phase: 'Phase 1', note: '', specs: [{ name: 's', issue: 1 }] }] };
  const rows = computeSheetRows(list, { 1: facts('CLOSED', 1, 1) }, '2026-12-27');
  assert.deepEqual(rows.features, [['F1', 'g', 'n', 'Phase 1', 'Done', '', '2026-12-27']]);
  assert.equal(rows.specs[0][5], '已完成');
  const payload = buildPayload(rows);
  assert.deepEqual(payload.edits.map((e) => [e.sheet, e.rows.length]), [['功能', MIN_ROWS], ['規格', MIN_ROWS]]);
});

test('示範站版本那一行用台北時間', () => {
  assert.equal(demoLine('2026-12-26T18:05:00Z'), '示範站停在 2026-12-27 02:05 的版本');
  assert.throws(() => demoLine('x'), /格式錯誤/);
});
