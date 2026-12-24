import { describe, expect, it } from 'vitest';
import { signatureFieldsError } from './signature-fields-check';
import type { SeatView } from './signature-routing';

// #1521 第 5 項：合約草稿存簽名框時，伺服器自己檢查。頁內與重疊沿用 signature-layout 的函式。
const seat = (ruleId: string, role: SeatView['role']): SeatView => ({ ruleId, role, label: ruleId, fullLabel: ruleId, areaLabel: ruleId });
const seats = [seat('lessor', 'party_a'), seat('lessee', 'party_b')];
const box = (over: Record<string, unknown> = {}) => ({ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, ...over });
const check = (fields: unknown[], pageCount: number | null = 3) => signatureFieldsError(fields, { pageCount, seats });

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

  it('頁碼不存在，或位置與大小超出頁面：回 signature_field_off_page', () => {
    expect(check([box({ page: 3 })])?.code).toBe('signature_field_off_page');
    for (const over of [{ x: -0.01 }, { y: -0.01 }, { x: 0.9, w: 0.2 }, { y: 0.98, h: 0.05 }, { w: 0 }, { h: 0 }, { w: 1.2, x: 0 }]) {
      expect(check([box(over)])?.code, JSON.stringify(over)).toBe('signature_field_off_page');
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

  it('角色或席位不是這份合約有的：回 signature_field_unknown_seat', () => {
    expect(check([box({ signer: 'practitioner' })])?.code).toBe('signature_field_unknown_seat');
    expect(check([box({ slot: 'broker' })])?.code).toBe('signature_field_unknown_seat');
    // 席位存在但角色對不上
    expect(check([box({ slot: 'lessee' })])?.code).toBe('signature_field_unknown_seat');
    expect(check([box({ slot: 'lessor' })])).toBeNull();
    // 分流條件不成立、沒有任何席位時，不能放框；原因寫分流條件，不叫使用者重放框
    expect(signatureFieldsError([box()], { pageCount: 3, seats: null })?.code).toBe('signature_routing_invalid');
    expect(signatureFieldsError([], { pageCount: 3, seats: null })).toBeNull();
  });
});
