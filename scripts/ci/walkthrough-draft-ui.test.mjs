// 走查的草稿續編頁操作（e2e/walkthrough/draft-ui.ts）的靜態檢查（#1278）。不啟動瀏覽器，只讀原始碼文字。
// 為什麼要檢查：CI run 51051238079 的四種業務停在 recordReviewDate。日期欄是 type="date"，Tab 只在年月日三段之間移動，欄位沒有失焦，所以不會記錄。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const source = await readFile(new URL('e2e/walkthrough/draft-ui.ts', root), 'utf8');

/** 取出 export async function recordReviewDate 的函式本體（到下一個 export 為止）。 */
function body() {
  const start = source.indexOf('export async function recordReviewDate');
  assert.ok(start >= 0, '找不到 recordReviewDate');
  const end = source.indexOf('\nexport ', start + 10);
  return source.slice(start, end);
}

test('recordReviewDate：用 Enter 記錄，不用 Tab（日期欄的 Tab 只在年月日之間移動，不會失焦）', () => {
  const text = body();
  assert.match(text, /press\('Enter'\)/);
  assert.doesNotMatch(text, /press\('Tab'\)/);
});

test('recordReviewDate：只走畫面，不呼叫 API，也不用 evaluate 直接觸發事件', () => {
  const text = body();
  assert.doesNotMatch(text, /\.request\b|fetch\(|evaluate|dispatchEvent/);
});

test('recordReviewDate：確認這次填的日期真的顯示在欄位下方的「交付日」，不只靠「已記錄。」（上一次留下的訊息不會因交付日被清空而消失）', () => {
  const text = body();
  assert.match(text, /formatFullDate\(date\)/);
  assert.match(text, /locator\('dd'\)/);
  assert.match(text, /已記錄。/);
});

test('交付日被清空的驗證沒有替代分支：走查不得先看有沒有清空再改走別的做法', async () => {
  const walk = await readFile(new URL('e2e/walkthrough/five-businesses.walk.ts', root), 'utf8');
  assert.doesNotMatch(walk, /cleared\.isVisible|改用修改租期迄日/);
  assert.match(walk, /shotId: 'review-cleared-after-assign'/);
  assert.match(walk, /shotId: 'review-cleared-after-edit'/);
  assert.match(walk, /shotId: 'review-old-date-blocked'/);
  // 清空與重填、填回舊日期被擋下都在包租；委託租賃內容填完才記錄，不再改內容重填
  const mandate = walk.slice(walk.indexOf("test('委託租賃'"));
  assert.doesNotMatch(mandate, /review-cleared-after-edit|expectReviewCleared|expectOldReviewDateBlocked/);
  assert.ok(mandate.indexOf('placeSignatureBoxes') < mandate.indexOf('recordReviewDate'), '委託租賃：內容與簽名框填完才記錄交付日');
  const master = walk.slice(walk.indexOf("test('包租'"), walk.indexOf("test('轉租'"));
  assert.match(master, /expectOldReviewDateBlocked/);
  assert.match(source, /export async function expectReviewCleared[\s\S]*toHaveValue\(''\)/);
  assert.match(source, /export async function expectOldReviewDateBlocked[\s\S]*最早能填[\s\S]*toHaveCount\(0\)/);
});
