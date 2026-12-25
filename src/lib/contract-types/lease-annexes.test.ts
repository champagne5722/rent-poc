import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE, LEASE_TEMPLATE_V7, bindTemplate } from '../clause-library';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '../lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '../lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '../lease-payment-terms/fixtures';
import type { Contract, LeaseContractFields } from '../types';
import { initialFieldsFor, missingFieldsForSendOf, missingFieldsOf } from './index';

// 住宅租賃契約書範本 v7 的附件一與附件三進送簽前檢查（#1338）。接縫是合約類型的缺漏檢查（missingFieldsOf、missingFieldsForSendOf）。
// v6 以下的合約不檢查這兩份附件（ADR-0005）。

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
    // 租金支付、費用與稅費（#1336）也填好，這裡只看附件
    paymentTerms: FILLED_LEASE_PAYMENT_TERMS,
    // 租賃標的與當事人聯絡資料也填好（#1337）
    ...FILLED_LEASE_PREMISES_FIELDS,
    conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
    tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
    ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
    ...over,
  };
  return { id: '01HZ0000000000000000ABCDEF', status: 'draft', contract_type: 'lease', fields } as unknown as Contract;
}
const both = (c: Contract) => [missingFieldsForSendOf(c), missingFieldsOf(c)];

describe('v7：兩份附件沒填完的項目列在送簽前還差', () => {
  it('兩份附件都填好就沒有缺漏', () => {
    for (const missing of both(lease())) expect(missing).toEqual([]);
  });

  it('還沒填附件一：逐項列出「現況確認書第 N 項…」；附件三只差修繕聯絡方式', () => {
    for (const missing of both(lease({ conditionAnnex: undefined, tenantRepairAnnex: undefined }))) {
      expect(missing).toContain('現況確認書請填填表日期');
      expect(missing).toContain('現況確認書第 9 項請選供水及排水是否正常');
      expect(missing.filter((m) => m.startsWith('附件三'))).toEqual(['附件三請選修繕聯絡方式']);
    }
  });

  it('附件三沒有任何一列不算缺漏', () => {
    for (const missing of both(lease({ tenantRepairAnnex: { ...FILLED_TENANT_REPAIR_ANNEX, rows: [] } }))) expect(missing).toEqual([]);
  });

  it('設備表裡改成承租人修的設備要選範圍', () => {
    const equipmentAnnex = [{ movableId: '01MVB0000000000000BHVEJFK1', provider: 'host' as const, name: '燈泡', quantity: 6, repair: 'tenant' as const, note: '' }];
    for (const missing of both(lease({ equipmentAnnex }))) {
      expect(missing).toEqual(['附件三請填明細表的填表日期', '附件三請選設備附件第 1 列「燈泡」屬於哪一個租賃住宅範圍']);
    }
  });
});

describe('v6 的租賃合約不檢查兩份附件', () => {
  it('沒有附件一、附件三也沒有缺漏', () => {
    const v6 = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE }), leaseTerms: undefined, conditionAnnex: undefined, tenantRepairAnnex: undefined });
    for (const missing of both(v6)) expect(missing).toEqual([]);
  });
});
