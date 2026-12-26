import { describe, expect, it } from 'vitest';
import { decideCaseTransition, type CaseSnapshot } from '../cases';
import { DEEMED_COMPLETED_CASE_NOTE, MOVE_OUT_CLOSE_FIXED_FACTS } from './case-advance';

// MIL-136 決定 8：保留案件的狀態機。結案時結算單與退還證明固定沒有，押金餘額仍從台帳讀。
// 推進本身（dispatch）的行為在 src/app/api/cases/case-move-out.route.test.ts。

const NOW = new Date('2026-12-01T00:00:00.000Z');

const settling = (caseKind: 'lease' | 'sublease'): CaseSnapshot => ({
  kind: 'lease',
  id: 'C1',
  stateVersion: 1,
  documents: [],
  subjectInSigning: false,
  contractCompleted: false,
  state: 'settling',
  caseKind,
  businessType: caseKind === 'lease' ? 'self_managed' : null,
});

describe('結案的固定事實', () => {
  it('結算單與退還證明固定是沒有', () => {
    expect(MOVE_OUT_CLOSE_FIXED_FACTS).toEqual({ settlementStatementIncomplete: false, returnProofIncomplete: false });
  });

  it.each(['lease', 'sublease'] as const)('%s：押金餘額是 0，不必填原因就能結案', (caseKind) => {
    const result = decideCaseTransition(settling(caseKind), { type: 'close', unsettled: { depositBalanceNonZero: false, ...MOVE_OUT_CLOSE_FIXED_FACTS }, unsettledReason: null }, NOW);
    expect(result).toMatchObject({ state: 'closed' });
  });

  it.each(['lease', 'sublease'] as const)('%s：押金還有餘額，要填未結的原因才能結案（現有行為）', (caseKind) => {
    const unsettled = { depositBalanceNonZero: true, ...MOVE_OUT_CLOSE_FIXED_FACTS };
    expect(decideCaseTransition(settling(caseKind), { type: 'close', unsettled, unsettledReason: null }, NOW)).toBeNull();
    expect(decideCaseTransition(settling(caseKind), { type: 'close', unsettled, unsettledReason: '押金在系統外處理' }, NOW)).toMatchObject({ state: 'closed' });
  });
});

describe('視為完成的案件事件說明', () => {
  it('固定文字：寫條例條號，沒有天數，也沒有使用者輸入', () => {
    expect(DEEMED_COMPLETED_CASE_NOTE).toContain('第 12 條第 1 項');
    expect(DEEMED_COMPLETED_CASE_NOTE).not.toMatch(/[0-9]+\s*(天|日)/);
  });
});
