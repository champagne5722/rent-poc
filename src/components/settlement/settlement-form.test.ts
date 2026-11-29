// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EVIDENCE_MAX_BYTES } from '@/lib/file-store/evidence-file';
import { emptySettlementForm, firstSettlementError, hasSettlementErrors, settlementAriaProps, todayInTaipei, toSettlementFormData, validateEvidence, validateSettlement } from './settlement-form';

// 系統外結算表單的檢查（MIL-243 畫面段）。

const TODAY = '2026-11-29';
const filled = (patch: Partial<ReturnType<typeof emptySettlementForm>> = {}) => ({ ...emptySettlementForm(TODAY), note: '押金已退還', ...patch });

describe('預設與檢查', () => {
  it('結算日預設今天，備註空白，沒有證明檔', () => {
    expect(emptySettlementForm(TODAY)).toEqual({ settledOn: TODAY, note: '', evidence: null });
  });

  it('台北時間的今天：UTC 16:30 已經是台北隔天', () => {
    expect(todayInTaipei(new Date('2026-11-29T16:30:00.000Z'))).toBe('2026-11-30');
  });

  it('必填：備註空白或只有空白字元時報錯', () => {
    expect(validateSettlement(filled({ note: '' }), TODAY).note).toBeDefined();
    expect(validateSettlement(filled({ note: '   ' }), TODAY).note).toBeDefined();
    expect(hasSettlementErrors(validateSettlement(filled(), TODAY))).toBe(false);
  });

  it('備註最多 500 字，以字元計', () => {
    expect(validateSettlement(filled({ note: '字'.repeat(500) }), TODAY).note).toBeUndefined();
    expect(validateSettlement(filled({ note: '字'.repeat(501) }), TODAY).note).toContain('500');
    // 一個表情符號只算一個字元
    expect(validateSettlement(filled({ note: '😀'.repeat(500) }), TODAY).note).toBeUndefined();
  });

  it('結算日：今天可以，明天不行，空白與不存在的日期不行', () => {
    expect(validateSettlement(filled({ settledOn: TODAY }), TODAY).settledOn).toBeUndefined();
    expect(validateSettlement(filled({ settledOn: '2026-11-28' }), TODAY).settledOn).toBeUndefined();
    expect(validateSettlement(filled({ settledOn: '2026-11-30' }), TODAY).settledOn).toContain('今天');
    expect(validateSettlement(filled({ settledOn: '' }), TODAY).settledOn).toBeDefined();
    expect(validateSettlement(filled({ settledOn: '2026-02-30' }), TODAY).settledOn).toBeDefined();
  });

  it('第一個錯誤依畫面順序：結算日、備註、證明檔', () => {
    const errors = validateSettlement(filled({ settledOn: '', note: '' }), TODAY);
    expect(firstSettlementError(errors)).toBe('settledOn');
    expect(firstSettlementError(validateSettlement(filled({ note: '' }), TODAY))).toBe('note');
    expect(firstSettlementError({})).toBeNull();
  });
});

describe('證明檔', () => {
  it('沒有檔案不報錯', () => {
    expect(validateEvidence(null)).toBeUndefined();
  });

  it.each(['application/pdf', 'image/jpeg', 'image/png'])('%s 可以', (type) => {
    expect(validateEvidence({ type, size: 1000 })).toBeUndefined();
  });

  it('其他類型不行', () => {
    expect(validateEvidence({ type: 'image/gif', size: 1000 })).toContain('PDF');
    expect(validateEvidence({ type: '', size: 1000 })).toContain('PDF');
  });

  it('5 MB 整可以，多 1 位元組不行', () => {
    expect(validateEvidence({ type: 'application/pdf', size: EVIDENCE_MAX_BYTES })).toBeUndefined();
    expect(validateEvidence({ type: 'application/pdf', size: EVIDENCE_MAX_BYTES + 1 })).toContain('5 MB');
  });

  it('證明檔的錯誤進入整體檢查', () => {
    const file = new File(['x'], 'a.gif', { type: 'image/gif' });
    expect(validateSettlement(filled({ evidence: file }), TODAY).evidence).toBeDefined();
  });
});

describe('送出的本文', () => {
  it('欄位名稱照資料段：settledOn、note、evidence，備註去掉前後空白', () => {
    const file = new File(['%PDF-'], 'proof.pdf', { type: 'application/pdf' });
    const data = toSettlementFormData(filled({ note: '  押金已退還  ', evidence: file }));
    expect(data.get('settledOn')).toBe(TODAY);
    expect(data.get('note')).toBe('押金已退還');
    expect((data.get('evidence') as File).name).toBe('proof.pdf');
  });

  it('沒有證明檔時不帶 evidence 欄位', () => {
    expect(toSettlementFormData(filled()).has('evidence')).toBe(false);
  });
});

describe('無障礙屬性', () => {
  it('有錯誤時 aria-invalid 為 true 並引用錯誤文字，沒有錯誤時省略', () => {
    expect(settlementAriaProps('f', '請填備註。', true)).toEqual({ 'aria-invalid': true, 'aria-describedby': 'f-error f-hint' });
    expect(settlementAriaProps('f', undefined, true)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': 'f-hint' });
    expect(settlementAriaProps('f', undefined, false)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': undefined });
  });
});
