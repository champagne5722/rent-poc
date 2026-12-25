import { describe, expect, it } from 'vitest';
import { isEmptyPremises, settlePremisesKey } from './contract-draft';

// 草稿的 premises 是空物件與沒有這個鍵視為同一件事（#1337）：存檔與重新帶入都不因為兩種寫法互換而改動合約內容（改動會清空審閱期的交付日）。

describe('isEmptyPremises', () => {
  it('沒有、null、空物件、只有 undefined 的值都是空的；有任何值就不是', () => {
    for (const empty of [undefined, null, {}, { landSection: undefined }]) expect(isEmptyPremises(empty), JSON.stringify(empty)).toBe(true);
    for (const filled of [{ landSection: '測試' }, { hasParking: false }, { noDoorplate: false }]) expect(isEmptyPremises(filled), JSON.stringify(filled)).toBe(false);
  });
});

describe('settlePremisesKey', () => {
  it('新的是空的、草稿原本沒有這個鍵：不寫鍵', () => {
    expect(settlePremisesKey({ rent: 1, premises: {} }, { rent: 1 })).toEqual({ rent: 1 });
    expect('premises' in settlePremisesKey({ premises: undefined }, {})).toBe(false);
  });

  it('新的是空的、草稿原本就是空物件：保持原樣（兩邊逐位元相同，內容不算改動）', () => {
    const next = settlePremisesKey({ rent: 2, premises: undefined }, { rent: 1, premises: {} });
    expect(next).toEqual({ rent: 2, premises: {} });
    expect(JSON.stringify(settlePremisesKey({ premises: {} }, { premises: {} }))).toBe(JSON.stringify({ premises: {} }));
  });

  it('新的是空的、草稿原本有內容：清掉，不留空物件', () => {
    expect(settlePremisesKey({ premises: {} }, { premises: { landSection: '測試' } })).toEqual({});
  });

  it('新的有內容：原樣', () => {
    const fields = { premises: { landSection: '測試' } };
    expect(settlePremisesKey(fields, {})).toBe(fields);
  });

  it('不改傳入的物件', () => {
    const fields = { premises: {} };
    settlePremisesKey(fields, {});
    expect(fields).toEqual({ premises: {} });
  });
});
