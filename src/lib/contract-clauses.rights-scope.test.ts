import { describe, expect, it } from 'vitest';
import { bindTemplate, DEFAULT_TEMPLATE_V2, DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V4 } from './clause-library';
import { buildContractClauses, rightsScopeText, usesRightsScope } from './contract-clauses';
import type { LeaseContractFields, RightsScope } from './types';

// 租賃合約的權利範圍（MIL-226）：範本 v4 起印在「租賃標的」條，v3 以下與已簽的合約條文不變。
// 本檔用 v4 驗證，因為 v5 起第一條是契約審閱期（MIL-242），「租賃標的」變成第二條。

const base = {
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

const withVersion = (template: typeof DEFAULT_TEMPLATE_V4, rightsScope?: RightsScope): LeaseContractFields => ({
  ...base,
  ...bindTemplate([], { template }),
  ...(rightsScope ? { rightsScope } : {}),
});

const targetClause = (f: LeaseContractFields) => buildContractClauses(f)[0];
const HALF: RightsScope = { kind: 'share', num: 1, den: 2 };
const WHOLE: RightsScope = { kind: 'whole' };

describe('租賃標的條的權利範圍', () => {
  it('範本 v4 起才印（目前的範本 v5 也印）', () => {
    expect(DEFAULT_TEMPLATE_V4.version).toBe(4);
    expect(usesRightsScope(withVersion(DEFAULT_TEMPLATE_V4))).toBe(true);
    expect(usesRightsScope(withVersion(DEFAULT_TEMPLATE_V3))).toBe(false);
    expect(usesRightsScope(withVersion(DEFAULT_TEMPLATE_V2))).toBe(false);
    expect(usesRightsScope({})).toBe(false);
  });

  it('v4 單獨所有：印「全部」', () => {
    const clause = targetClause(withVersion(DEFAULT_TEMPLATE_V4, WHOLE));
    expect(clause.title).toBe('第一條　租賃標的');
    expect(clause.body).toBe(
      '出租人將其所有之房屋（下稱本房屋）出租予承租人使用。本房屋座落於：台北市中正區測試路 1 號（測試物件），型態為整層住家，面積約 25 坪。出租人就本房屋之權利範圍為全部。',
    );
  });

  it('v4 共有：印出面簽約人的應有部分，寫法是「N分之M」', () => {
    expect(targetClause(withVersion(DEFAULT_TEMPLATE_V4, HALF)).body).toContain('出租人就本房屋之權利範圍為2分之1。');
    expect(rightsScopeText({ kind: 'share', num: 3, den: 8 })).toBe('8分之3');
  });

  it('v4 沒有權利範圍欄位（沒有所有權部的舊物件）：條文與 v3 逐字相同', () => {
    expect(buildContractClauses(withVersion(DEFAULT_TEMPLATE_V4))).toEqual(buildContractClauses(withVersion(DEFAULT_TEMPLATE_V3)));
  });

  it('v3、v2 與沒綁版本的舊合約：有欄位也不印，條文逐字不變', () => {
    for (const template of [DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V2]) {
      expect(buildContractClauses(withVersion(template, HALF))).toEqual(buildContractClauses(withVersion(template)));
    }
    const unbound = { ...base, rightsScope: HALF } as LeaseContractFields;
    expect(buildContractClauses(unbound)).toEqual(buildContractClauses({ ...base } as LeaseContractFields));
  });

  it('其餘條文不變：只有第一條多一句', () => {
    const withScope = buildContractClauses(withVersion(DEFAULT_TEMPLATE_V4, HALF));
    const without = buildContractClauses(withVersion(DEFAULT_TEMPLATE_V4));
    expect(withScope.slice(1)).toEqual(without.slice(1));
    expect(withScope[0].title).toBe(without[0].title);
  });
});
