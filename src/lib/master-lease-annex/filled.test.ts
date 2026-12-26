import { describe, expect, it } from 'vitest';
import { contractTypeDefinition } from '../contract-types';
import type { MasterLeaseContractFields } from '../types';
import { FILLED_MASTER_ANNEXES } from './filled.fixture';

// 包租契約書範本 v4 的送簽檢核（#855，ADR-0112 決議 5）。接縫是合約類型定義的 missingFieldsForSend。

const definition = contractTypeDefinition('master_lease');
const base = {
  ...(definition.initialFields({ property: { id: 'P1', rental_unit_id: 'U1', name: '整戶', address: '台北市大安區某路 1 號', type: '整層住家', size: 20, default_rent: 30000, note: '' } } as never) as MasterLeaseContractFields),
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '乙公司',
  tenantEmail: 'b@example.com',
  propertyName: '整戶',
  propertyAddress: '台北市大安區某路 1 號',
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  rent: 30000,
  deposit: 60000,
  payDay: 5,
  // 包租業的代表人姓名送簽前必填（#1287）
  terms: { partyB: { representative: '王代表' } },
} as MasterLeaseContractFields;
const missing = (fields: Partial<MasterLeaseContractFields>) => definition.missingFieldsForSend({ ...base, ...fields } as never);
const missingWith = (fields: Partial<MasterLeaseContractFields>, signingMethod: 'online' | 'paper' | undefined) => definition.missingFieldsForSend({ ...base, ...fields } as never, { signingMethod });

describe('包租契約書 v4 的送簽檢核', () => {
  it('範本 v4 的草稿：立約日一律要填，附件一與附件三是空的', () => {
    const issues = missing({ templateVersion: 4 }).join('、');
    expect(issues).toContain('立約日');
    for (const signingMethod of ['online', 'paper'] as const) expect(missingWith({ templateVersion: 4 }, signingMethod)).toContain('立約日');
    expect(issues).toContain('現況確認書第 5 項');
    expect(issues).toContain('附件三請至少填一項');
  });

  it('立約日、附件一與附件三都填完：能送簽', () => {
    expect(missing({ ...FILLED_MASTER_ANNEXES, templateVersion: 4 })).toEqual([]);
    expect(missingWith(FILLED_MASTER_ANNEXES, 'paper')).toEqual([]);
  });

  it('附件二由契約帶出，契約缺的不重複列；一部轉租沒有位置說明時列出附件二的缺漏', () => {
    expect(missing({ ...FILLED_MASTER_ANNEXES, landlordName: '' }).filter((m) => m.startsWith('附件二'))).toEqual([]);
    expect(missing({ ...FILLED_MASTER_ANNEXES, terms: { ...base.terms, scope: 'part', scopeNote: '' } }).join('、')).toContain('位置說明');
  });

  it.each([4, 5])('v%i 附件三各區的「其他」填了內容、備註沒寫是什麼設備：列為缺漏；寫了就能送簽（#1316）', (templateVersion) => {
    const withOther = (note: string) =>
      missing({
        ...FILLED_MASTER_ANNEXES,
        templateVersion,
        repairAnnex: { ...FILLED_MASTER_ANNEXES.repairAnnex!, entries: { '客餐廳及臥室:其他': { quantity: '1', handover: 'as_is', damage: 'lessor', cost: 'lessor', note } } },
      });
    expect(withOther('')).toEqual(['附件三「客餐廳及臥室 其他」請在備註寫明是什麼設備或設施']);
    expect(withOther('曬衣架')).toEqual([]);
  });

  it('綁 v3 的舊草稿不檢查附件', () => {
    expect(missing({ templateVersion: 3, contractDate: undefined, conditionAnnex: undefined, repairAnnex: undefined })).toEqual([]);
  });
});

describe('包租契約書 v5 的立約日（#1315）', () => {
  it('新建的包租合約用 v5，立約日是空的', () => expect(base).toMatchObject({ templateVersion: 5, contractDate: '' }));

  it('線上簽署：不要求立約日，也不列為缺項；附件二也不要求', () => {
    expect(missingWith({ ...FILLED_MASTER_ANNEXES, contractDate: '' }, 'online')).toEqual([]);
  });

  it('還沒選簽署方式：不要求立約日（#1137）', () => {
    expect(missingWith({ ...FILLED_MASTER_ANNEXES, contractDate: '' }, undefined)).toEqual([]);
  });

  it('紙本簽署：沒填立約日時列為缺項', () => {
    expect(missingWith({ ...FILLED_MASTER_ANNEXES, contractDate: '' }, 'paper')).toEqual(['立約日']);
  });
});
