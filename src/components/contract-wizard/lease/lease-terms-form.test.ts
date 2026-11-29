// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { LeaseFamilyTerms } from '@/lib/types';
import { hasLeaseScope, hasSubleaseAddress, leaseTermsFormValuesOf, mergeLeaseTerms } from './lease-terms-form';

// 包租與轉租合約第 ② 步的 terms 表單值轉換（MIL-211 畫面段甲）。

describe('載入草稿的表單值', () => {
  it('沒有 terms：範圍顯示預設的全部，地址空白', () => {
    expect(leaseTermsFormValuesOf(undefined)).toEqual({ scope: 'whole', scopeNote: '', partyB: { mailingAddress: '' } });
  });

  it('有 terms：帶出範圍、說明與通訊地址', () => {
    const terms: LeaseFamilyTerms = { scope: 'part', scopeNote: '二樓東側房間', partyB: { mailingAddress: '台北市某路 1 號' } };
    expect(leaseTermsFormValuesOf(terms)).toEqual({ scope: 'part', scopeNote: '二樓東側房間', partyB: { mailingAddress: '台北市某路 1 號' } });
  });
});

describe('哪些合約類型有這些欄位', () => {
  it('租賃合約都沒有，包租合約只有範圍，轉租合約有範圍與通訊地址', () => {
    expect([hasLeaseScope('lease'), hasSubleaseAddress('lease')]).toEqual([false, false]);
    expect([hasLeaseScope('master_lease'), hasSubleaseAddress('master_lease')]).toEqual([true, false]);
    expect([hasLeaseScope('sublease'), hasSubleaseAddress('sublease')]).toEqual([true, true]);
    expect([hasLeaseScope('management'), hasSubleaseAddress('management')]).toEqual([false, false]);
  });
});

describe('併回 terms', () => {
  const base: LeaseFamilyTerms = { rentPaymentMethod: 'cash', feePayers: { water: 'party_a' }, partyB: { phone: '0912', taxId: '12345678' }, manager: { name: '王管理' } };

  it('租賃合約原樣回傳，不加 terms', () => {
    expect(mergeLeaseTerms(undefined, { scope: 'part' }, 'lease')).toBeUndefined();
    expect(mergeLeaseTerms(base, { scope: 'part' }, 'lease')).toBe(base);
  });

  it('轉租合約：寫入範圍與通訊地址，其餘選項與聯絡資料原樣保留', () => {
    const next = mergeLeaseTerms(base, { scope: 'whole', partyB: { mailingAddress: '  台北市某路 1 號  ' } }, 'sublease');
    expect(next).toEqual({ ...base, scope: 'whole', partyB: { phone: '0912', taxId: '12345678', mailingAddress: '台北市某路 1 號' } });
  });

  it('範圍是一部：留下說明（去前後空白）。改回全部：說明一起移除', () => {
    const part = mergeLeaseTerms(undefined, { scope: 'part', scopeNote: ' 二樓東側 ' }, 'master_lease');
    expect(part).toEqual({ scope: 'part', scopeNote: '二樓東側' });
    const whole = mergeLeaseTerms(part, { scope: 'whole', scopeNote: '二樓東側' }, 'master_lease');
    expect(whole).toEqual({ scope: 'whole' });
    expect(whole).not.toHaveProperty('scopeNote');
  });

  it('包租合約不寫通訊地址，即使表單值有', () => {
    const next = mergeLeaseTerms(undefined, { scope: 'whole', partyB: { mailingAddress: '台北市某路 1 號' } }, 'master_lease');
    expect(next).toEqual({ scope: 'whole' });
  });

  it('通訊地址清空：不留空字串的鍵，必填檢查看得到缺漏', () => {
    const next = mergeLeaseTerms({ partyB: { mailingAddress: '舊地址' } }, { scope: 'whole', partyB: { mailingAddress: '   ' } }, 'sublease');
    expect(next).toEqual({ scope: 'whole' });
    expect(next?.partyB).toBeUndefined();
  });

  it('不改動傳入的物件', () => {
    const input: LeaseFamilyTerms = { partyB: { phone: '0912' } };
    mergeLeaseTerms(input, { scope: 'part', scopeNote: 'x', partyB: { mailingAddress: 'y' } }, 'sublease');
    expect(input).toEqual({ partyB: { phone: '0912' } });
  });
});
