import { describe, expect, it } from 'vitest';
import { decideAccess } from './decide-access';
import type { AccessFacts, OnBehalfFacts } from './facts';
import { repairHandlerOf } from './repair-handler';

// 代管租賃案件的修繕由誰處理（#1080）。業者的 repair.manage 與 repairHandlerOf 共用同一個代操作判斷，所以兩者必須一致：
// 業者能寫 <=> 處理者是業者。其餘（範圍不含修繕、委託無效、業者不符條件）一律是屋主（民法第 429 條第 1 項）。

const FULL: OnBehalfFacts = {
  mandateCaseActive: true,
  rentalUnitInMandate: true,
  mandateScopes: ['repair', 'inspection', 'rent_collection', 'deposit_management'],
  practiceEntityVerified: true,
  hasSignableManager: true,
};

const CASES: ReadonlyArray<[string, OnBehalfFacts | null, 'host' | 'owner']> = [
  ['委託有效、範圍含修繕、業者符合條件', FULL, 'host'],
  ['範圍不含修繕', { ...FULL, mandateScopes: ['inspection', 'rent_collection'] }, 'owner'],
  ['委託無效（事實是 null）', null, 'owner'],
  ['委託管理案件不在生效中（到期、終止、未生效）', { ...FULL, mandateCaseActive: false }, 'owner'],
  ['租賃單位不在委託標的清單', { ...FULL, rentalUnitInMandate: false }, 'owner'],
  ['業者的代管業別沒有通過驗證', { ...FULL, practiceEntityVerified: false }, 'owner'],
  ['業者沒有可簽章的專任管理人員', { ...FULL, hasSignableManager: false }, 'owner'],
];

const hostFacts = (onBehalf: OnBehalfFacts | null): AccessFacts => ({
  orgRole: 'staff',
  caseFacts: { kind: 'lease', state: 'active', caseKind: 'lease', businessType: 'managed', isHandlerOrgMember: true, relations: [], onBehalf },
});

describe('repairHandlerOf', () => {
  it.each(CASES)('%s：處理者是 %#', (_label, facts, expected) => {
    expect(repairHandlerOf(facts)).toBe(expected);
  });

  it.each(CASES)('與業者的 repair.manage 一致：%s', (_label, facts, expected) => {
    expect(decideAccess(hostFacts(facts), 'repair.manage').allowed).toBe(expected === 'host');
  });
});
