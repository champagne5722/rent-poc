// #632 的測試：證明登記表有五列與六個欄位，生效的三列指到存在的文件，進度表的說明已搬進 repo。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const exists = (p) => fs.existsSync(path.join(root, p));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const REG = 'docs/agents/proof-registry.md';
const PM = 'docs/agents/pm-dashboard.md';
// 共用筆記的資料夾名稱用片段組出來，這個檔不含完整名稱（#635 的守門測試）。
const NOTES_FOLDER = ['rent', 'poc', 'notes'].join('-');

const COLUMNS = [
  '使用者要看的證明',
  '從哪裡產生',
  '什麼時候必須更新',
  '怎樣算過期',
  '成品的位置',
  '更新步驟的位置',
];
const ROWS = ['專案進度', '高層設計圖', '產品 demo', '出錯紀錄', '查核報告'];

const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
const section = (text, title) => {
  const parts = text.split(/^## /m).slice(1);
  const hit = parts.find((p) => p.split('\n')[0].trim() === title);
  return hit ? hit.split('\n').slice(1).join('\n') : '';
};

// 把第一張表拆成「表頭」與「資料列」，儲存格已去掉前後空白
const parseTable = (text) => {
  const lines = text.split('\n').filter((l) => l.trim().startsWith('|'));
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const [head, , ...body] = lines;
  return { head: cells(head), rows: body.map(cells) };
};

const agents = read('AGENTS.md');

test('AGENTS.md 指到證明登記表與進度表的說明，兩份文件都存在', () => {
  for (const p of [REG, PM]) {
    assert.ok(agents.includes(p), `AGENTS.md 沒有指到 ${p}`);
    assert.ok(exists(p), `${p} 不存在`);
  }
});

test('登記表最上方寫明：由使用者核准才能改，主控不得自己刪掉任何一列', () => {
  const top = read(REG).split('\n').slice(0, 12).join('\n');
  assert.ok(top.includes('登記表由使用者核准才能改'), '最上方沒有寫「使用者核准」');
  assert.ok(top.includes('主控不得自己刪掉任何一列'), '最上方沒有寫刪列的規則');
});

test('登記表有六個欄位，欄位名稱與順序照定案', () => {
  const { head } = parseTable(read(REG));
  assert.deepEqual(head, COLUMNS);
});

test('登記表有五列，列的順序照定案，每列有六格', () => {
  const { rows } = parseTable(read(REG));
  assert.equal(rows.length, 5);
  ROWS.forEach((name, i) => assert.ok(rows[i][0].startsWith(name), `第 ${i + 1} 列不是「${name}」`));
  for (const r of rows) assert.equal(r.length, 6, `「${r[0]}」不是六格`);
});

test('前三列的定案文字照 #604 原樣', () => {
  const { rows } = parseTable(read(REG));
  const [progress, atlas, demo] = rows;
  assert.equal(progress[0], '專案進度，含「做到哪」（階段、狀態、規格的進度）');
  assert.deepEqual(progress.slice(1, 4), ['工作票與地圖', '產品相關的票或 PR 一改。產品相關是指規格票、規格票的子票、改到後台程式的 PR。判斷不出來時當成產品相關。', '和票的狀態對不上']);
  assert.deepEqual(atlas.slice(0, 4), ['高層設計圖', '決策紀錄加圖的來源檔', '圖依據的決定一改', '圖比它依據的決定舊']);
  assert.deepEqual(demo.slice(0, 4), ['產品 demo', '程式碼', '儀表板上一項功能變成 Done 時', 'Done 的功能在 demo 上看不到']);
});

test('第四列與第五列照 #605、#609 的定案文字', () => {
  const { rows } = parseTable(read(REG));
  const [, , , errors, review] = rows;
  assert.equal(errors[0], '出錯紀錄');
  assert.ok(errors[4].includes('docs/agents/error-log.md'));
  assert.equal(review[0], '查核報告');
  assert.ok(review[1].includes('決定查核'));
  assert.ok(review[2].includes('規格或設計圖交給使用者之前，產出改過就重查'));
  assert.ok(review[3].includes('產出在查核之後改過'));
});

test('生效的三列：更新步驟的位置指到存在的文件', () => {
  const { rows } = parseTable(read(REG));
  const expected = [PM, 'docs/design-atlas/README.md', 'docs/deployment.md'];
  rows.slice(0, 3).forEach((r, i) => {
    const m = r[5].match(/`([^`]+\.md)`/);
    assert.ok(m, `「${r[0]}」的更新步驟沒有指到文件`);
    assert.equal(m[1], expected[i]);
    assert.ok(exists(m[1]), `${m[1]} 不存在`);
  });
});

test('後兩列已生效（#688）：表下方的說明寫明五列都已生效，更新步驟的位置指到文件', () => {
  const text = read(REG);
  const { rows } = parseTable(text);
  const below = text.slice(text.lastIndexOf('\n|'));
  assert.ok(/五列都已生效/.test(below), '表下方沒有寫「五列都已生效」');
  for (const r of rows.slice(3)) assert.ok(/\.md/.test(r[5]), `「${r[0]}」沒有指到文件`);
});

test('成品的位置寫名稱與查法', () => {
  const { rows } = parseTable(read(REG));
  assert.ok(rows[0][4].includes('rent-poc 專案管理'));
  assert.ok(rows[0][4].includes('rent-poc 專案進度'));
  assert.ok(rows[1][4].includes('rent-poc 設計圖冊'));
  assert.ok(rows[2][4].includes('rent-poc-demo'));
  assert.ok(rows[2][4].includes('docs/agents/environment.md'));
});

test('進度表的說明有成品、資料的方向、更新步驟、自我檢查，並寫明兩個分頁已停用', () => {
  const text = read(PM);
  const hs = headings(text);
  for (const t of ['成品', '資料的方向', '更新步驟', '寫入後的自我檢查', '已停用的分頁']) {
    assert.ok(hs.includes(t), `缺少「${t}」`);
  }
  const off = section(text, '已停用的分頁');
  assert.ok(off.includes('在途') && off.includes('已結束'));
  assert.ok(off.includes('已停用'));
  assert.ok(off.includes('主控不讀也不寫'));
  assert.ok(section(text, '資料的方向').includes('票'));
  assert.ok(section(text, '成品').includes('rent-poc 專案管理'));
});

test('進度表的說明沒有搬「在途」「已結束」的寫法與「開場先讀分頁」的讀法', () => {
  const text = read(PM);
  // 這兩個分頁名稱只能出現在「已停用的分頁」一節
  const rest = text.replace(`## 已停用的分頁${section(text, '已停用的分頁') ? '\n' + section(text, '已停用的分頁') : ''}`, '');
  assert.ok(!rest.includes('在途'), '停用說明以外的地方出現「在途」');
  assert.ok(!rest.includes('已結束'), '停用說明以外的地方出現「已結束」');
  assert.ok(!text.includes('開場先讀'));
  assert.ok(!text.includes('readCells'));
});

test('兩份文件不含網址、識別碼、email、token、家目錄路徑與 emoji', () => {
  for (const p of [REG, PM]) {
    const t = read(p);
    assert.ok(!/https?:\/\//.test(t), `${p} 含網址`);
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(t), `${p} 含 UUID`);
    assert.ok(!/\b[0-9a-f]{12}\b/.test(t), `${p} 含長識別碼`);
    assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(t), `${p} 含 email`);
    assert.ok(!/ngrok-free|run\.app|\bsk-[A-Za-z0-9]|ghp_|secret=|token=/i.test(t), `${p} 含不能公開的值`);
    assert.ok(!/\/Users\//.test(t), `${p} 含家目錄路徑`);
    assert.ok(!t.includes(NOTES_FOLDER), `${p} 指到共用筆記`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(t), `${p} 含 emoji`);
  }
});

test('兩份文件的用詞：「應」只用在合約條文', () => {
  for (const p of [REG, PM]) {
    const t = read(p);
    assert.ok(!/(?<!對)應/.test(t), `${p} 含「應」`);
  }
});
