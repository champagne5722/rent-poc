import { describe, expect, it } from 'vitest';
import { changedSignatureFields, signatureFieldsError, storedSignatureFieldProblems } from './signature-fields-check';
import { clampRect } from './signature-layout';
import type { SeatView } from './signature-routing';
import type { SignatureField } from './types';

// #1521 第 5 項：合約草稿存簽名框時，伺服器自己檢查。頁內與重疊沿用 signature-layout 的函式。
const seat = (ruleId: string, role: SeatView['role']): SeatView => ({ ruleId, role, label: ruleId, fullLabel: ruleId, areaLabel: ruleId });
const seats = [seat('lessor', 'party_a'), seat('lessee', 'party_b')];
const box = (over: Record<string, unknown> = {}) => ({ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, ...over });
const check = (fields: unknown[], pageCount: number | null = 3, stored: unknown[] = []) =>
  signatureFieldsError(fields, { pageCount, seats, contractType: 'lease', stored: stored as SignatureField[] });

describe('signatureFieldsError', () => {
  it('空的陣列與合法的框都通過；頁緣剛好貼齊也通過', () => {
    expect(check([])).toBeNull();
    expect(check([box(), box({ id: 'f2', signer: 'party_b', page: 2, x: 0.8, y: 0.95, w: 0.2, h: 0.05 })])).toBeNull();
    expect(check([box({ x: 0, y: 0, w: 1, h: 1 })])).toBeNull();
  });

  it('形狀不對：回 signature_fields_invalid', () => {
    for (const bad of [null, 'x', box({ id: '' }), box({ signer: 'nobody' }), box({ page: 1.5 }), box({ page: -1 }), box({ x: '0.1' }), box({ w: Number.NaN }), box({ slot: 3 })]) {
      expect(check([bad])?.code, JSON.stringify(bad)).toBe('signature_fields_invalid');
    }
    expect(check([box(), box()])?.code).toBe('signature_fields_invalid');
  });

  it('頁碼不存在，或位置與大小超出頁面：回 signature_field_off_page，訊息寫第幾頁、哪一位簽署人', () => {
    expect(check([box({ page: 3 })])).toEqual({ code: 'signature_field_off_page', message: '出租人的簽名框在第 4 頁，合約只有 3 頁，請放回頁內' });
    for (const over of [{ x: -0.01 }, { y: -0.01 }, { x: 0.9, w: 0.2 }, { y: 0.98, h: 0.05 }, { w: 0 }, { h: 0 }, { w: 1.2, x: 0 }]) {
      expect(check([box(over)])?.code, JSON.stringify(over)).toBe('signature_field_off_page');
    }
    expect(check([box({ signer: 'party_b', page: 1, x: 0.9 })])?.message).toBe('第 2 頁承租人的簽名框超出頁面，請放回頁內');
  });

  it('最後一頁的框通過，最後一頁加一被拒絕（頁碼從 0 起算，沒有差一）', () => {
    expect(check([box({ page: 2 })], 3)).toBeNull();
    expect(check([box({ page: 3 })], 3)?.code).toBe('signature_field_off_page');
  });

  it('編輯器存的值（經過 clampRect）在容許誤差 1e-9 下都算在頁內，包含貼齊右緣與下緣、浮點數尾數的位置', () => {
    for (const raw of [{ x: 0.95, y: 0.97, w: 0.1, h: 0.05 }, { x: 0.1 + 0.2, y: 0.7, w: 0.3, h: 0.05 }, { x: -0.2, y: 2, w: 1 / 3, h: 0.07 }, { x: 0.9, y: 0.9, w: 1.4, h: 0.2 }]) {
      const rect = clampRect(raw);
      expect(check([box({ ...rect })]), JSON.stringify(rect)).toBeNull();
    }
  });

  it('頁數不知道時（這種合約沒有預覽），不查頁碼，仍查位置', () => {
    expect(check([box({ page: 9 })], null)).toBeNull();
    expect(check([box({ x: 1 })], null)?.code).toBe('signature_field_off_page');
  });

  it('不同席位的框重疊：回 signature_field_overlap，訊息和編輯器的警示相同', () => {
    const error = check([box(), box({ id: 'f2', signer: 'party_b', x: 0.15 })]);
    expect(error).toEqual({ code: 'signature_field_overlap', message: '第 1 頁有甲乙簽名框重疊，請分開擺放避免簽名蓋到彼此' });
    // 同一席位的框重疊不算；不同頁不算；邊貼邊不算
    expect(check([box(), box({ id: 'f2', x: 0.15 })])).toBeNull();
    expect(check([box(), box({ id: 'f2', signer: 'party_b', page: 1 })])).toBeNull();
    expect(check([box({ x: 0.25, w: 0.25 }), box({ id: 'f2', signer: 'party_b', x: 0.5 })])).toBeNull();
  });

  it('角色或席位不是這份合約有的：回 signature_field_unknown_seat，訊息寫第幾頁、哪一位簽署人', () => {
    expect(check([box({ signer: 'practitioner' })])).toEqual({ code: 'signature_field_unknown_seat', message: '第 1 頁執業人員的簽名框不是這份合約的簽署席位，請重新放置' });
    expect(check([box({ slot: 'broker' })])?.code).toBe('signature_field_unknown_seat');
    // 席位存在但角色對不上
    expect(check([box({ slot: 'lessee' })])?.code).toBe('signature_field_unknown_seat');
    expect(check([box({ slot: 'lessor' })])).toBeNull();
    // 分流條件不成立、沒有任何席位時，不能放框；原因寫分流條件，不叫使用者重放框
    expect(signatureFieldsError([box()], { pageCount: 3, seats: null, contractType: 'lease' })?.code).toBe('signature_routing_invalid');
    expect(signatureFieldsError([], { pageCount: 3, seats: null, contractType: 'lease' })).toBeNull();
  });

  describe('存著的舊框（#1521 修正輪）：和資料庫裡完全相同的框不因頁碼或席位已失效而擋下存檔', () => {
    const stale = box({ id: 'old', page: 5 });
    const orphan = box({ id: 'orphan', signer: 'practitioner', page: 0, x: 0.6 });

    it('存著一個頁碼已失效的舊框，再新增一個合法的框：通過', () => {
      expect(check([stale, box({ id: 'new', page: 2 })], 3, [stale])).toBeNull();
    });

    it('席位已不存在的舊框原樣送回：通過；分流條件不成立時原樣送回舊框也通過', () => {
      expect(check([orphan, box({ id: 'new' })], 3, [orphan])).toBeNull();
      expect(signatureFieldsError([orphan], { pageCount: 3, seats: null, contractType: 'lease', stored: [orphan as SignatureField] })).toBeNull();
      // 這時再新增一個框，原因仍是分流條件
      expect(signatureFieldsError([orphan, box({ id: 'new' })], { pageCount: 3, seats: null, contractType: 'lease', stored: [orphan as SignatureField] })?.code).toBe('signature_routing_invalid');
    });

    it('改動那個舊框（位置、大小、頁碼、簽署人或席位任一項不同）：完整檢查，被拒絕', () => {
      expect(check([{ ...stale, x: 0.2 }], 3, [stale])?.code).toBe('signature_field_off_page');
      expect(check([{ ...stale, page: 4 }], 3, [stale])?.code).toBe('signature_field_off_page');
      expect(check([{ ...orphan, w: 0.3 }], 3, [orphan])?.code).toBe('signature_field_unknown_seat');
      expect(check([{ ...stale, signer: 'party_b' }], 3, [stale])?.code).toBe('signature_field_off_page');
    });

    it('格式與編號不重複仍檢查整份', () => {
      const broken = box({ id: 'bad', x: '0.1' });
      expect(check([broken], 3, [broken])?.code).toBe('signature_fields_invalid');
      expect(check([stale, stale], 3, [stale])?.code).toBe('signature_fields_invalid');
    });

    it('重疊：兩個都是舊框時不算；至少一方是新增或改過的框時才算', () => {
      const a = box({ id: 'a' });
      const b = box({ id: 'b', signer: 'party_b', x: 0.15 });
      expect(check([a, b], 3, [a, b])).toBeNull();
      expect(check([a, b], 3, [a])?.code).toBe('signature_field_overlap');
    });
  });
});

describe('changedSignatureFields', () => {
  it('同一個編號而且簽署人、席位、頁碼、位置、大小都相同才算沒動過', () => {
    const a = box({ id: 'a' }) as SignatureField;
    const withSlot = { ...a, slot: 'lessor' } as SignatureField;
    expect(changedSignatureFields([a], [a])).toEqual([]);
    expect(changedSignatureFields([withSlot], [a])).toEqual([withSlot]);
    expect(changedSignatureFields([{ ...a, id: 'b' }], [a]).map((f) => f.id)).toEqual(['b']);
    expect(changedSignatureFields([{ ...a, h: 0.06 }], [a])).toHaveLength(1);
  });
});

describe('storedSignatureFieldProblems（送簽前檢查用）', () => {
  it('列出不存在的頁上的框與簽署人不是這份合約席位的框，每個框一項', () => {
    const fields = [box({ id: 'ok', page: 2 }), box({ id: 'gone', signer: 'party_b', page: 3 }), box({ id: 'orphan', signer: 'practitioner' })] as SignatureField[];
    expect(storedSignatureFieldProblems(fields, { pageCount: 3, seats, contractType: 'lease' })).toEqual([
      { code: 'signature_field_off_page', message: '承租人的簽名框在第 4 頁，合約只有 3 頁，請刪除或重新放置這個簽名框' },
      { code: 'signature_field_unknown_seat', message: '第 1 頁執業人員的簽名框不是這份合約的簽署席位，請刪除或重新放置這個簽名框' },
    ]);
  });

  it('頁數不知道時不查頁碼；沒有問題時是空的', () => {
    expect(storedSignatureFieldProblems([box({ page: 9 })] as SignatureField[], { pageCount: null, seats, contractType: 'lease' })).toEqual([]);
    expect(storedSignatureFieldProblems([], { pageCount: 1, seats, contractType: 'lease' })).toEqual([]);
  });
});
