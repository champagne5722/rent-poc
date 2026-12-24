import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE_V6, bindTemplate } from '../clause-library';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { LEASE_NOTICE_TERM_LABELS } from '../lease-notice/terms';
import type { Contract, LeaseContractFields } from '../types';
import { initialFieldsFor, missingFieldsForSendOf, missingFieldsOf } from './index';
import { noticeLimitIssues } from './lease-family';

// 住宅租賃契約 v7 的送簽前檢查（#1335）：公告要雙方選的項目沒選時擋下；押金超過二個月租金、租期少於三十日時擋下，
// 和包租、轉租用同一組檢查。v6 以下的合約檢查不變（ADR-0005）。

const PROPERTY = { name: '信義小宅', address: '臺北市（示範）信義區測試路 1 號', type: '整層住家', size: 25, default_rent: 30000 } as never;

function lease(over: Partial<LeaseContractFields> = {}): Contract {
  const fields: LeaseContractFields = {
    ...(initialFieldsFor('lease', { property: PROPERTY }) as LeaseContractFields),
    landlordName: '王大明',
    landlordEmail: 'owner@example.com',
    tenantName: '李小姐',
    tenantEmail: 'lee@example.com',
    startDate: '2027-02-01',
    endDate: '2028-01-31',
    leaseTerms: FILLED_LEASE_NOTICE_TERMS,
    ...over,
  };
  return { contract_type: 'lease', fields, signing_method: 'online' } as unknown as Contract;
}

const both = (c: Contract) => [missingFieldsForSendOf(c), missingFieldsOf(c)];

describe('住宅租賃契約 v7 的送簽前檢查', () => {
  it('新建的草稿綁 v7；欄位與選擇都齊了就沒有缺漏', () => {
    expect((lease().fields as LeaseContractFields).templateVersion).toBe(7);
    for (const missing of both(lease())) expect(missing).toEqual([]);
  });

  it('公告要雙方選的項目沒選時，一項一項列出', () => {
    const L = LEASE_NOTICE_TERM_LABELS;
    for (const missing of both(lease({ leaseTerms: undefined }))) {
      expect(missing).toEqual([L.restoreOnReturn, L.earlyTermination, L.electronicNotice, L.notarization]);
    }
  });

  it('押金超過二個月租金、租期少於三十日時擋下，文字和包租、轉租相同', () => {
    const over = lease({ rent: 30000, deposit: 90000, startDate: '2027-02-01', endDate: '2027-02-20' });
    const expected = ['租期（不得少於三十日）', '押金（最高不得超過二個月租金）'];
    for (const missing of both(over)) expect(missing).toEqual(expected);
    const f = over.fields as LeaseContractFields;
    expect(noticeLimitIssues(f)).toEqual(expected);
    for (const type of ['master_lease', 'sublease'] as const) {
      const family = { contract_type: type, fields: { ...initialFieldsFor(type, { property: PROPERTY }), ...f } } as unknown as Contract;
      expect(missingFieldsOf(family)).toEqual(expect.arrayContaining(expected));
    }
  });

  it('剛好二個月押金、三十日租期可以送簽', () => {
    for (const missing of both(lease({ rent: 30000, deposit: 60000, startDate: '2027-02-01', endDate: '2027-03-02' }))) expect(missing).toEqual([]);
  });

  it('v6 的草稿不加新的檢查：沒有選擇項目、押金三個月、租期二十日也照舊', () => {
    const v6 = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE_V6 }), leaseTerms: undefined, deposit: 90000, rent: 30000, endDate: '2027-02-20' });
    for (const missing of both(v6)) expect(missing).toEqual([]);
  });
});
