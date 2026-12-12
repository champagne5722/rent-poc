import { describe, expect, it } from 'vitest';
import { firstErrorField, validateInquiry, type InquiryValues } from './inquiry-form';

const ok: InquiryValues = { name: '林小明', phone: '0912-345-678', email: 'lin@example.com', viewing_note: '', message: '', consent: true };

describe('詢問表單的欄位檢查', () => {
  it('填妥必填欄位並勾選同意時沒有錯誤', () => {
    expect(validateInquiry(ok)).toEqual({});
  });
  it('姓名、手機、Email 必填', () => {
    const errors = validateInquiry({ ...ok, name: ' ', phone: '', email: '' });
    expect(Object.keys(errors)).toEqual(['name', 'phone', 'email']);
  });
  it('Email 格式不對時提示簽約會用到', () => {
    expect(validateInquiry({ ...ok, email: 'abc' }).email).toContain('簽約');
  });
  it('沒有勾選同意時，錯誤在 consent，而且排在最後一個', () => {
    const errors = validateInquiry({ ...ok, consent: false });
    expect(errors.consent).toBeTruthy();
    expect(firstErrorField(errors)).toBe('consent');
    expect(firstErrorField(validateInquiry({ ...ok, name: '', consent: false }))).toBe('name');
  });
  it('選填欄位超過長度時有錯誤', () => {
    expect(validateInquiry({ ...ok, viewing_note: 'a'.repeat(201) }).viewing_note).toBeTruthy();
    expect(validateInquiry({ ...ok, message: 'a'.repeat(1001) }).message).toBeTruthy();
  });
});
