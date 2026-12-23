// 找租屋地圖截圖（#1324）的判斷邏輯：標記數、圖磚載入、截圖上的註明。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTION, isTileUrl, pendingProblem, pendingTileCount, pinProblem, pinTotal, tileProblem } from './map-shots-core.mjs';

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
