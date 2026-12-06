// #626 的測試：環境文件與流程的說明存在、內容齊全、不含不能公開的值，AGENTS.md 指得到。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const exists = (p) => fs.existsSync(path.join(root, p));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const ENV = 'docs/agents/environment.md';
const FLOW = 'docs/agents/workflow.md';
const IMPL = 'docs/agents/implementing.md';
const CACHE = '${XDG_CACHE_HOME:-$HOME/.cache}/rent-poc';

const agents = read('AGENTS.md');

// 文件的二級標題清單
const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
// 取某個二級標題到下一個二級標題之間的內容
const section = (text, title) => {
  const parts = text.split(/^## /m).slice(1);
  const hit = parts.find((p) => p.split('\n')[0].trim() === title);
  return hit ? hit.split('\n').slice(1).join('\n') : '';
};

test('AGENTS.md 指到的新文件都存在', () => {
  for (const p of [ENV, FLOW]) {
    assert.ok(agents.includes(p), `AGENTS.md 沒有指到 ${p}`);
    assert.ok(exists(p), `${p} 不存在`);
  }
});

test('環境文件有六類環境事實的標題', () => {
  const hs = headings(read(ENV));
  for (const t of ['開發環境', 'demo', '圖的匯出環境', '點點簽 webhook 的本機通道', '停共用的 PostgreSQL 容器之前', '派工單要填的值']) {
    assert.ok(hs.includes(t), `缺少「${t}」`);
  }
});

test('環境文件與實作環境文件都寫出 node_modules 快取目錄的位置，且不在共用筆記內', () => {
  for (const p of [ENV, IMPL]) {
    assert.ok(read(p).includes(CACHE), `${p} 沒有寫出快取目錄 ${CACHE}`);
  }
  assert.ok(!/rent-poc-notes/.test(read(IMPL)));
  assert.ok(!/rent-poc-notes/.test(read(ENV)));
});

test('環境文件：demo 只寫服務名稱與查網址的方法', () => {
  const demo = section(read(ENV), 'demo');
  assert.ok(demo.includes('rent-poc-demo'));
  assert.ok(demo.includes('gcloud run services describe'));
});

test('環境文件：已寫在其他文件的事實只放指標', () => {
  const pg = section(read(ENV), '停共用的 PostgreSQL 容器之前');
  assert.ok(pg.includes('rentpoc-pg-verify'));
  assert.ok(pg.includes('docs/agents/implementing.md'));
  const hook = section(read(ENV), '點點簽 webhook 的本機通道');
  assert.ok(hook.includes('docs/dottedsign-integration.md'));
  const diagram = section(read(ENV), '圖的匯出環境');
  assert.ok(diagram.includes('docs/agents/manual-diagrams.md'));
});

test('流程的說明有各件事的標題', () => {
  const hs = headings(read(FLOW));
  for (const t of ['使用者得下的指令', '看不懂與釐清', '回報的規則', '畫圖的流程', '兩個省花費的做法', '提問的用語', '舊票與舊對話紀錄的讀法']) {
    assert.ok(hs.includes(t), `缺少「${t}」`);
  }
});

test('流程的說明：指令表的對話指令都放在 text 區塊', () => {
  const table = section(read(FLOW), '使用者得下的指令');
  // 圍欄成對出現：奇數個是開頭，偶數個是結尾
  const fences = [...table.matchAll(/^```(\w*)$/gm)].map((m) => m[1]);
  const blocks = fences.filter((_, i) => i % 2 === 0);
  assert.equal(fences.length % 2, 0, '圍欄沒有成對');
  assert.ok(blocks.length > 0, '指令表沒有程式碼區塊');
  for (const b of blocks) assert.equal(b, 'text');
  for (const cmd of ['/ask-matt', '/grill-with-docs', '/wayfinder', '/to-spec', '/to-tickets', '/implement', '/retro']) {
    assert.ok(table.includes(cmd), `指令表缺少 ${cmd}`);
  }
});

test('流程的說明：畫圖的流程含判斷表、三種答案、兩句固定的話', () => {
  const s = section(read(FLOW), '畫圖的流程');
  for (const a of ['不畫', '畫，不放圖冊', '畫，放圖冊']) assert.ok(s.includes(a), a);
  assert.ok(s.includes('文字說不清楚嗎'));
  assert.ok(s.includes('內容長期有效嗎'));
  assert.ok(s.includes('圖畫好後不再問第二次'));
  assert.ok(s.includes('使用者看到圖之後仍能改答案'));
});

test('流程的說明：兩個省花費的做法、提問的用語、舊票的讀法', () => {
  const flow = read(FLOW);
  const save = section(flow, '兩個省花費的做法');
  assert.ok(save.includes('SendMessage') || save.includes('接續同一個子代理'));
  assert.ok(save.includes('直接改來源檔'));
  assert.ok(section(flow, '提問的用語').includes('好處與壞處'));
  const old = section(flow, '舊票與舊對話紀錄的讀法');
  assert.ok(old.includes('Linear'));
  assert.ok(old.includes('retro'));
  assert.ok(old.includes('不能當成現行的決定'));
});

test('兩份文件不含網址、email、token、家目錄路徑與 emoji', () => {
  for (const p of [ENV, FLOW]) {
    const t = read(p);
    assert.ok(!/https?:\/\//.test(t), `${p} 含網址`);
    assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(t), `${p} 含 email`);
    assert.ok(!/ngrok-free|run\.app|\bsk-[A-Za-z0-9]|ghp_|secret=|token=/i.test(t), `${p} 含不能公開的值`);
    assert.ok(!/\/Users\//.test(t), `${p} 含家目錄路徑`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(t), `${p} 含 emoji`);
  }
});

test('兩份文件的用詞：禁用「不得」，「應」只用在合約條文', () => {
  for (const p of [ENV, FLOW]) {
    const t = read(p);
    assert.ok(!t.includes('不得'), `${p} 含「不得」`);
    assert.ok(!/(?<!對)應/.test(t), `${p} 含「應」`);
  }
});
