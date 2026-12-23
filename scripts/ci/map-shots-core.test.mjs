// 找租屋地圖截圖（#1324）的判斷邏輯：標記數、圖磚載入、截圖上的註明。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTION, adminStepProblem, imageProblem, isTileUrl, pendingProblem, pendingTileCount, pinProblem, pinTotal, tileProblem } from './map-shots-core.mjs';

test('註明的文字固定是「測試環境，示範資料」', () => {
  assert.equal(CAPTION, '測試環境，示範資料');
});

test('標記數：單間的標籤算 1，合成一組的標籤算組內間數', () => {
  assert.equal(pinTotal([null, null, '這裡有 2 間租屋', null]), 5);
  assert.equal(pinTotal([]), 0);
});

test('標記數：5 筆都標到不算問題，漏標寫出預期與實際', () => {
  assert.equal(pinProblem(5, [null, null, '這裡有 2 間租屋', null]), null);
  assert.match(pinProblem(5, [null, null, '這裡有 2 間租屋']) ?? '', /預期 5 間.*只有 4 間/);
  assert.match(pinProblem(5, []) ?? '', /預期 5 間.*只有 0 間/);
});

test('圖磚網址：只認底圖的向量圖磚，字型檔與圖資目錄不算', () => {
  assert.equal(isTileUrl('https://tiles.openfreemap.org/planet/20261217_001001_pt/14/13716/7011.pbf'), true);
  assert.equal(isTileUrl('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf'), false);
  assert.equal(isTileUrl('https://tiles.openfreemap.org/planet'), false);
  assert.equal(isTileUrl('http://localhost:3410/rent/search'), false);
});

test('圖磚載入：至少一張成功，而且沒有失敗的圖磚才算載到', () => {
  const ok = { url: 'https://tiles.openfreemap.org/planet/v/14/1/2.pbf', status: 200 };
  assert.equal(tileProblem([ok, { url: 'https://x.test/a.png', status: 500 }]), null);
  assert.match(tileProblem([]) ?? '', /沒有載到任何圖磚/);
  assert.match(tileProblem([ok, { url: 'https://tiles.openfreemap.org/planet/v/14/1/3.pbf', status: 503 }]) ?? '', /1 張圖磚載入失敗/);
  assert.match(tileProblem([ok, { url: 'https://tiles.openfreemap.org/planet/v/14/1/4.pbf', status: null }]) ?? '', /1 張圖磚載入失敗/);
});

test('沒回應的圖磚：已發出請求但還沒有結果的圖磚算沒回應，其他請求與已有結果的不算', () => {
  const tile = (n, status) => ({ url: `https://tiles.openfreemap.org/planet/v/14/1/${n}.pbf`, status });
  assert.equal(pendingTileCount([tile(1, 200), tile(2, undefined), tile(3, undefined), tile(4, null)]), 2);
  assert.equal(pendingTileCount([{ url: 'https://tiles.openfreemap.org/fonts/a/0-255.pbf', status: undefined }]), 0);
  assert.equal(pendingProblem([tile(1, 200)]), null);
  assert.match(pendingProblem([tile(1, undefined), tile(2, undefined)]) ?? '', /2 張圖磚沒有回應/);
});

test('圖磚載入判斷不把沒回應的圖磚當成功或失敗', () => {
  const ok = { url: 'https://tiles.openfreemap.org/planet/v/14/1/1.pbf', status: 200 };
  const waiting = { url: 'https://tiles.openfreemap.org/planet/v/14/1/2.pbf', status: undefined };
  assert.equal(tileProblem([ok, waiting]), null);
  assert.match(tileProblem([waiting]) ?? '', /沒有載到任何圖磚/);
});

const img = (src, over = {}) => ({ src, visible: true, complete: true, naturalWidth: 800, decoded: true, ...over });

test('照片解碼：每一張看得見的照片都載到內容而且解碼成功才算通過', () => {
  assert.equal(imageProblem([img('/a/card'), img('/b/card')], 2), null);
});

test('照片解碼：看不見的照片不檢查，但看得見的張數少於預期就失敗', () => {
  assert.equal(imageProblem([img('/a/card'), img('/b/card', { visible: false, complete: false, naturalWidth: 0, decoded: false })], 1), null);
  assert.match(imageProblem([img('/a/card')], 3) ?? '', /預期至少 3 張.*只有 1 張/);
  assert.match(imageProblem([], 1) ?? '', /預期至少 1 張.*只有 0 張/);
});

test('照片解碼：沒載完、寬度是 0 或解碼失敗都算載不到，訊息寫出張數與第一張的網址', () => {
  assert.match(imageProblem([img('/a/card'), img('/b/card', { complete: false })], 2) ?? '', /1 張照片沒有載到.*\/b\/card/);
  assert.match(imageProblem([img('/a/card', { naturalWidth: 0 })], 1) ?? '', /1 張照片沒有載到.*\/a\/card/);
  assert.match(imageProblem([img('/a/card', { decoded: false }), img('/b/card', { decoded: false })], 2) ?? '', /2 張照片沒有載到.*\/a\/card/);
});

test('後台照片的三個動作：上傳多一張、換封面讓指定那張排第一、移除少一張', () => {
  const before = ['p1', 'p2', 'p3', 'p4'];
  assert.equal(adminStepProblem('upload', before, ['p1', 'p2', 'p3', 'p4', 'p5']), null);
  assert.match(adminStepProblem('upload', before, before) ?? '', /上傳後張數必須多 1 張.*4 張變成 4 張/);
  assert.match(adminStepProblem('upload', before, ['p1', 'p2', 'p3', 'p5', 'p4']) ?? '', /原本的照片不得變動/);
  assert.equal(adminStepProblem('cover', before, ['p3', 'p1', 'p2', 'p4'], 'p3'), null);
  assert.match(adminStepProblem('cover', before, before, 'p3') ?? '', /封面必須換成 p3/);
  assert.match(adminStepProblem('cover', before, ['p3', 'p1', 'p2'], 'p3') ?? '', /換封面不得改變張數/);
  assert.equal(adminStepProblem('remove', before, ['p1', 'p2', 'p4'], 'p3'), null);
  assert.match(adminStepProblem('remove', before, ['p1', 'p2', 'p3', 'p4'], 'p3') ?? '', /移除後張數必須少 1 張/);
  assert.match(adminStepProblem('remove', before, ['p1', 'p2', 'p3'], 'p3') ?? '', /p3 還在/);
});
