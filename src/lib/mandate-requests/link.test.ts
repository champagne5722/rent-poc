import { describe, expect, it } from 'vitest';
import { STATUTORY_CASE_KINDS } from '../cases/case-kind';
import { CASE_UNIT_RELATIONS, isPrimaryCase, PRIMARY_CASE_KIND_OF, requestMayLinkCase } from './link';
import { LINK_CASES } from './link-cases';
import { MANDATE_REQUEST_KINDS } from './status';

// 申請種類與案件種類的對應（MIL-239）。與資料庫的對照在 src/lib/pg/request-case-link.test.ts，兩邊跑同一份 LINK_CASES。

describe('requestMayLinkCase：共用案例', () => {
  it.each(LINK_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(requestMayLinkCase(c.requestKind, { caseKind: c.caseKind, businessType: c.businessType }, c.unitRelation)).toBe(c.expected);
  });

  it('案例的名稱不重複', () => {
    expect(new Set(LINK_CASES.map((c) => c.name)).size).toBe(LINK_CASES.length);
  });

  it('案例涵蓋申請種類、案件種類與單位關係的每一種組合（租賃案件的業務類型兩種都有）', () => {
    const seen = new Set(LINK_CASES.map((c) => `${c.requestKind}|${c.caseKind}|${c.businessType}|${c.unitRelation}`));
    for (const requestKind of MANDATE_REQUEST_KINDS) {
      for (const caseKind of STATUTORY_CASE_KINDS) {
        for (const businessType of caseKind === 'lease' ? (['self_managed', 'managed'] as const) : ([null] as const)) {
          for (const relation of CASE_UNIT_RELATIONS) {
            expect(seen.has(`${requestKind}|${caseKind}|${businessType}|${relation}`), `${requestKind}|${caseKind}|${businessType}|${relation}`).toBe(true);
          }
        }
      }
    }
  });

  it('能連的組合：委託管理與包租各連兩種案件，委託租賃只連一種', () => {
    for (const requestKind of MANDATE_REQUEST_KINDS) {
      const linkable = new Set(LINK_CASES.filter((c) => c.requestKind === requestKind && c.expected).map((c) => c.caseKind));
      expect(linkable.size, requestKind).toBe(requestKind === 'letting_mandate' ? 1 : 2);
    }
  });
});

describe('申請的主要案件種類', () => {
  it('每種申請看同名的案件', () => {
    expect(PRIMARY_CASE_KIND_OF).toEqual({ management: 'management', master_lease: 'master_lease', letting_mandate: 'letting_mandate' });
    expect(isPrimaryCase('management', 'management')).toBe(true);
    expect(isPrimaryCase('management', 'lease')).toBe(false);
    expect(isPrimaryCase('master_lease', 'master_lease')).toBe(true);
    expect(isPrimaryCase('master_lease', 'sublease')).toBe(false);
  });

  it('主要案件一定能連到自己的申請（申請含的單位）', () => {
    for (const requestKind of MANDATE_REQUEST_KINDS) {
      expect(requestMayLinkCase(requestKind, { caseKind: PRIMARY_CASE_KIND_OF[requestKind], businessType: null }, 'request_unit')).toBe(true);
    }
  });
});
