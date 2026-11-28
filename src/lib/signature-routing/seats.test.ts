import { describe, expect, it } from 'vitest';
import type { ContractRoutingConditions } from '../types';
import type { LegacyRoutingSnapshot } from './legacy-routing-snapshot';
import { evaluateRouting, hasPractitionerSeat, partyOnlySeats, printOrder, routingInputError } from './seats';

describe('printOrder（簽署序列換成印列順序）', () => {
  it('印列順序固定為甲方、乙方、執業人員，與簽署順序無關', () => {
    const result = evaluateRouting({ caseKind: 'sublease', brokerMediated: true });
    if (!result.ok) throw new Error(result.reason);
    expect(result.seats.map((s) => s.role)).toEqual(['party_b', 'practitioner', 'party_a', 'practitioner']);
    expect(printOrder(result.seats).map((s) => s.label)).toEqual([
      '出租人',
      '承租人',
      '執業人員（租賃住宅管理人員）',
      '執業人員（不動產經紀人）',
    ]);
  });

  it('兩方序列印成甲方、乙方', () => {
    const result = evaluateRouting(undefined);
    if (!result.ok) throw new Error(result.reason);
    expect(printOrder(result.seats).map((s) => s.role)).toEqual(['party_a', 'party_b']);
  });
});

describe('routingInputError（存草稿時檢查分流條件的形狀）', () => {
  it('沒有帶分流條件、形狀正確的值都通過', () => {
    expect(routingInputError(undefined)).toBeNull();
    expect(routingInputError({ caseKind: 'sublease', brokerMediated: true })).toBeNull();
  });

  it('規則未定義的組合只是不能往下走，草稿仍可保存', () => {
    expect(routingInputError({ businessType: 'managed', lesseeIsMasterLessor: true, brokerMediated: false })).toBeNull();
  });

  it('缺鍵、型別不對、不認得的業務類型都回傳原因', () => {
    expect(routingInputError({ businessType: 'managed' })).toContain('分流條件');
    expect(routingInputError({ businessType: 'rent', lesseeIsMasterLessor: false, brokerMediated: false })).toContain('分流條件');
    expect(routingInputError('self_managed')).toContain('分流條件');
    expect(routingInputError(null)).toContain('分流條件');
  });
});

/** 案件種類的分流條件（新形狀）。 */
const routing = (
  kind: 'lease' | 'managed' | 'master_lease' | 'sublease' = 'lease',
  brokerMediated = false,
): ContractRoutingConditions =>
  kind === 'lease' || kind === 'managed'
    ? { caseKind: 'lease', businessType: kind === 'managed' ? 'managed' : 'self_managed', brokerMediated }
    : { caseKind: kind, brokerMediated };

/** 2026-11-28 以前建立的合約存的舊形狀，仍讀得動（MIL-203）。 */
const legacy = (patch: Partial<LegacyRoutingSnapshot> = {}): LegacyRoutingSnapshot => ({
  businessType: 'self_managed',
  lesseeIsMasterLessor: false,
  brokerMediated: false,
  ...patch,
});

function seatsOf(stored: unknown) {
  const result = evaluateRouting(stored);
  if (!result.ok) throw new Error(`預期有簽署序列，實際被擋下：${result.reason}`);
  return result.seats;
}

describe('evaluateRouting（分流條件換成畫面用的簽署序列）', () => {
  it('沒有分流條件的合約視為自管租賃合約：乙方、甲方', () => {
    expect(seatsOf(undefined).map((s) => s.role)).toEqual(['party_b', 'party_a']);
  });

  it('包租：乙方、執業人員、甲方', () => {
    expect(seatsOf(routing('sublease')).map((s) => s.role)).toEqual(['party_b', 'practitioner', 'party_a']);
    expect(seatsOf(legacy({ businessType: 'master_lease' })).map((s) => s.role)).toEqual(['party_b', 'practitioner', 'party_a']);
  });

  it('自管且承租人是包租業者：甲方、執業人員、乙方', () => {
    expect(seatsOf(routing('master_lease')).map((s) => s.role)).toEqual(['party_a', 'practitioner', 'party_b']);
    expect(seatsOf(legacy({ lesseeIsMasterLessor: true })).map((s) => s.role)).toEqual(['party_a', 'practitioner', 'party_b']);
  });

  it('包租加經紀業者居間：經紀人排在最後，與管理人員是兩個不同席位', () => {
    const seats = seatsOf(routing('sublease', true));
    expect(seats.map((s) => s.role)).toEqual(['party_b', 'practitioner', 'party_a', 'practitioner']);
    expect(new Set(seats.map((s) => s.ruleId)).size).toBe(4);
  });

  it('席位名稱用法定稱謂區分兩位執業人員', () => {
    const seats = seatsOf(routing('sublease', true));
    expect(seats.map((s) => s.label)).toEqual([
      '承租人',
      '執業人員（租賃住宅管理人員）',
      '出租人',
      '執業人員（不動產經紀人）',
    ]);
  });

  it('租賃合約的完整稱謂：出租人、承租人', () => {
    const seats = seatsOf(undefined);
    expect(seats.map((s) => s.fullLabel)).toEqual(['承租人', '出租人']);
  });

  it('只有規則要求執業人員的組合才有執業人員席位', () => {
    expect(hasPractitionerSeat(seatsOf(undefined))).toBe(false);
    expect(hasPractitionerSeat(seatsOf(routing('managed')))).toBe(false);
    expect(hasPractitionerSeat(seatsOf(routing('sublease')))).toBe(true);
    expect(hasPractitionerSeat(seatsOf(routing('lease', true)))).toBe(true);
  });

  it('規則表沒有定義的組合回傳原因，不給預設序列', () => {
    // 舊快照：代管且承租人是包租業者，換不成任何案件種類
    const managed = evaluateRouting(legacy({ businessType: 'managed', lesseeIsMasterLessor: true }));
    expect(managed.ok).toBe(false);
    if (!managed.ok) {
      expect(managed.reason).toContain('代管');
      expect(managed.reason).toContain('承租人是包租業者');
    }
    const masterLease = evaluateRouting(legacy({ businessType: 'master_lease', lesseeIsMasterLessor: true }));
    expect(masterLease.ok).toBe(false);
    if (!masterLease.ok) expect(masterLease.reason).toContain('包租');
    // 新形狀：租賃合約的快照不能是委託管理案件
    const contradictory = evaluateRouting({ caseKind: 'management', brokerMediated: false });
    expect(contradictory.ok).toBe(false);
    if (!contradictory.ok) expect(contradictory.reason).toContain('規則表沒有定義');
  });

  it('形狀不對的分流條件被擋下，不退回預設值', () => {
    const result = evaluateRouting({ businessType: 'managed' });
    expect(result.ok).toBe(false);
  });
});

describe('委託管理合約的席位（MIL-74）', () => {
  it('沒有分流條件時是代管，序列為甲方、執業人員、乙方，稱謂用委託人與受託人', () => {
    const result = evaluateRouting(undefined, 'management');
    if (!result.ok) throw new Error(result.reason);
    expect(result.seats.map((s) => s.role)).toEqual(['party_a', 'practitioner', 'party_b']);
    expect(result.seats.map((s) => s.fullLabel)).toEqual([
      '委託人',
      '執業人員（租賃住宅管理人員）',
      '受託人',
    ]);
    expect(result.seats.map((s) => s.label)).toEqual(['委託人', '執業人員（租賃住宅管理人員）', '受託人']);
  });

  it('印列順序是甲方、乙方、執業人員', () => {
    const result = evaluateRouting(undefined, 'management');
    if (!result.ok) throw new Error(result.reason);
    expect(printOrder(result.seats).map((s) => s.fullLabel)).toEqual([
      '委託人',
      '受託人',
      '執業人員（租賃住宅管理人員）',
    ]);
  });

  it('租賃合約沒有帶類型時稱謂不變', () => {
    const result = evaluateRouting(undefined);
    if (!result.ok) throw new Error(result.reason);
    expect(result.seats.map((s) => s.fullLabel)).toEqual(['承租人', '出租人']);
  });

  it('委託管理合約的分流條件形狀檢查', () => {
    expect(routingInputError(undefined, 'management')).toBeNull();
    expect(routingInputError('x', 'management')).toContain('分流條件');
  });

  it('委託管理合約只存在於代管，其他業務類型被擋下並說明', () => {
    const result = evaluateRouting(
      { caseKind: 'sublease', brokerMediated: false },
      'management',
    );
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('委託管理合約') });
  });
});

describe('areaLabel（簽署區域的標示，MIL-204）', () => {
  const CONTRACT_TYPES = ['lease', 'management', 'master_lease', 'sublease'] as const;

  it('四種合約的兩方席位標示都是法定稱謂，沒有甲方、乙方', () => {
    const titles = Object.fromEntries(
      CONTRACT_TYPES.map((type) => [type, partyOnlySeats(type).map((seat) => seat.areaLabel)]),
    );
    expect(titles).toEqual({
      lease: ['出租人', '承租人'],
      management: ['委託人', '受託人'],
      master_lease: ['出租人', '包租業'],
      sublease: ['包租業', '承租人'],
    });
  });

  it('簽署序列的當事人席位標示也是法定稱謂，簽署進度用的簡稱不變', () => {
    const result = evaluateRouting(undefined, 'lease');
    if (!result.ok) throw new Error(result.reason);
    // 簽署順序是承租人先簽
    expect(result.seats.map((seat) => seat.areaLabel)).toEqual(['承租人', '出租人']);
    expect(result.seats.map((seat) => seat.label)).toEqual(['承租人', '出租人']);
  });

  it('執業人員席位的標示照舊，帶法定稱謂', () => {
    const result = evaluateRouting({ caseKind: 'sublease', brokerMediated: true });
    if (!result.ok) throw new Error(result.reason);
    const practitioners = result.seats.filter((seat) => seat.role === 'practitioner');
    expect(practitioners.map((seat) => seat.areaLabel)).toEqual([
      '執業人員（租賃住宅管理人員）',
      '執業人員（不動產經紀人）',
    ]);
  });

  it('所有席位的標示都不含甲方、乙方', () => {
    for (const type of CONTRACT_TYPES) {
      const result = evaluateRouting(undefined, type);
      const seats = result.ok ? result.seats : partyOnlySeats(type);
      for (const seat of seats) expect(seat.areaLabel).not.toMatch(/甲方|乙方/);
    }
  });
});
