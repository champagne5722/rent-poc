import { describe, expect, it } from 'vitest';
import { derivePropertyHealth, type UnitHealthFacts } from './health';

// 真實資料的資產健康度（#916）：規則同示範資料規格 4.3，輸入是從資料庫讀出的案件與修繕。
// 帳務逾期、押金結算與確認當事人卡住的來源還沒有寫入資料庫，所以這裡不判斷它們。

const TODAY = '2026-12-18';
const unit = (cases: UnitHealthFacts['cases'], openRepairDates: string[] = []): UnitHealthFacts => ({ unitId: 'U1', cases, openRepairDates });
const lease = (state: 'draft' | 'signing' | 'active' | 'move_out' | 'settling' | 'closed' | 'aborted', termStart: string | null, termEnd: string | null) => ({ kind: 'lease' as const, state, termStart, termEnd });

describe('derivePropertyHealth', () => {
  it('沒有任何進行中的案件是沒有業務', () => {
    expect(derivePropertyHealth([unit([])], 0, TODAY)).toEqual({ health: 'no_business', reasons: ['目前沒有進行中的案件'] });
  });

  it('只有草稿的租賃案件，沒有任何問題訊號時是正常', () => {
    expect(derivePropertyHealth([unit([lease('draft', null, null)])], 0, TODAY).health).toBe('on_track');
  });

  it('空置超過 60 天是有風險，寫出空置天數', () => {
    const r = derivePropertyHealth([unit([lease('closed', '2026-01-01', '2026-09-30')])], 0, TODAY);
    // 2026-09-30 到 2026-12-18 是 79 天
    // 空置的訊號不要求有進行中的案件（規格 4.3）
    expect(r.health).toBe('at_risk');
    const withDraft = derivePropertyHealth([unit([lease('closed', '2026-01-01', '2026-09-30'), lease('draft', null, null)])], 0, TODAY);
    expect(withDraft.health).toBe('at_risk');
    expect(withDraft.reasons).toContain('租賃單位空置超過 60 天（空置 79 天）');
  });

  it('空置 30 到 60 天是需要注意', () => {
    const r = derivePropertyHealth([unit([lease('closed', '2026-01-01', '2026-11-08'), lease('draft', null, null)])], 0, TODAY);
    expect(r.health).toBe('attention');
    expect(r.reasons).toContain('租賃單位空置 30 到 60 天（空置 40 天）');
  });

  it('租約生效中涵蓋今天，不算空置', () => {
    const r = derivePropertyHealth([unit([lease('closed', '2025-01-01', '2025-12-31'), lease('active', '2026-01-01', '2027-12-31')])], 0, TODAY);
    expect(r).toEqual({ health: 'on_track', reasons: ['沒有逾期、空置、修繕或到期的問題'] });
  });

  it('租約 60 天內到期而沒有續約是需要注意；有續約的草稿就不算', () => {
    const expiring = lease('active', '2026-01-01', '2027-01-31');
    expect(derivePropertyHealth([unit([expiring])], 0, TODAY)).toMatchObject({ health: 'attention', reasons: ['租約 60 天內到期，還沒有續約或新的案件'] });
    expect(derivePropertyHealth([unit([expiring, lease('draft', null, null)])], 0, TODAY).health).toBe('on_track');
  });

  it('修繕開了超過 14 天還沒完成是需要注意，剛好 14 天不算', () => {
    const active = lease('active', '2026-01-01', '2027-12-31');
    expect(derivePropertyHealth([unit([active], ['2026-12-04'])], 0, TODAY).health).toBe('on_track');
    expect(derivePropertyHealth([unit([active], ['2026-12-03'])], 0, TODAY)).toMatchObject({ health: 'attention', reasons: ['修繕開了超過 14 天還沒完成'] });
  });

  it('動產歸屬待確認寫在原因裡，但不影響健康度', () => {
    const r = derivePropertyHealth([unit([lease('active', '2026-01-01', '2027-12-31')])], 2, TODAY);
    expect(r.health).toBe('on_track');
    expect(r.reasons).toEqual(['有 2 件動產歸屬待確認（不影響健康度）']);
  });

  it('同一物件有多個租賃單位時，取全部單位的訊號；原因依固定順序', () => {
    const a = { ...unit([lease('closed', '2026-01-01', '2026-09-30'), lease('draft', null, null)], ['2026-11-01']), unitId: 'A' };
    const b = { ...unit([lease('active', '2026-01-01', '2027-01-31')]), unitId: 'B' };
    const r = derivePropertyHealth([a, b], 0, TODAY);
    expect(r.health).toBe('at_risk');
    expect(r.reasons).toEqual(['租賃單位空置超過 60 天（空置 79 天）', '租約 60 天內到期，還沒有續約或新的案件', '修繕開了超過 14 天還沒完成']);
  });

  it('只有已結束的案件，是沒有業務', () => {
    expect(derivePropertyHealth([unit([lease('aborted', null, null)])], 0, TODAY).health).toBe('no_business');
  });

  it('兩個單位空置的天數不同時，各寫自己那一級的天數', () => {
    const a = { ...unit([lease('closed', '2026-01-01', '2026-09-19'), lease('draft', null, null)]), unitId: 'A' };
    const b = { ...unit([lease('closed', '2026-01-01', '2026-11-08'), lease('draft', null, null)]), unitId: 'B' };
    const r = derivePropertyHealth([a, b], 0, TODAY);
    expect(r.reasons).toEqual(['租賃單位空置超過 60 天（空置 90 天）', '租賃單位空置 30 到 60 天（空置 40 天）']);
  });
});
