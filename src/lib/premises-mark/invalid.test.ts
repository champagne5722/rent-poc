import { describe, expect, it } from 'vitest';
import { parsePremisesMark } from './parse';
import { premisesMarkInvalid } from './invalid';

// 登記標示的形狀不對時的 400 回應（#1337）：物件的寫入介面與契約草稿的存檔共用同一個函式，回應的組法只在這裡。

describe('premisesMarkInvalid：400 回應', () => {
  it('回 400，本文有 error 與 field；不是清單的錯誤沒有 row_index', async () => {
    const parsed = parsePremisesMark({ exclusiveArea: -1 });
    if (parsed.ok) throw new Error('應該不合格');
    const res = premisesMarkInvalid(parsed);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ field: 'exclusiveArea', error: parsed.error });
  });

  it('清單某一列不合格時，多帶 row_index（從 0 起）', async () => {
    const parsed = parsePremisesMark({ mainFloors: [{ floor: '1', area: 10 }, { floor: '2', area: 0 }] });
    if (parsed.ok) throw new Error('應該不合格');
    const res = premisesMarkInvalid(parsed);
    expect(await res.json()).toEqual({ field: 'mainFloors', row_index: 1, error: parsed.error });
  });

  it('不是物件時 field 是 mark', async () => {
    const parsed = parsePremisesMark('x');
    if (parsed.ok) throw new Error('應該不合格');
    expect(await premisesMarkInvalid(parsed).json()).toMatchObject({ field: 'mark' });
  });
});
