import { describe, expect, it } from 'vitest';
import type { ContractType } from '../labels';
import type { ContractRoutingConditions } from '../types';
import { routeSignatures, routingFactsOf, type SignatureRoute } from './index';
import {
  convertLegacyRouting,
  isLegacyRoutingSnapshot,
  legacyCaseKindOf,
  routingIsMasterLease,
  withCurrentRouting,
  type LegacyRoutingSnapshot,
} from './legacy-routing-snapshot';

// 舊合約快照的轉接（MIL-203，ADR-0006）。2026-11-28 以前建立的合約存舊形狀，不改寫，讀取時換成新形狀。
// 期望值寫成字面值，對照 ADR-0030 決議 2 的表格與 migration 0077 的回填規則。

const legacy = (
  businessType: LegacyRoutingSnapshot['businessType'],
  lesseeIsMasterLessor = false,
  brokerMediated = false,
): LegacyRoutingSnapshot => ({ businessType, lesseeIsMasterLessor, brokerMediated });

describe('legacyCaseKindOf：舊欄位換成案件種類（ADR-0030 決議 2）', () => {
  it.each([
    { name: '自管租賃案件，承租人不是包租業者', kind: 'lease', businessType: 'self_managed', lessee: false, expected: 'lease' },
    { name: '代管租賃案件', kind: 'lease', businessType: 'managed', lessee: false, expected: 'lease' },
    { name: '委託管理案件', kind: 'management', businessType: null, lessee: false, expected: 'management' },
    { name: '自管租賃案件，承租人是包租業者，歸為包租案件', kind: 'lease', businessType: 'self_managed', lessee: true, expected: 'master_lease' },
    { name: '舊的業務類型值 master_lease，歸為轉租案件', kind: 'lease', businessType: 'master_lease', lessee: false, expected: 'sublease' },
  ] as const)('$name → $expected', ({ kind, businessType, lessee, expected }) => {
    expect(legacyCaseKindOf({ kind, businessType, lesseeIsMasterLessor: lessee })).toBe(expected);
  });

  it('代管租賃案件的承租人是包租業者時，仍是租賃案件（ADR-0030 決議 2 沒有這一列）', () => {
    expect(legacyCaseKindOf({ kind: 'lease', businessType: 'managed', lesseeIsMasterLessor: true })).toBe('lease');
  });

  it('舊值 master_lease 時，承租人旗標不改變結果', () => {
    expect(legacyCaseKindOf({ kind: 'lease', businessType: 'master_lease', lesseeIsMasterLessor: true })).toBe('sublease');
  });

  it('租賃案件沒有業務類型時丟錯', () => {
    expect(() => legacyCaseKindOf({ kind: 'lease', businessType: null, lesseeIsMasterLessor: false })).toThrow();
  });
});

describe('isLegacyRoutingSnapshot：只認三個欄位齊全的舊形狀', () => {
  it('舊形狀', () => {
    expect(isLegacyRoutingSnapshot(legacy('master_lease'))).toBe(true);
    expect(isLegacyRoutingSnapshot(legacy('self_managed', true, true))).toBe(true);
  });

  it('新形狀、缺欄位與其他值都不是', () => {
    expect(isLegacyRoutingSnapshot({ caseKind: 'sublease', brokerMediated: false })).toBe(false);
    expect(isLegacyRoutingSnapshot({ businessType: 'managed' })).toBe(false);
    expect(isLegacyRoutingSnapshot({ ...legacy('managed'), businessType: 'rent' })).toBe(false);
    expect(isLegacyRoutingSnapshot(null)).toBe(false);
    expect(isLegacyRoutingSnapshot('self_managed')).toBe(false);
  });
});

describe('convertLegacyRouting：舊快照換成新形狀', () => {
  const rows: [string, ContractType, LegacyRoutingSnapshot, ContractRoutingConditions][] = [
    ['租賃合約，自管', 'lease', legacy('self_managed'), { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false }],
    ['租賃合約，代管，居間', 'lease', legacy('managed', false, true), { caseKind: 'lease', businessType: 'managed', brokerMediated: true }],
    ['租賃合約，舊值 master_lease 是轉租案件', 'lease', legacy('master_lease'), { caseKind: 'sublease', brokerMediated: false }],
    ['租賃合約，承租人是包租業者是包租案件', 'lease', legacy('self_managed', true), { caseKind: 'master_lease', brokerMediated: false }],
    ['委託管理合約', 'management', legacy('managed'), { caseKind: 'management', brokerMediated: false }],
    ['包租合約：案件種類由合約類型決定，舊欄位不看', 'master_lease', legacy('managed', false, true), { caseKind: 'master_lease', brokerMediated: true }],
    ['轉租合約：案件種類由合約類型決定，舊欄位不看', 'sublease', legacy('self_managed', true), { caseKind: 'sublease', brokerMediated: false }],
  ];

  it.each(rows)('%s', (_name, contractType, snapshot, expected) => {
    expect(convertLegacyRouting(contractType, snapshot)).toEqual({ ok: true, routing: expected });
  });

  it.each([
    ['租賃合約，代管且承租人是包租業者', 'lease', legacy('managed', true), '代管、承租人是包租業者'],
    ['租賃合約，舊值 master_lease 且承租人是包租業者', 'lease', legacy('master_lease', true), '包租、承租人是包租業者'],
    ['委託管理合約，自管', 'management', legacy('self_managed'), '委託管理合約、自管'],
    ['委託管理合約，舊值 master_lease', 'management', legacy('master_lease'), '委託管理合約、包租'],
  ] as const)('欄位互相矛盾換不成新形狀：%s', (_name, contractType, snapshot, description) => {
    expect(convertLegacyRouting(contractType, snapshot)).toEqual({ ok: false, description });
  });
});

describe('withCurrentRouting：讀合約時換成新形狀，不改資料庫的列', () => {
  it('舊快照換成新形狀，其他欄位不動', () => {
    const fields = { rent: 20000, routing: legacy('master_lease', false, true) };
    expect(withCurrentRouting('lease', fields)).toEqual({ rent: 20000, routing: { caseKind: 'sublease', brokerMediated: true } });
    // 輸入物件本身不被改
    expect(fields.routing).toEqual(legacy('master_lease', false, true));
  });

  it('新形狀與沒有分流條件原樣回傳', () => {
    const current = { routing: { caseKind: 'lease', businessType: 'managed', brokerMediated: false } };
    expect(withCurrentRouting('lease', current)).toBe(current);
    const none: { rent: number; routing?: unknown } = { rent: 1 };
    expect(withCurrentRouting('lease', none)).toBe(none);
  });

  it('換不成新形狀的舊快照原樣回傳，由 routingFactsOf 回報規則表沒有定義', () => {
    const contradictory = { routing: legacy('managed', true) };
    expect(withCurrentRouting('lease', contradictory)).toBe(contradictory);
    expect(routingFactsOf('lease', contradictory.routing)).toMatchObject({ ok: false, code: 'undefined_combination' });
  });
});

describe('舊快照與換出來的新形狀，簽署序列相同', () => {
  const idsOf = (route: SignatureRoute): string[] => {
    if (route.kind !== 'sequence') throw new Error(`預期有簽署序列，實際是 ${route.kind}`);
    return route.plan.seats.map((s) => s.ruleId);
  };
  const routeOf = (contractType: ContractType, stored: unknown) => {
    const resolved = routingFactsOf(contractType, stored);
    if (!resolved.ok) throw new Error(resolved.reason);
    return routeSignatures(resolved.facts);
  };

  const rows: [string, ContractType, LegacyRoutingSnapshot][] = [
    ['租賃自管', 'lease', legacy('self_managed')],
    ['租賃代管', 'lease', legacy('managed')],
    ['轉租（舊值 master_lease）', 'lease', legacy('master_lease')],
    ['包租（承租人是包租業者）', 'lease', legacy('self_managed', true)],
    ['轉租，居間', 'lease', legacy('master_lease', false, true)],
    ['委託管理', 'management', legacy('managed')],
    ['包租合約', 'master_lease', legacy('self_managed', true)],
    ['轉租合約', 'sublease', legacy('master_lease')],
  ];

  it.each(rows)('%s', (_name, contractType, snapshot) => {
    const converted = convertLegacyRouting(contractType, snapshot);
    if (!converted.ok) throw new Error(converted.description);
    expect(idsOf(routeOf(contractType, converted.routing))).toEqual(idsOf(routeOf(contractType, snapshot)));
  });
});

describe('routingIsMasterLease：舊合約遷移成案件時用', () => {
  it('舊形狀看承租人旗標，新形狀看案件種類', () => {
    expect(routingIsMasterLease(legacy('self_managed', true))).toBe(true);
    expect(routingIsMasterLease(legacy('self_managed', false))).toBe(false);
    expect(routingIsMasterLease({ caseKind: 'master_lease', brokerMediated: false })).toBe(true);
    expect(routingIsMasterLease({ caseKind: 'sublease', brokerMediated: false })).toBe(false);
  });

  it('沒有分流條件視為否', () => {
    expect(routingIsMasterLease(undefined)).toBe(false);
    expect(routingIsMasterLease(null)).toBe(false);
  });
});

describe('routingFactsOf：新形狀', () => {
  it('租賃合約的新形狀換成分流事實', () => {
    expect(routingFactsOf('lease', { caseKind: 'lease', businessType: 'managed', brokerMediated: true })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'lease', businessType: 'managed', brokerMediated: true },
    });
    expect(routingFactsOf('lease', { caseKind: 'master_lease', brokerMediated: false })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'master_lease', brokerMediated: false },
    });
  });

  it('形狀不對回 invalid_shape：租賃案件沒有業務類型、其他案件帶業務類型、不認得的案件種類', () => {
    for (const stored of [
      { caseKind: 'lease', brokerMediated: false },
      { caseKind: 'sublease', businessType: 'managed', brokerMediated: false },
      { caseKind: 'rental', brokerMediated: false },
      { caseKind: 'lease', businessType: 'master_lease', brokerMediated: false },
    ]) {
      expect(routingFactsOf('lease', stored)).toMatchObject({ ok: false, code: 'invalid_shape' });
    }
  });

  it('矛盾的新形狀回 undefined_combination：委託管理合約配租賃案件，租賃合約配委託管理案件', () => {
    expect(routingFactsOf('management', { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false })).toMatchObject({
      ok: false,
      code: 'undefined_combination',
    });
    expect(routingFactsOf('lease', { caseKind: 'management', brokerMediated: false })).toMatchObject({
      ok: false,
      code: 'undefined_combination',
    });
  });

  it('包租合約與轉租合約：案件種類由合約類型決定，快照只提供居間', () => {
    expect(routingFactsOf('master_lease', { caseKind: 'lease', businessType: 'managed', brokerMediated: true })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'master_lease', brokerMediated: true },
    });
  });
});
