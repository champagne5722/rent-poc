// #627 的測試：設計圖冊搬進 repo 後的目錄、檔案與指標。規格是 #625。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyFiles } from './protected-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));
const ATLAS = 'docs/design-atlas/README.md';

const VALID = ['D-01', 'D-02', 'D-03', 'D-07', 'D-08', 'D-09', 'D-10', 'D-11', 'D-12', 'D-14', 'D-15', 'D-16', 'D-17', 'D-18', 'D-19', 'D-20', 'D-21', 'D-22', 'D-23', 'D-24', 'D-25', 'D-26'];
const VOID = ['D-04', 'D-05', 'D-06', 'D-13'];
const COLUMNS = ['編號', '分類', '標題', '狀態', '來源檔', '依據'];

/** 目錄表的每一列：以欄位名稱取值。 */
function catalogRows() {
  const text = read(ATLAS);
  const section = text.split('\n## 目錄\n')[1]?.split('\n## ')[0] ?? '';
  const lines = section.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(lines.length > 2, '目錄必須有表格');
  const cells = (l) => l.split('|').slice(1, -1).map((c) => c.trim());
  const head = cells(lines[0]);
  const idx = COLUMNS.map((c) => head.findIndex((h) => h.startsWith(c)));
  for (const [i, c] of COLUMNS.entries()) assert.ok(idx[i] >= 0, `目錄缺欄位 ${c}`);
  return lines.slice(2).map((l) => {
    const cs = cells(l);
    return Object.fromEntries(COLUMNS.map((c, i) => [c, cs[idx[i]] ?? '']));
  });
}

test('圖冊的說明檔、頁面來源檔存在，且和決策紀錄資料夾並列', () => {
  assert.ok(exists(ATLAS));
  assert.ok(exists('docs/design-atlas/index.html'));
  assert.ok(exists('docs/adr'));
});

test('說明檔有規則、目錄、更新紀錄與發佈步驟', () => {
  const t = read(ATLAS);
  for (const h of ['## 規則', '## 目錄', '## 更新紀錄', '## 發佈步驟']) assert.ok(t.includes(`\n${h}\n`), h);
});

test(`目錄有 ${VALID.length} 張有效的圖，作廢編號不在目錄`, () => {
  const ids = catalogRows().map((r) => r['編號']);
  assert.deepEqual([...ids].sort(), [...VALID].sort());
});

test('目錄每一列的編號、分類、標題、狀態與依據都不是空的', () => {
  for (const r of catalogRows()) {
    for (const c of ['編號', '分類', '標題', '狀態', '依據']) assert.ok(r[c] && r[c] !== '-', `${r['編號']} 的 ${c} 是空的`);
    assert.match(r['狀態'], /^定案 \d{4}-\d{2}-\d{2}$/, `${r['編號']} 的狀態`);
  }
});

test('來源檔的位置已填的列，來源檔與匯出檔都存在', () => {
  const rows = catalogRows();
  const filled = rows.filter((r) => /`[^`]+`/.test(r['來源檔']));
  assert.deepEqual(filled.map((r) => r['編號']).sort(), [...VALID].sort());
  for (const r of filled) {
    const base = r['來源檔'].match(/`([^`]+)`/)[1];
    for (const ext of ['html', 'svg', 'png']) assert.ok(exists(`${base}.${ext}`), `${r['編號']} 缺 ${base}.${ext}`);
  }
});

test('目錄的每個編號，頁面都有目錄連結、圖區塊與圖片三處', () => {
  const page = read('docs/design-atlas/index.html');
  for (const r of catalogRows()) {
    const id = r['編號'].toLowerCase();
    assert.ok(page.includes(`href="#${id}"`), `${r['編號']} 缺目錄連結`);
    assert.ok(page.includes(`id="${id}"`), `${r['編號']} 缺圖區塊`);
    assert.ok(page.includes(`img/${id}.png`), `${r['編號']} 缺圖片`);
  }
});

test('頁面目錄的每一列，在它分類（需求或工作流程）的那張目錄表裡', () => {
  const page = read('docs/design-atlas/index.html');
  // 標題帶 id，左側導覽與右側目錄讀它（長報告版型，#869）
  const toc = page.split(/<h2 id="toc">目錄<\/h2>/)[1]?.split(/<h2[ >]/)[0] ?? '';
  const tables = toc.split('<p class="grp">').slice(1);
  assert.equal(tables.length, 2, '目錄必須有兩張表');
  const byCat = { 需求: tables[0], 工作流程: tables[1] };
  assert.ok(tables[0].startsWith('需求') && tables[1].startsWith('工作流程'));
  for (const r of catalogRows()) {
    assert.ok(byCat[r['分類']], `${r['編號']} 的分類 ${r['分類']} 不認得`);
    const id = r['編號'].toLowerCase();
    assert.ok(byCat[r['分類']].includes(`href="#${id}"`), `${r['編號']} 不在「${r['分類']}」的目錄表`);
  }
});

test('D-07 到 D-10 的來源檔位置已填（#633 重畫稿），狀態仍是定案', () => {
  for (const r of catalogRows().filter((x) => ['D-07', 'D-08', 'D-09', 'D-10'].includes(x['編號']))) {
    assert.ok(/`docs\/design-atlas\/diagrams\/[^`]+`/.test(r['來源檔']), r['編號']);
    assert.ok(r['狀態'].startsWith('定案'), r['編號']);
  }
});

test('更新紀錄保留作廢編號，重畫待確認寫在更新紀錄', () => {
  const log = read(ATLAS).split('\n## 更新紀錄\n')[1]?.split('\n## ')[0] ?? '';
  for (const v of VOID) assert.ok(log.includes(v), v);
  assert.ok(log.includes('重畫待確認'));
});

test('規則改了三處：只剩定案、放不放由使用者決定、基準圖在 repo 內', () => {
  const rules = read(ATLAS).split('\n## 規則\n')[1]?.split('\n## ')[0] ?? '';
  assert.ok(rules.includes('草案不放圖冊'));
  assert.ok(rules.includes('放不放圖冊，由使用者決定'));
  assert.ok(rules.includes('docs/design-atlas/diagrams/design-1-cases-by-situation.html'));
  assert.ok(!rules.includes('rent-poc-notes'));
});

test('說明檔與頁面來源檔不指到 repo 外，也不含網址與識別碼', () => {
  for (const p of [ATLAS, 'docs/design-atlas/index.html']) {
    const t = read(p);
    assert.ok(!t.includes('rent-poc-notes'), `${p} 指到 repo 外`);
    assert.ok(!/claude\.ai\/artifact/.test(t), `${p} 有頁面網址`);
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(t), `${p} 有識別碼`);
  }
});

test('說明檔寫出成品的名稱與查到它的方法，以及兩個固定位置的用法', () => {
  const t = read(ATLAS);
  assert.ok(t.includes('rent-poc 設計圖冊'));
  assert.ok(t.includes('list_artifacts'));
  assert.ok(t.includes('docs/diagrams/drafts/<票號>/'));
  assert.ok(t.includes('docs/diagrams/decided/<票號>/'));
});

test('#622 的定案圖在不放圖冊的位置，圖上標出日期與「不放圖冊，之後不更新」', () => {
  for (const ext of ['html', 'svg', 'png']) assert.ok(exists(`docs/diagrams/decided/622/spec-handoff.${ext}`), ext);
  for (const ext of ['html', 'svg']) {
    const t = read(`docs/diagrams/decided/622/spec-handoff.${ext}`);
    assert.ok(t.includes('不放圖冊，之後不更新'), ext);
    assert.ok(t.includes('2026-12-06'), ext);
  }
});

test('草案圖與不放圖冊的定案的圖，兩個位置都有說明', () => {
  assert.ok(exists('docs/diagrams/drafts/README.md'));
  assert.ok(exists('docs/diagrams/decided/README.md'));
});

test('對照表的圖的來源檔與匯出檔樣式含三個新位置', () => {
  const map = JSON.parse(read('scripts/hooks/skill-flow/skill-map.json'));
  const files = [
    'docs/design-atlas/README.md',
    'docs/design-atlas/index.html',
    'docs/design-atlas/diagrams/design-1-cases-by-situation.html',
    'docs/design-atlas/diagrams/design-1-cases-by-situation.svg',
    'docs/design-atlas/diagrams/design-1-cases-by-situation.png',
    'docs/diagrams/drafts/700/x.html',
    'docs/diagrams/drafts/700/x.svg',
    'docs/diagrams/drafts/700/x.png',
    'docs/diagrams/decided/622/spec-handoff.html',
    'docs/diagrams/decided/622/spec-handoff.svg',
    'docs/diagrams/decided/622/spec-handoff.png',
  ];
  const hit = classifyFiles(files, map);
  assert.equal(hit.length, files.length);
  for (const h of hit) assert.equal(h.owner, 'diagram-design', h.file);
});

test('AGENTS.md 指到圖冊說明檔', () => {
  assert.ok(read('AGENTS.md').includes(ATLAS));
});

test('操作手冊畫圖文件的圖的規格放在 PR 說明或票上，不指到 repo 外', () => {
  const t = read('docs/agents/manual-diagrams.md');
  assert.ok(!t.includes('rent-poc-notes'));
  const row = t.split('\n').find((l) => l.startsWith('| 圖的規格'));
  assert.ok(row?.includes('PR 說明或票上'));
});

test('搬進來的檔沒有密碼、金鑰、token 與 email', () => {
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  for (const f of ['docs/design-atlas', 'docs/diagrams'].flatMap(walk).filter((x) => /\.(html|svg|md)$/.test(x))) {
    const t = read(f);
    assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(t), `${f} 有 email`);
    assert.ok(!/(sk-[A-Za-z0-9]{10,}|password\s*[:=]|api[_-]?key\s*[:=]|Bearer\s+\w{10,})/i.test(t), `${f} 有密碼或金鑰`);
    assert.ok(!t.includes('/Users/'), `${f} 有本機路徑`);
  }
});
