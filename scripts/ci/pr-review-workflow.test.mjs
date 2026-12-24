// pr-review.yml 的結構測試（#1364）：自動審查只在「準備合併」的標籤加上時執行，沒審查時檢查清單顯示略過。
// 不解析 YAML，用文字比對鎖住關鍵設定。執行：node --test scripts/ci/pr-review-workflow.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const yml = readFileSync(new URL('../../.github/workflows/pr-review.yml', import.meta.url), 'utf8');
const lines = yml.split('\n').filter((l) => !/^\s*#/.test(l));
const code = lines.join('\n');

/** 取一個頂層 job 的文字（job 名稱縮排 2 格）。 */
function job(name) {
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(start >= 0, `找不到 job ${name}`);
  const end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

test('觸發：pull_request 含 labeled，標籤名稱固定是 ready-to-merge；不用 auto_merge_enabled（會和合併閘門互相等待）', () => {
  assert.match(code, /pull_request:\n\s+types: \[[^\]]*\blabeled\b[^\]]*\]/);
  assert.doesNotMatch(code, /auto_merge_enabled/);
  assert.doesNotMatch(code, /pull_request_target/);
});

test('審查只在加上 ready-to-merge 標籤時執行：推送、開啟、重新開啟都不審', () => {
  const review = job('review');
  assert.match(review, /github\.event\.action == 'labeled'/);
  assert.match(review, /github\.event\.label\.name == 'ready-to-merge'/);
  assert.match(review, /head\.repo\.full_name == github\.repository/, 'fork 不審');
  assert.match(review, /skip-ai-review/, '標籤 skip-ai-review 仍略過');
  assert.doesNotMatch(review, /synchronize/);
});

test('review 工作輸出「有沒有審」，來自審查步驟的輸出', () => {
  const review = job('review');
  assert.match(review, /outputs:\n\s+reviewed: \$\{\{ steps\.review\.outputs\.reviewed \}\}/);
  assert.match(review, /- name: 審查\n\s+id: review/);
});

test('ai-review 項目只在審過時執行：沒審時顯示略過，審過時顯示通過，不會變紅', () => {
  const done = job('ai-review');
  assert.match(done, /name: ai-review/);
  assert.match(done, /needs: review/);
  assert.match(done, /if: needs\.review\.outputs\.reviewed == 'true'/);
  assert.doesNotMatch(done, /always\(\)|failure\(\)/, '不得在 review 失敗時改成執行');
  assert.doesNotMatch(done, /exit 1/);
});

test('review 工作的名稱不再叫 ai-review，避免清單上同名兩項', () => {
  assert.doesNotMatch(job('review'), /name: ai-review\s*$/m);
});

test('同一張 PR 的審查不被推送事件的空跑取消', () => {
  assert.match(code, /group: pr-review-\$\{\{[^}]*\}\}-\$\{\{[^}]*labeled[^}]*\}\}/);
});

test('權限、金鑰檢查與安全設定不變', () => {
  assert.match(code, /permissions:\n\s+contents: read\n\s+pull-requests: write/);
  assert.match(code, /HAS_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY != '' \}\}/);
  assert.match(code, /continue-on-error: true/);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /node scripts\/ci\/pr-review\.mjs/);
});
