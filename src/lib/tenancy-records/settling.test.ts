import { describe, expect, it } from 'vitest';
import { CASE_RULE_VARIANTS, type BusinessType, type StatutoryCaseKind } from '../cases';
import { HANDOVER_RECORD_STATES, type HandoverRecordState } from './handover-record';
import { canAdvanceToSettling, moveOutAwaitsCertificate, type SettlingFacts, type SettlingResult } from './settling';

const RECORD_STATES: (HandoverRecordState | null)[] = [null, ...HANDOVER_RECORD_STATES];

// 規則看案件種類，租賃案件再看業務類型（MIL-198）。包租案件與轉租案件的業務類型是 NULL。
// 包租案件與租賃代管、轉租案件相同，要等點交證明（條例第 32 條第 1 項第 4 款）。
interface CaseCombination {
  name: string;
  caseKind: StatutoryCaseKind;
  businessType: BusinessType | null;
  /** 是否走自管的路徑：雙方確認。否則走點交證明。 */
  selfPath: boolean;
}

const LEASE_SELF: CaseCombination = { name: '租賃自管', caseKind: 'lease', businessType: 'self_managed', selfPath: true };
const MASTER_LEASE: CaseCombination = { name: '包租', caseKind: 'master_lease', businessType: null, selfPath: false };
const LEASE_MANAGED: CaseCombination = { name: '租賃代管', caseKind: 'lease', businessType: 'managed', selfPath: false };
const SUBLEASE: CaseCombination = { name: '轉租', caseKind: 'sublease', businessType: null, selfPath: false };
const COMBINATIONS = [LEASE_SELF, MASTER_LEASE, LEASE_MANAGED, SUBLEASE];

function facts(
  combination: CaseCombination,
  moveOutRecordState: HandoverRecordState | null,
  certificateCompleted: boolean,
  demandNoticeRecorded: boolean,
): SettlingFacts {
  const { caseKind, businessType } = combination;
  return { caseKind, businessType, moveOutRecordState, certificateCompleted, demandNoticeRecorded };
}

const ok = (via: 'both_confirmed' | 'certificate_completed' | 'demand_notice'): SettlingResult => ({ ok: true, via });
const blocked = (...missing: Extract<SettlingResult, { ok: false }>['missing']): SettlingResult => ({
  ok: false,
  missing,
});

// 租賃自管：只看雙方確認（退租點交的狀態），點交證明不適用。標記視為完成後也能推進。
describe.each([LEASE_SELF])('canAdvanceToSettling：$name', (combination) => {
  it.each([
    [null, false, blocked('move_out_record_missing')],
    ['draft', false, blocked('lessor_unconfirmed', 'lessee_unconfirmed')],
    ['pending_lessee_confirmation', false, blocked('lessee_unconfirmed')],
    ['confirmed', false, ok('both_confirmed')],
    // 視為完成時承租人沒有確認：不走雙方確認的路徑，走「已標記視為完成」的路徑
    ['deemed_completed', false, blocked('lessee_unconfirmed')],
    ['deemed_completed', true, ok('demand_notice')],
    [null, true, ok('demand_notice')],
    ['draft', true, ok('demand_notice')],
    ['pending_lessee_confirmation', true, ok('demand_notice')],
    ['confirmed', true, ok('both_confirmed')],
  ] as const)('退租點交 %s、催告 %s', (record, notice, expected) => {
    expect(canAdvanceToSettling(facts(combination, record, false, notice))).toEqual(expected);
  });

  it('點交證明完成不算數', () => {
    expect(canAdvanceToSettling(facts(combination, 'pending_lessee_confirmation', true, false))).toEqual(
      blocked('lessee_unconfirmed'),
    );
  });
});

// 租賃代管、包租與轉租：只看點交證明是否完成，雙方在系統內確認不算。標記視為完成後也能推進。
describe.each([LEASE_MANAGED, MASTER_LEASE, SUBLEASE])('canAdvanceToSettling：$name', (combination) => {
  it.each([
    [false, false, blocked('certificate_incomplete')],
    [true, false, ok('certificate_completed')],
    [false, true, ok('demand_notice')],
    [true, true, ok('certificate_completed')],
  ] as const)('點交證明完成 %s、催告 %s', (certificate, notice, expected) => {
    expect(canAdvanceToSettling(facts(combination, 'confirmed', certificate, notice))).toEqual(expected);
  });

  it.each(RECORD_STATES)('退租點交 %s 對結果沒有影響', (record) => {
    expect(canAdvanceToSettling(facts(combination, record, false, false))).toEqual(blocked('certificate_incomplete'));
    expect(canAdvanceToSettling(facts(combination, record, true, false))).toEqual(ok('certificate_completed'));
  });
});

describe('canAdvanceToSettling：全組合', () => {
  const ALL = COMBINATIONS.flatMap((combination) =>
    RECORD_STATES.flatMap((record) =>
      [false, true].flatMap((cert) => [false, true].map((notice) => [combination, record, cert, notice] as const)),
    ),
  );

  it.each(ALL)('%o、退租點交 %s、證明 %s、催告 %s：只有三條通過路徑，其餘都列出缺少的前提', (combination, record, cert, notice) => {
    const result = canAdvanceToSettling(facts(combination, record, cert, notice));
    const primary = combination.selfPath ? record === 'confirmed' : cert;
    expect(result.ok).toBe(primary || notice);
    if (!result.ok) expect(result.missing.length).toBeGreaterThan(0);
  });

  it('不認得的案件種類或租賃案件的業務類型丟 RangeError，不當成代管處理', () => {
    const unknownKind = { ...LEASE_SELF, caseKind: 'foo' as StatutoryCaseKind };
    const unknownBusinessType = { ...LEASE_SELF, businessType: 'foo' as BusinessType };
    expect(() => canAdvanceToSettling(facts(unknownKind, 'confirmed', true, true))).toThrow(RangeError);
    expect(() => canAdvanceToSettling(facts(unknownBusinessType, 'confirmed', true, true))).toThrow(RangeError);
  });

  it('登錄催告時，缺少的前提不會出現', () => {
    const result = canAdvanceToSettling(facts(LEASE_MANAGED, null, false, true));
    expect(result).toEqual(ok('demand_notice'));
  });
});

describe('moveOutAwaitsCertificate：六種規則分類各一案', () => {
  it.each([
    ['lease_self_managed', false],
    ['lease_managed', true],
    ['master_lease', true],
    ['sublease', true],
    ['management', false],
    ['letting_mandate', false],
  ] as const)('%s：%s', (variant, expected) => {
    expect(moveOutAwaitsCertificate(variant)).toBe(expected);
  });

  it('涵蓋所有規則分類', () => {
    expect(CASE_RULE_VARIANTS).toHaveLength(6);
  });
});

// MIL-254：點交證明在系統外完成。只對要等點交證明的案件有意義，兩種完成方式下游相同。
describe('canAdvanceToSettling：點交證明在系統外完成', () => {
  const external = (combination: CaseCombination, state: HandoverRecordState | null, extra: Partial<SettlingFacts> = {}): SettlingFacts => ({
    ...facts(combination, state, false, false),
    certificateExternallyCompleted: true,
    ...extra,
  });

  it.each([LEASE_MANAGED, MASTER_LEASE, SUBLEASE])('$name：記錄在系統外完成就能推進', (combination) => {
    expect(canAdvanceToSettling(external(combination, 'confirmed'))).toEqual({ ok: true, via: 'certificate_external' });
  });

  it.each([LEASE_MANAGED, MASTER_LEASE, SUBLEASE])('$name：線上簽完與在系統外完成同時成立時，回報線上簽完', (combination) => {
    expect(canAdvanceToSettling(external(combination, 'confirmed', { certificateCompleted: true }))).toEqual({ ok: true, via: 'certificate_completed' });
  });

  it.each([LEASE_MANAGED, MASTER_LEASE, SUBLEASE])('$name：沒有記錄、證明也沒簽完時，缺少證明', (combination) => {
    expect(canAdvanceToSettling({ ...external(combination, 'confirmed'), certificateExternallyCompleted: false })).toEqual(blocked('certificate_incomplete'));
    expect(canAdvanceToSettling(facts(combination, 'confirmed', false, false))).toEqual(blocked('certificate_incomplete'));
  });

  it('租賃自管案件不受影響：由雙方確認，在系統外完成不算數', () => {
    expect(canAdvanceToSettling(external(LEASE_SELF, 'pending_lessee_confirmation'))).toEqual(blocked('lessee_unconfirmed'));
    expect(canAdvanceToSettling(external(LEASE_SELF, 'confirmed'))).toEqual({ ok: true, via: 'both_confirmed' });
  });
});
