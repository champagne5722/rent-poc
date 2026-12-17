import { describe, expect, it } from 'vitest';
import { HOST_ORG_KINDS_FOR_CASE_KIND, isStatutoryCaseKind, STATUTORY_CASE_KINDS } from './case-kind';

// ADR-0030 決議 1 的案件種類。資料庫的約束在 pg/case-kind-schema.test.ts。
describe('案件種類（ADR-0030）', () => {
  it('資料上有五個種類', () => {
    expect([...STATUTORY_CASE_KINDS]).toEqual(['lease', 'management', 'master_lease', 'sublease', 'letting_mandate']);
  });

  it('isStatutoryCaseKind 只認四個值', () => {
    expect(isStatutoryCaseKind('sublease')).toBe(true);
    expect(isStatutoryCaseKind('self_managed')).toBe(false);
    expect(isStatutoryCaseKind(null)).toBe(false);
  });

  it('主辦組織：租賃案件兩種組織都能辦，其餘四種只有執業主體組織', () => {
    expect(HOST_ORG_KINDS_FOR_CASE_KIND).toEqual({
      lease: ['owner', 'practice'],
      management: ['practice'],
      master_lease: ['practice'],
      sublease: ['practice'],
      letting_mandate: ['practice'],
    });
  });
});
