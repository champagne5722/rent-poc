// 部署後驗收的「前台租屋頁：示範照片都載得到」（#1327）：判定規則與流程。
// 判定規則每一條各有一個反例；流程用假頁面；在頁面內執行的函式用假的 img 元素。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEMO_DESCRIPTION } from './demo-acceptance-map.mjs';
import { decodeImages, judgePhotoLoads, photosFlow, probeCards } from './demo-acceptance-photos.mjs';

const demo = (id) => ({ id, description: `${DEMO_DESCRIPTION}照片是 Pexels 的室內實景照片，不是這間租屋本身。` });
const mine = (id) => ({ id, description: '自己寫的說明' });
const card = (id, loaded) => ({ href: `/rent/listings/${id}`, loaded });
const ok = (n) => Array(n).fill(true);

// ---- 判定規則 ----
test('judgePhotoLoads：列表與租屋頁的示範照片都解碼成功時通過，摘要只有間數與張數', () => {
  const listings = [demo('A'), demo('B')];
  const result = judgePhotoLoads({ listings, cards: [card('A', ok(1)), card('B', ok(1))], details: { A: ok(4), B: ok(3) } });
  assert.deepEqual(result.problems, []);
  assert.match(result.detail, /示範租屋 2 間：列表 2 張、租屋頁 7 張照片解碼成功/);
  assert.doesNotMatch(result.detail, /[AB]\b.*\//);
});

test('judgePhotoLoads 反例：列表上有照片解碼不出圖時失敗，寫出幾張', () => {
  const result = judgePhotoLoads({ listings: [demo('A')], cards: [card('A', [false])], details: { A: ok(3) } });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /列表上的示範租屋有 1 張照片解碼不出圖/);
});

test('judgePhotoLoads 反例：租屋頁有一張壞圖時失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A')], cards: [card('A', ok(1))], details: { A: [true, false, true] } });
  assert.match(result.problems.join(), /租屋頁上的示範租屋有 1 張照片解碼不出圖/);
});

test('judgePhotoLoads：個別示範租屋沒有照片只寫在說明，不判失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A'), demo('B')], cards: [card('A', ok(1)), card('B', [])], details: { A: ok(3), B: [] } });
  assert.deepEqual(result.problems, []);
  assert.match(result.detail, /1 間示範租屋在列表上沒有照片/);
});

test('judgePhotoLoads 反例：所有示範租屋都沒有照片時失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A'), demo('B')], cards: [card('A', []), card('B', [])], details: { A: [], B: [] } });
  assert.match(result.problems.join(), /所有示範租屋都沒有照片/);
});

test('judgePhotoLoads 反例：示範租屋全部不在列表頁上時失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A'), demo('B')], cards: [], details: { A: ok(2), B: ok(2) } });
  assert.match(result.problems.join(), /示範租屋都不在列表頁上/);
});

test('judgePhotoLoads 反例：租屋頁打不開時失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A')], cards: [card('A', ok(1))], details: {} });
  assert.match(result.problems.join(), /租屋頁打不開/);
});

test('judgePhotoLoads：使用者自己建立的刊登不驗，壞圖也不判失敗', () => {
  const result = judgePhotoLoads({ listings: [demo('A'), mine('U')], cards: [card('A', ok(1)), card('U', [false])], details: { A: ok(2), U: [false] } });
  assert.deepEqual(result.problems, []);
});

test('judgePhotoLoads 反例：找不到任何示範租屋時失敗，不空過', () => {
  const result = judgePhotoLoads({ listings: [mine('U')], cards: [], details: {} });
  assert.match(result.problems.join(), /找不到示範租屋/);
});

test('judgePhotoLoads：只有部分示範租屋不在列表頁上時，只驗租屋頁並寫出間數', () => {
  const result = judgePhotoLoads({ listings: [demo('A'), demo('B')], cards: [card('A', ok(1))], details: { A: ok(2), B: ok(2) } });
  assert.deepEqual(result.problems, []);
  assert.match(result.detail, /1 間示範租屋不在列表頁上/);
});

// ---- 在頁面內執行的函式 ----
let imgSeq = 0;
const fakeImg = ({ decodes = true, width = 800, height = 600, src = `/api/rent/photos/${imgSeq++}/card`, hangs = false } = {}) => ({ loading: 'lazy', naturalWidth: width, naturalHeight: height, getAttribute: () => src, decode: () => (hangs ? new Promise(() => {}) : decodes ? Promise.resolve() : Promise.reject(new Error('EncodingError'))) });

test('decodeImages：延後載入的圖改成立刻載入；解碼失敗或寬高是 0 的回 false', async () => {
  const imgs = [fakeImg(), fakeImg({ decodes: false }), fakeImg({ width: 0, height: 0 })];
  assert.deepEqual(await decodeImages(imgs), [true, false, false]);
  assert.deepEqual(imgs.map((i) => i.loading), ['eager', 'eager', 'eager']);
});

test('decodeImages：同一個網址的圖只算一張（格狀與放大檢視各放一份）', async () => {
  const imgs = [fakeImg({ src: '/api/rent/photos/X/card' }), fakeImg({ src: '/api/rent/photos/X/card' }), fakeImg({ src: '/api/rent/photos/Y/card' })];
  assert.deepEqual(await decodeImages(imgs), [true, true]);
});

test('decodeImages：圖一直不回應時限時 15 秒後算失敗，不會卡住驗收', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = decodeImages([fakeImg({ hangs: true }), fakeImg()]);
  t.mock.timers.tick(15_000);
  assert.deepEqual(await pending, [false, true]);
});

test('probeCards：每張卡片回連結與它每張照片的解碼結果', async () => {
  const link = (href, imgs) => ({ getAttribute: () => href, querySelectorAll: () => imgs });
  const out = await probeCards([link('/rent/listings/A', [fakeImg()]), link('/rent/listings/B', [fakeImg({ decodes: false })]), link('/rent/listings/C', [])]);
  assert.deepEqual(out, [{ href: '/rent/listings/A', loaded: [true] }, { href: '/rent/listings/B', loaded: [false] }, { href: '/rent/listings/C', loaded: [] }]);
});

test('在頁面內執行的函式自給自足：Playwright 序列化它們，不得引用檔案內的其他東西', () => {
  for (const fn of [decodeImages, probeCards]) {
    const body = fn.toString();
    assert.doesNotMatch(body, /countOf|DEMO_DESCRIPTION|listingIdOf|PHOTO_SELECTOR/);
  }
});

// ---- 流程用的假頁面 ----
function fakePage({ cards = [], details = {}, openable = true } = {}) {
  const log = [];
  let at = '';
  const locator = () => ({
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async (fn) => (fn === probeCards ? cards : (details[at] ?? [])),
  });
  return {
    log,
    goto: async (path) => {
      log.push(path);
      at = path.split('/').pop();
      return { ok: () => openable, status: () => (openable ? 200 : 404) };
    },
    locator,
  };
}

test('photosFlow：資料與畫面一致時回傳說明，只讀（只有 goto 與讀取）', async () => {
  const page = fakePage({ cards: [card('A', ok(1))], details: { A: ok(4) } });
  const out = await photosFlow({ page, api: { listings: async () => [demo('A')] } });
  assert.match(out.detail, /示範租屋 1 間：列表 1 張、租屋頁 4 張/);
  assert.deepEqual(page.log, ['/rent/search', '/rent/listings/A']);
});

test('photosFlow 反例：有壞圖時丟例外', async () => {
  const page = fakePage({ cards: [card('A', ok(1))], details: { A: [true, false] } });
  await assert.rejects(photosFlow({ page, api: { listings: async () => [demo('A')] } }), /租屋頁上的示範租屋有 1 張照片解碼不出圖/);
});

test('photosFlow 反例：列表頁打不開時丟例外', async () => {
  await assert.rejects(photosFlow({ page: fakePage({ openable: false }), api: { listings: async () => [demo('A')] } }), /\/rent\/search 回應 404/);
});

// ---- 驗收腳本 ----
test('demo-acceptance.mjs：示範照片這一項接在公開租屋都標在地圖上之後，只讀，沒有上傳、沒有改刊登、沒有截圖', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const main = readFileSync(`${root}scripts/ci/demo-acceptance.mjs`, 'utf8');
  const at = (text) => main.indexOf(text);
  assert.ok(at("check('前台租屋頁：公開租屋都標在地圖上'") > 0);
  assert.ok(at("check('前台租屋頁：公開租屋都標在地圖上'") < at("check('前台租屋頁：示範照片都載得到'"));
  const block = main.slice(at("check('前台租屋頁：示範照片都載得到'"), at("for (const { context } of Object.values(sessions))"));
  assert.match(block, /photosFlow/);
  assert.match(block, /\}, \[FIRST_LAYER\]\);/, '前置項目是第一層保護，不依賴地圖');
  assert.doesNotMatch(block, /apiPost|apiPostJson|\.post\(|\.put\(|\.delete\(|screenshot|setInputFiles/i);
});

test('驗收用的選擇器對得上前台的原始檔：照片的網址與列表的區塊名稱', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const photo = readFileSync(`${root}src/lib/listings/photo-request.ts`, 'utf8');
  assert.ok(photo.includes('/api/rent/photos/${photoId}/${size}'));
  const results = readFileSync(`${root}src/components/front/map/SearchResults.tsx`, 'utf8');
  assert.ok(results.includes('aria-label="租屋列表"'));
});
