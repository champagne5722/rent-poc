import { describe, expect, it } from 'vitest';
import { firstInvalid, practiceFormErrors, toggleKind } from './onboarding-form-logic';

const values = (over: Partial<Parameters<typeof practiceFormErrors>[0]> = {}) => ({ name: '安心代管有限公司', taxId: '12345678', entityType: 'company' as const, kinds: ['management' as const], ...over });

describe('practiceFormErrors', () => {
  it('填對了沒有錯誤', () => {
    expect(practiceFormErrors(values(), 'practice')).toEqual({});
  });
  it('名稱沒填或只有空白：請輸入名稱；超過上限：不得超過 80 字', () => {
    expect(practiceFormErrors(values({ name: '  ' }), 'practice').name).toBe('請輸入名稱');
    expect(practiceFormErrors(values({ name: 'a'.repeat(81) }), 'practice').name).toBe('名稱不得超過 80 字');
  });
  it('統一編號 8 碼數字，前後空白可以', () => {
    expect(practiceFormErrors(values({ taxId: '' }), 'practice').taxId).toBe('請輸入統一編號');
    expect(practiceFormErrors(values({ taxId: '1234' }), 'practice').taxId).toBe('統一編號是 8 碼數字');
    expect(practiceFormErrors(values({ taxId: ' 12345678 ' }), 'practice').taxId).toBeUndefined();
  });
  it('至少選一種業別', () => {
    expect(practiceFormErrors(values({ kinds: [] }), 'practice').kinds).toBe('請至少選一種業別');
  });
  it('屋主組織只檢查名稱', () => {
    expect(practiceFormErrors({ name: '王小明的屋主組織', taxId: '', entityType: 'company', kinds: [] }, 'owner')).toEqual({});
    expect(practiceFormErrors({ name: '', taxId: '', entityType: 'company', kinds: [] }, 'owner')).toEqual({ name: '請輸入名稱' });
  });
});

describe('firstInvalid', () => {
  it('依畫面由上而下回傳第一個有錯的欄位', () => {
    expect(firstInvalid({ kinds: 'x', taxId: 'y' })).toBe('taxId');
    expect(firstInvalid({})).toBeNull();
  });
});

describe('toggleKind', () => {
  it('勾選加入、取消移除，不重複', () => {
    expect(toggleKind([], 'management', true)).toEqual(['management']);
    expect(toggleKind(['management'], 'management', true)).toEqual(['management']);
    expect(toggleKind(['management', 'brokerage'], 'management', false)).toEqual(['brokerage']);
  });
});
