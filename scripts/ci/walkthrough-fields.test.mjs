import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldId, flattenFields } from './walkthrough-fields.mjs';

test('fieldId：路徑用連字號接起來，前面加 f-（和草稿欄位的錨點同一個規則）', () => {
  assert.equal(fieldId(['startDate']), 'f-startDate');
  assert.equal(fieldId(['terms', 'partyB', 'mailingAddress']), 'f-terms-partyB-mailingAddress');
});

test('flattenFields：巢狀物件展開成路徑，略過空字串、null 與沒有欄位的鍵，保留數字與布林', () => {
  const entries = flattenFields({ rent: 30000, name: '', note: null, use: { wholeHouse: true, floor: '', parking: 'whole' }, areas: { main: 66.5 } });
  assert.deepEqual(entries, [
    { path: ['rent'], value: 30000 },
    { path: ['use', 'wholeHouse'], value: true },
    { path: ['use', 'parking'], value: 'whole' },
    { path: ['areas', 'main'], value: 66.5 },
  ]);
});

test('flattenFields：期間、設備清單、複選照指定的種類整個當成一個欄位', () => {
  const entries = flattenFields(
    { collectEvery: { unit: 'month', count: 1 }, equipment: [{ name: '冷氣', quantity: 2 }], methods: ['other'], empty: [] },
    { period: [['collectEvery']], items: [['equipment']], checks: [['methods']] },
  );
  assert.deepEqual(entries, [
    { path: ['collectEvery'], value: { unit: 'month', count: 1 }, kind: 'period' },
    { path: ['equipment'], value: [{ name: '冷氣', quantity: 2 }], kind: 'items' },
    { path: ['methods'], value: ['other'], kind: 'checks' },
  ]);
});

test('flattenFields：有車位的物件先給「有車位」勾選，再展開子欄位', () => {
  const entries = flattenFields({ parking: { position: 'under', level: '2', number: '' } }, { presence: [['parking']] });
  assert.deepEqual(entries, [
    { path: ['parking'], value: true, kind: 'presence' },
    { path: ['parking', 'position'], value: 'under' },
    { path: ['parking', 'level'], value: '2' },
  ]);
});

test('flattenFields：沒有指定種類的陣列不展開（畫面沒有對應的欄位）', () => {
  assert.deepEqual(flattenFields({ tags: ['a'], rent: 1 }), [{ path: ['rent'], value: 1 }]);
});
