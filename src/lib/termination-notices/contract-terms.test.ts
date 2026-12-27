import { describe, expect, it } from 'vitest';
import type { Contract } from '../types';
import { noticeTermsOf } from './contract-terms';

// 契約裡和終止通知有關的約定（#1603）。純函式。

const contract = (contract_type: string, fields: object) => ({ contract_type, fields }) as unknown as Contract;

describe('noticeTermsOf', () => {
  it.each([['lease', 7], ['master_lease', 6], ['sublease', 5]])('%s v%s 起：讀雙方逐項選的約定，沒選過視為沒有約定', (type, templateVersion) => {
    const of = (leaseTerms?: object) => noticeTermsOf(contract(type as string, { templateVersion, ...(leaseTerms ? { leaseTerms } : {}) }));
    expect(of({ earlyTermination: 'allowed', electronicNotice: 'agreed', electronicNoticeWays: ['email'] })).toEqual({ anyTime: true, email: true });
    expect(of({ earlyTermination: 'not_allowed', electronicNotice: 'not_agreed' })).toEqual({ anyTime: false, email: false });
    expect(of({ electronicNotice: 'agreed', electronicNoticeWays: ['sms'] })).toEqual({ anyTime: false, email: false });
    expect(of()).toEqual({ anyTime: false, email: false });
  });

  it('更早的住宅租賃：沒有任意終止，也沒有電子郵件通知的約定', () => {
    expect(noticeTermsOf(contract('lease', { templateVersion: 6 }))).toEqual({ anyTime: false, email: false });
  });

  it.each(['master_lease', 'sublease'])('更早的 %s：任意終止讀 terms，條文固定約定得用電子郵件通知', (type) => {
    expect(noticeTermsOf(contract(type, { templateVersion: 3, terms: { earlyTermination: 'allowed' } }))).toEqual({ anyTime: true, email: true });
    expect(noticeTermsOf(contract(type, { templateVersion: 3, terms: { earlyTermination: 'not_allowed' } }))).toEqual({ anyTime: false, email: true });
  });

  it('沒有契約，或不是租賃類的契約', () => {
    expect(noticeTermsOf(null)).toEqual({ anyTime: false, email: false });
    expect(noticeTermsOf(contract('management', {}))).toEqual({ anyTime: false, email: false });
  });
});
