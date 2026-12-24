import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEMPLATE,
  DEFAULT_TEMPLATE_V4,
  DEFAULT_TEMPLATE_V6,
  SUBLEASE_TEMPLATE,
  bindTemplate,
} from './clause-library';
import { buildContractClauses, extraClauseLabel, reviewDeliveryText, usesReviewClause, usesRightsScope } from './contract-clauses';
import { isLegalReviewed } from './template-registry';
import { buildSubleaseClauses } from './sublease-clauses';
import type { LeaseContractFields, SubleaseContractFields } from './types';

// 契約審閱期條文（MIL-242）：租賃範本 v5 起第一條是契約審閱期，形狀與轉租的第一條相同，並印交付日。
// v7 起條文改依公告逐點撰寫（#1335，lease-notice/clauses.test.ts），這裡測 v5、v6 的條文，已建立的合約照舊。
// 轉租與委託管理的第一條已經存在。轉租有交付日時多印一句，沒有時條文不變。委託管理在 management-notice-clauses.test.ts。

const LEASE_BASE = {
  propertyName: '測試物件',
  propertyAddress: '台北市中正區測試路 1 號',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  landlordName: '王大明',
  landlordEmail: 'landlord@example.com',
  tenantName: '李小華',
  tenantEmail: 'tenant@example.com',
  rent: 25000,
  deposit: 50000,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  payDay: 5,
  extra: '',
};

const lease = (template = DEFAULT_TEMPLATE_V6, ids: string[] = []): LeaseContractFields => ({
  ...LEASE_BASE,
  ...bindTemplate(ids, { template }),
});

const SUBLEASE: SubleaseContractFields = {
  landlordName: '甲租賃住宅管理股份有限公司',
  landlordEmail: 'ops@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '台北市信義區松仁路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2027-12-31',
  payDay: 10,
  extra: '',
  masterLeaseStart: '2027-01-01',
  masterLeaseEnd: '2029-12-31',
  ...bindTemplate([], { template: SUBLEASE_TEMPLATE, library: [] }),
};

describe('租賃範本 v5 起：第一條契約審閱期', () => {
  it('目前的範本是 v7；v5 起印審閱期條文，v4 以下不印', () => {
    expect(DEFAULT_TEMPLATE.version).toBe(7);
    expect(usesReviewClause(lease())).toBe(true);
    expect(usesReviewClause(lease(DEFAULT_TEMPLATE_V4))).toBe(false);
    expect(usesReviewClause({})).toBe(false);
    // v5 仍印權利範圍
    expect(usesRightsScope(lease())).toBe(true);
  });

  it('第一條的標題與文字：攜回審閱、至少三日、不得要求拋棄、印交付日', () => {
    const [first] = buildContractClauses(lease(), '2026-11-29');
    expect(first.title).toBe('第一條　契約審閱期');
    expect(first.body.split('\n')).toEqual([
      '本契約於承租人簽署前，承租人得攜回審閱，契約審閱期間至少三日。',
      '出租人不得要求承租人拋棄審閱期間。',
      '本契約全文於 2026 年 11 月 29 日提供予承租人。',
    ]);
  });

  it('沒有交付日時不印「提供予」那一句，不印底線', () => {
    const [first] = buildContractClauses(lease());
    expect(first.body.split('\n')).toHaveLength(2);
    expect(first.body).not.toContain('提供予');
    expect(first.body).not.toContain('＿');
  });

  it('形狀與轉租的第一條相同：同樣的三句，只有稱謂不同', () => {
    const lessee = buildContractClauses(lease(), '2026-11-29')[0].body.split('\n');
    const sublease = buildSubleaseClauses(SUBLEASE, '2026-11-29')[0].body.split('\n');
    expect(lessee).toHaveLength(3);
    expect(sublease).toHaveLength(3);
    // 三句各自的結尾相同
    expect(lessee[0].endsWith('契約審閱期間至少三日。')).toBe(true);
    expect(sublease[0].endsWith('契約審閱期間至少三日。')).toBe(true);
    expect(lessee[1]).toMatch(/不得要求承租人拋棄審閱期間。$/);
    expect(sublease[1]).toMatch(/不得要求承租人拋棄審閱期間。$/);
    expect(lessee[2]).toBe('本契約全文於 2026 年 11 月 29 日提供予承租人。');
    expect(sublease[2]).toBe('本契約全文於 2026 年 11 月 29 日提供予承租人。');
  });

  it('其餘條文不變，只是條號往後推一號', () => {
    const v5 = buildContractClauses(lease());
    const v4 = buildContractClauses(lease(DEFAULT_TEMPLATE_V4));
    expect(v5).toHaveLength(v4.length + 1);
    expect(v5.slice(1).map((c) => c.body)).toEqual(v4.map((c) => c.body));
    expect(v5.slice(1).map((c) => c.title.replace(/^第.+條　/, ''))).toEqual(v4.map((c) => c.title.replace(/^第.+條　/, '')));
    expect(v5[1].title).toBe('第二條　租賃標的');
    expect(v5[v5.length - 1].title).toBe('第十條　契約份數與效力');
  });

  it('其他約定事項的條號跟著多一條', () => {
    expect(extraClauseLabel(lease())).toBe('第九條');
    expect(extraClauseLabel(lease(DEFAULT_TEMPLATE_V6, ['pet', 'utilities']))).toBe('第十一條');
    const clauses = buildContractClauses(lease(DEFAULT_TEMPLATE_V6, ['pet', 'utilities']));
    expect(clauses.find((c) => c.title.endsWith('其他約定事項'))!.title).toBe('第十一條　其他約定事項');
  });

  it('甲方乙方稱謂的舊版範本不受影響：v2 以下不印審閱期', () => {
    const v2 = { ...LEASE_BASE, templateId: DEFAULT_TEMPLATE.id, templateVersion: 2 } as LeaseContractFields;
    expect(buildContractClauses(v2, '2026-11-29').some((c) => c.title.includes('審閱'))).toBe(false);
  });

  it('條文改動後法務審閱的旗標是未審閱（待法務確認）', () => {
    expect(DEFAULT_TEMPLATE.legalReviewed).toBe(false);
    expect(isLegalReviewed('lease', lease())).toBe(false);
  });
});

describe('轉租第一條的交付日', () => {
  it('有交付日時多印一句，原本兩句不變', () => {
    const before = buildSubleaseClauses(SUBLEASE)[0].body.split('\n');
    const after = buildSubleaseClauses(SUBLEASE, '2027-01-05')[0].body.split('\n');
    expect(after.slice(0, 2)).toEqual(before);
    expect(after[2]).toBe('本契約全文於 2027 年 01 月 05 日提供予承租人。');
  });

  it('沒有交付日時條文與原本逐字相同（已簽的合約不變）', () => {
    expect(buildSubleaseClauses(SUBLEASE)[0].body.split('\n')).toHaveLength(2);
    expect(buildSubleaseClauses(SUBLEASE, null)).toEqual(buildSubleaseClauses(SUBLEASE));
  });
});

describe('reviewDeliveryText', () => {
  it('印日期與收件的人，沒有交付日回空字串', () => {
    expect(reviewDeliveryText('承租人', '2026-11-29')).toBe('本契約全文於 2026 年 11 月 29 日提供予承租人。');
    expect(reviewDeliveryText('承租人', null)).toBe('');
    expect(reviewDeliveryText('承租人', undefined)).toBe('');
  });
});
