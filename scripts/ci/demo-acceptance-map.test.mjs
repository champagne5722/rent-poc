// 部署後驗收的「找租屋頁：公開租屋都標在地圖上」（#1303）：判定規則與流程。
// 判定規則每一條各有一個反例；流程用假頁面。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEMO_DESCRIPTION, judgeMapCoverage, listingIdOf, mapCoverageFlow, parseMissingNote, pinTotalOf } from './demo-acceptance-map.mjs';

const demo = (id, located = true) => ({ id, description: `${DEMO_DESCRIPTION}照片是 Pexels 的室內實景照片，不是這間租屋本身。`, approx_lat: located ? 25.03 : null, approx_lng: located ? 121.56 : null });
const mine = (id, located = true) => ({ id, description: '自己寫的說明', approx_lat: located ? 25.03 : null, approx_lng: located ? 121.56 : null });
const idsOf = (rows) => rows.map((r) => r.id);

// ---- 判定規則 ----
test('judgeMapCoverage：5 筆示範刊登都有位置，地圖標了 5 間，通過', () => {
  const listings = ['A', 'B', 'C', 'D', 'E'].map((id) => demo(id));
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 0, pinTotal: 5 });
  assert.deepEqual(result.problems, []);
});

test('judgeMapCoverage 反例：示範組織的刊登沒標位置時失敗，並寫出幾間', () => {
  const listings = [demo('A'), demo('B', false), demo('C', false)];
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 2, pinTotal: 1 });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /示範組織的公開刊登有 2 間沒標在地圖上/);
});

test('judgeMapCoverage：使用者自己建立的刊登沒標位置時不判失敗，但寫出間數', () => {
  const listings = [demo('A'), mine('U1', false), mine('U2', false)];
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 2, pinTotal: 1 });
  assert.deepEqual(result.problems, []);
  assert.match(result.detail, /使用者自己建立的刊登有 2 間沒標位置/);
});

test('judgeMapCoverage：示範與使用者的刊登都漏標時，只為示範的判失敗，兩者的間數都寫出', () => {
  const listings = [demo('A', false), mine('U1', false), mine('B')];
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 2, pinTotal: 1 });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /示範組織的公開刊登有 1 間/);
  assert.match(result.detail, /使用者自己建立的刊登有 1 間/);
});

test('judgeMapCoverage 反例：地圖標示的間數和列表扣掉沒標位置的間數不同時失敗', () => {
  const listings = [demo('A'), demo('B'), demo('C')];
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 0, pinTotal: 2 });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /地圖標了 2 間.*應該是 3 間/);
});

test('judgeMapCoverage：列表有沒標位置的刊登時，標示的間數是列表扣掉它們', () => {
  const listings = [demo('A'), demo('B'), mine('U1', false)];
  assert.deepEqual(judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 1, pinTotal: 2 }).problems, []);
  assert.equal(judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 1, pinTotal: 3 }).problems.length, 1);
});

test('judgeMapCoverage 反例：頁面寫的漏標間數和資料的位置欄不一致時失敗', () => {
  const listings = [demo('A'), demo('B')];
  const result = judgeMapCoverage({ listIds: idsOf(listings), listings, missingNote: 1, pinTotal: 1 });
  assert.ok(result.problems.some((p) => /頁面寫 1 間.*資料有 0 間/.test(p)));
});

test('judgeMapCoverage：頁面上的刊登找不到對應的資料時，當成使用者自己建立的並寫出間數', () => {
  const listings = [demo('A')];
  const result = judgeMapCoverage({ listIds: ['A', 'Z'], listings, missingNote: 0, pinTotal: 2 });
  assert.match(result.detail, /1 間.*對不上/);
});

test('judgeMapCoverage 反例：頁面沒有任何刊登時失敗', () => {
  const result = judgeMapCoverage({ listIds: [], listings: [], missingNote: 0, pinTotal: 0 });
  assert.ok(result.problems.some((p) => /沒有任何公開租屋/.test(p)));
});

// ---- 從畫面讀值 ----
test('pinTotalOf：分開的標籤算 1 間，群組標籤取 aria-label 的間數', () => {
  assert.equal(pinTotalOf([null, null, '這裡有 3 間租屋', null]), 6);
  assert.equal(pinTotalOf([]), 0);
  assert.equal(pinTotalOf(['這裡有 12 間租屋']), 12);
});

test('parseMissingNote：讀「另有 N 間沒有標在地圖上」，沒有這句是 0', () => {
  assert.equal(parseMissingNote('另有 3 間沒有標在地圖上'), 3);
  assert.equal(parseMissingNote('前文 另有 12 間沒有標在地圖上 後文'), 12);
  assert.equal(parseMissingNote('圓圈是大概位置，不是門牌'), 0);
});

test('listingIdOf：從租屋卡片的連結取編號', () => {
  assert.equal(listingIdOf('/rent/listings/01HZZ'), '01HZZ');
  assert.equal(listingIdOf('/rent/listings/01HZZ?x=1'), '01HZZ');
  assert.equal(listingIdOf('/rent/search'), null);
});

// ---- 流程用的假頁面 ----
function fakePage({ cards = ['A', 'B'], missingText = '', labels = [null, null], labelsSeq = null, hasMap = true, loaded = true } = {}) {
  let reads = 0;
  const log = [];
  const waits = [];
  const locator = (selector) => ({
    count: async () => (selector.includes('放大地圖') || selector.includes('canvas') ? (hasMap ? 1 : 0) : 0),
    all: async () => (selector.includes('href') ? cards.map((id) => ({ getAttribute: async () => `/rent/listings/${id}` })) : []),
    first: () => ({ waitFor: async () => { if (!hasMap) throw new Error('timeout'); } }),
    innerText: async () => missingText,
    evaluateAll: async () => (labelsSeq ? labelsSeq[Math.min(reads++, labelsSeq.length - 1)] : labels),
    waitFor: async () => { waits.push(selector); if (!loaded || (!hasMap && /放大地圖/.test(selector))) throw new Error('timeout'); },
  });
  return {
    log,
    waits,
    goto: async (path) => {
      log.push(`goto:${path}`);
      return { ok: () => true, status: () => 200 };
    },
    url: () => 'https://demo.example/rent/search',
    locator,
    getByRole: (_r, { name }) => locator(name),
    getByText: (text) => locator(text),
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    setDefaultTimeout: () => {},
  };
}

test('mapCoverageFlow：資料與畫面一致時回傳說明，不丟例外', async () => {
  const page = fakePage();
  const listings = [demo('A'), demo('B')];
  const out = await mapCoverageFlow({ page, api: { listings: async () => listings } });
  assert.match(out.detail, /列表 2 間，地圖標 2 間/);
});

test('mapCoverageFlow 反例：示範刊登沒標位置時丟例外', async () => {
  const page = fakePage({ missingText: '另有 1 間沒有標在地圖上', labels: [null] });
  await assert.rejects(mapCoverageFlow({ page, api: { listings: async () => [demo('A'), demo('B', false)] } }), /示範組織的公開刊登有 1 間/);
});

test('mapCoverageFlow 反例：頁面沒有地圖時丟例外', async () => {
  await assert.rejects(mapCoverageFlow({ page: fakePage({ hasMap: false }), api: { listings: async () => [demo('A'), demo('B')] } }), /沒有地圖/);
});

// ---- 驗收腳本的字串對得上種子的字串 ----
test('DEMO_DESCRIPTION 對得上示範種子的刊登說明', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  // 刊登說明的字串在 listing-photos.ts（#1327）：新說明與舊說明都以這一句開頭，補資料才認得舊說明
  const seed = readFileSync(`${root}src/lib/demo-seed/mock-data/seed/listing-photos.ts`, 'utf8');
  assert.ok(seed.includes(`DEMO_DESCRIPTION_LEAD = '${DEMO_DESCRIPTION}'`), '種子的刊登說明開頭改字時，同步改 DEMO_DESCRIPTION');
  assert.ok(seed.includes('`${DEMO_DESCRIPTION_LEAD}照片是程式產生的平面示意圖。`') && seed.includes('`${DEMO_DESCRIPTION_LEAD}照片是 Pexels'), '新舊說明都以開頭那一句起頭');
  assert.ok(readFileSync(`${root}src/lib/demo-seed/mock-data/seed/listings.ts`, 'utf8').includes('description: demoDescriptionFor(rec.code)'), '種子的刊登說明由 demoDescriptionFor 決定');
});

test('驗收腳本用的畫面字串對得上前台的原始檔', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const results = readFileSync(`${root}src/components/front/map/SearchResults.tsx`, 'utf8');
  const map = readFileSync(`${root}src/components/front/map/ListingMap.tsx`, 'utf8');
  assert.ok(results.includes('另有 {missing} 間沒有標在地圖上'));
  assert.ok(results.includes('aria-label="租屋列表"'));
  for (const text of ['地圖載入中', '放大地圖', '這裡有 ${group.ids.length} 間租屋']) assert.ok(map.includes(text), text);
});

test('mapCoverageFlow：標籤畫得慢時等到數量符合再判定，不誤判', async () => {
  const page = fakePage({ labelsSeq: [[], [null], [null, null]] });
  const out = await mapCoverageFlow({ page, api: { listings: async () => [demo('A'), demo('B')] } });
  assert.match(out.detail, /地圖標 2 間/);
});

test('mapCoverageFlow 反例：標籤一直畫不齊時逾時才判失敗，訊息寫出實際數到幾間', async () => {
  const page = fakePage({ labelsSeq: [[], [null]] });
  await assert.rejects(mapCoverageFlow({ page, api: { listings: async () => [demo('A'), demo('B')] } }), /地圖標了 1 間.*等了 10 秒，最後數到 1 間/);
});

test('demo-acceptance.mjs：地圖載入完成之後接著是公開租屋都標在地圖上，沒有截圖', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const main = readFileSync(`${root}scripts/ci/demo-acceptance.mjs`, 'utf8');
  const at = (text) => main.indexOf(text);
  assert.ok(at("check('前台租屋頁的地圖載入完成'") > 0);
  assert.ok(at("check('前台租屋頁的地圖載入完成'") < at("check('前台租屋頁：公開租屋都標在地圖上'"));
  assert.match(main, /\}, \['前台租屋頁的地圖載入完成'\]\);/);
  assert.doesNotMatch(main, /screenshot/i);
});
