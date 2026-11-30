import { describe, expect, it } from 'vitest';
import { LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type CaseState } from './cases';
import { caseNextStep } from './case-next-step';

const ALL_STATES = [...new Set<CaseState>([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])];

describe('caseNextStep', () => {
  it('每個案件狀態、主辦與非主辦都有下一步文字與負責人', () => {
    for (const state of ALL_STATES) {
      for (const isHost of [true, false]) {
        const step = caseNextStep({ state, isHost, hasCurrentContract: true });
        expect(step.headline.length, `${state} ${isHost}`).toBeGreaterThan(0);
        expect(step.owner.length, `${state} ${isHost}`).toBeGreaterThan(0);
      }
    }
  });

  it('主辦組織的簽署中案件：下一步在合約頁，有連結', () => {
    const step = caseNextStep({ state: 'signing', isHost: true, hasCurrentContract: true });
    expect(step.headline).toContain('簽署');
    expect(step.linkToContract).toBe(true);
  });

  it('沒有目前合約時不放合約連結', () => {
    expect(caseNextStep({ state: 'signing', isHost: true, hasCurrentContract: false }).linkToContract).toBe(false);
  });

  it('別組織的成員沒有合約連結', () => {
    for (const state of ALL_STATES) {
      expect(caseNextStep({ state, isHost: false, hasCurrentContract: true }).linkToContract, state).toBe(false);
    }
  });

  it('結束的案件寫明沒有待辦事項', () => {
    for (const state of ['closed', 'aborted', 'terminated'] as const) {
      expect(caseNextStep({ state, isHost: true, hasCurrentContract: true }).detail, state).toContain('沒有待辦事項');
    }
  });

  it('主辦組織的結算中案件：指向系統外結算，不寫押金餘額限制（MIL-243）', () => {
    const step = caseNextStep({ state: 'settling', isHost: true, hasCurrentContract: true });
    expect(step.headline).toBe('在系統外完成結算後，到「系統外結算」記錄並結案');
    expect(`${step.headline}${step.detail}`).not.toContain('押金餘額');
    expect(`${step.headline}${step.detail}`).not.toContain('結算單');
    expect(step.linkToContract).toBe(false);
  });

  describe('前往物件（MIL-263 段二）', () => {
    const closed = (over: Partial<Parameters<typeof caseNextStep>[0]>) =>
      caseNextStep({ state: 'closed', isHost: true, hasCurrentContract: true, caseKind: 'lease', businessType: 'self_managed', propertyId: 'prop-1', ...over });

    it('主辦組織的自管租賃案件已結案：有前往物件', () => {
      expect(closed({}).linkToProperty).toBe(true);
    });

    it('代管租賃、包租、轉租、委託管理：沒有前往物件', () => {
      expect(closed({ businessType: 'managed' }).linkToProperty).toBe(false);
      expect(closed({ caseKind: 'master_lease', businessType: null }).linkToProperty).toBe(false);
      expect(closed({ caseKind: 'sublease', businessType: null }).linkToProperty).toBe(false);
      expect(closed({ caseKind: 'management', businessType: null }).linkToProperty).toBe(false);
    });

    it('別組織與屋主端（不傳物件 ID）：沒有前往物件', () => {
      expect(closed({ isHost: false }).linkToProperty).toBe(false);
      expect(closed({ propertyId: null }).linkToProperty).toBe(false);
      expect(closed({ propertyId: undefined }).linkToProperty).toBe(false);
    });

    it('沒傳案件種類時沒有前往物件', () => {
      expect(closed({ caseKind: undefined, businessType: undefined }).linkToProperty).toBe(false);
    });

    it('委託已結束的已結案文字沒有前往物件', () => {
      expect(closed({ mandateEnded: true }).linkToProperty).toBe(false);
    });

    it('已結案以外的狀態沒有前往物件', () => {
      for (const state of ALL_STATES.filter((s) => s !== 'closed')) {
        expect(closed({ state }).linkToProperty, state).toBe(false);
      }
    });
  });

  describe('生效中的下一步不寫入帳與帳務（MIL-263 段二）', () => {
    const active = (caseKind?: Parameters<typeof caseNextStep>[0]['caseKind']) => caseNextStep({ state: 'active', isHost: true, hasCurrentContract: true, caseKind });

    it('主辦組織的標題與說明都不含入帳與帳務', () => {
      for (const kind of [undefined, 'lease', 'management', 'master_lease', 'sublease'] as const) {
        const step = active(kind);
        expect(`${step.headline}${step.detail}`, String(kind)).not.toMatch(/入帳|帳務/);
        expect([...step.detail].length, String(kind)).toBeLessThanOrEqual(30);
      }
    });

    it('依合約種類寫標題', () => {
      expect(active('lease').headline).toBe('租期進行中');
      expect(active('master_lease').headline).toBe('租期進行中');
      expect(active('sublease').headline).toBe('租期進行中');
      expect(active('management').headline).toBe('委託進行中');
      expect(active().headline).toBe('合約生效中');
    });

    it('下一步仍在合約頁，有連結', () => {
      expect(active('lease').linkToContract).toBe(true);
    });

    it('別組織的文字不動', () => {
      expect(caseNextStep({ state: 'active', isHost: false, hasCurrentContract: true, caseKind: 'lease' }).headline).toBe('租期進行中');
    });
  });

  describe('委託已結束（MIL-246 畫面段）', () => {
    const ended = (state: CaseState, isHost: boolean) => caseNextStep({ state, isHost, hasCurrentContract: true, mandateEnded: true });

    it('沒傳或 false 時與原本相同', () => {
      for (const state of ALL_STATES) {
        for (const isHost of [true, false]) {
          const plain = caseNextStep({ state, isHost, hasCurrentContract: true });
          expect(caseNextStep({ state, isHost, hasCurrentContract: true, mandateEnded: false }), `${state} ${isHost}`).toEqual(plain);
        }
      }
    });

    it('主辦組織頁，生效中與退租中：待屋主處理，負責人是屋主，沒有合約連結', () => {
      for (const state of ['active', 'move_out'] as const) {
        const step = ended(state, true);
        expect(step.headline).toBe('委託已結束，待屋主處理');
        expect(step.owner).toBe('屋主');
        expect(step.detail).toContain('結束此案件');
        expect(step.linkToContract).toBe(false);
      }
    });

    it('屋主頁，生效中與退租中：請結束此案件，並指向從物件建立新的租賃案件', () => {
      for (const state of ['active', 'move_out'] as const) {
        const step = ended(state, false);
        expect(step.headline).toBe('委託已結束，請結束此案件');
        expect(step.owner).toBe('屋主');
        expect(step.detail).toContain('從物件建立新的租賃案件');
      }
    });

    it('結算中：主辦組織維持原本的文字，屋主改成在系統外結算後記錄並結案', () => {
      expect(ended('settling', true)).toEqual(caseNextStep({ state: 'settling', isHost: true, hasCurrentContract: true }));
      const owner = ended('settling', false);
      expect(owner.headline).toContain('系統外');
      expect(owner.owner).toBe('屋主');
      expect(`${owner.headline}${owner.detail}`).not.toContain('押金餘額');
    });

    it('因委託結束而結案：兩邊都指向從物件建立新的租賃案件', () => {
      for (const isHost of [true, false]) {
        const step = ended('closed', isHost);
        expect(step.headline).toBe('案件已結案');
        expect(step.detail).toContain('從物件建立新的租賃案件');
      }
    });

    it('草稿、簽署中等其他狀態不受影響', () => {
      for (const state of ['draft', 'signing', 'aborted'] as const) {
        for (const isHost of [true, false]) {
          expect(ended(state, isHost), `${state} ${isHost}`).toEqual(caseNextStep({ state, isHost, hasCurrentContract: true }));
        }
      }
    });
  });
});
