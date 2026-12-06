// #662 的測試：說明文件的詞彙表、檢查表與決定查核和驗收者的分別。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');

const TERMS = {
  證明: '使用者指定要看的東西，用來驗證一項工作有沒有做對。',
  檢查: '由程式執行、不通過就擋下的判斷。',
  出錯: '只指兩種：沒有正確使用該用的工具。做完沒有交對證明（沒交、過期、內容和使用者定過的決定不符）。',
  出錯紀錄: '每次出錯屬於哪一類、加了哪道檢查、同一類有沒有再發生。',
  證明登記表: '列出使用者要看的每一種證明，以及它從哪裡產生、什麼時候必須更新。',
  過期: '證明比它的來源舊。每一種證明的條件寫在證明登記表。',
  來源: '主控能當依據的地方。只有 GitHub 的票與規格、repo、暫存目錄的交接文件。',
  共用筆記: 'repo 外的資料夾。已停用，不是來源。',
  設計圖冊: '高層設計圖這項證明的成品。只放使用者說要放的定案的圖。',
  定案的圖: '使用者確認過、並登記了依據哪些決定的圖。分成放圖冊與不放圖冊兩種。',
  草案: '還沒經使用者確認的圖或畫面。掛在決策票上，不是成品。',
  選項圖: '提問時用來並列方案的圖。使用者回答後作廢。',
  決定查核: '規格或設計圖交給使用者之前，由一個看不到主控對話的代理，拿使用者定過的決定對照產出。',
  查核報告: '決定查核的產出。只有三類：漏了、多了、不符。它是證明登記表的一列。',
  'skill 機制線': '做這份規格與它的票的那些對話。它不是固定的一個對話。',
};

test('詞彙表有規格 #658 的 15 個詞，定義照規格', () => {
  assert.equal(Object.keys(TERMS).length, 15);
  for (const [term, def] of Object.entries(TERMS)) assert.ok(readme.includes(`| ${term} | ${def} |`), term);
});

test('檢查表的欄位是編號、條件、時間點、擋下什麼、限制', () => {
  assert.ok(readme.includes('| 編號 | 條件 | 時間點 | 擋下什麼 | 限制 |'));
});

test('說明文件寫明決定查核與驗收者的分別', () => {
  const part = readme.split('決定查核與驗收者不同')[1]?.split('\n## ')[0] ?? '';
  assert.match(part, /驗收者看 skill/);
  assert.match(part, /決定查核看使用者的決定/);
});

test('說明文件寫明新檢查怎麼接上：登記、函式、紀錄欄位', () => {
  for (const s of ['`checks`', '`runCheck`', '`check-lib.mjs`', '`log-only`', '`check:<編號>`', 'github-unavailable', 'check-timeout']) assert.ok(readme.includes(s), s);
});
