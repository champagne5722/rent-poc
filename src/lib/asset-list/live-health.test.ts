import { describe, expect, it } from 'vitest';
import { liveHealthOf, type HealthCase } from './live-health';

// 資產列表與資產總覽共用的健康度推導（#963）。案例搬自資產總覽原本的 derivePropertyHealth 測試（#916），期望值不變，
// 只有輸入形狀換成 liveHealthOf 的。
// 帳務逾期、押金結算與確認當事人卡住的來源還沒有寫入資料庫，所以這裡不判斷它們。

const TODAY = '2026-12-18';
type Unit = { cases: readonly HealthCase[]; listedSince?: string | null; openRepairs?: readonly string[] };
const unit = (cases: readonly HealthCase[], openRepairs: string[] = [], listedSince: string | null = null): Unit => ({ cases, openRepairs, listedSince });
const lease = (state: HealthCase['state'], termStart: string | null, termEnd: string | null): HealthCase => ({ kind: 'lease', state, termStart, termEnd });
const health = (units: Unit[], unconfirmedMovables = 0) => liveHealthOf({ today: TODAY, ownershipChanged: false, unconfirmedMovables, units });

describe('liveHealthOf：資產列表與資產總覽共用', () => {
  it('沒有任何進行中的案件是沒有業務', () => {
    expect(health([unit([])])).toEqual({ level: 'no_business', reasons: ['目前沒有進行中的案件'] });
  });

  it('只有草稿的租賃案件，沒有任何問題訊號時是正常', () => {
    expect(health([unit([lease('draft', null, null)])]).level).toBe('on_track');
  });

  it('空置超過 60 天是有風險，寫出空置天數', () => {
    // 2026-09-30 到 2026-12-18 是 79 天；空置的訊號不要求有進行中的案件（規格 4.3）
    expect(health([unit([lease('closed', '2026-01-01', '2026-09-30')])]).level).toBe('at_risk');
    const withDraft = health([unit([lease('closed', '2026-01-01', '2026-09-30'), lease('draft', null, null)])]);
    expect(withDraft.level).toBe('at_risk');
    expect(withDraft.reasons).toContain('租賃單位空置超過 60 天（空置 79 天）');
  });

  it('空置 30 到 60 天是需要注意', () => {
    const r = health([unit([lease('closed', '2026-01-01', '2026-11-08'), lease('draft', null, null)])]);
    expect(r.level).toBe('attention');
    expect(r.reasons).toContain('租賃單位空置 30 到 60 天（空置 40 天）');
  });

  it('租約生效中涵蓋今天，不算空置', () => {
    expect(health([unit([lease('closed', '2025-01-01', '2025-12-31'), lease('active', '2026-01-01', '2027-12-31')])])).toEqual({ level: 'on_track', reasons: ['沒有逾期、空置、修繕或到期的問題'] });
  });

  it('租約 60 天內到期而沒有續約是需要注意；有續約的草稿就不算', () => {
    const expiring = lease('active', '2026-01-01', '2027-01-31');
    expect(health([unit([expiring])])).toMatchObject({ level: 'attention', reasons: ['租約 60 天內到期，還沒有續約或新的案件'] });
    expect(health([unit([expiring, lease('draft', null, null)])]).level).toBe('on_track');
  });

  it('修繕開了超過 14 天還沒完成是需要注意，剛好 14 天不算', () => {
    const active = lease('active', '2026-01-01', '2027-12-31');
    expect(health([unit([active], ['2026-12-04'])]).level).toBe('on_track');
    expect(health([unit([active], ['2026-12-03'])])).toMatchObject({ level: 'attention', reasons: ['修繕開了超過 14 天還沒完成'] });
  });

  it('動產歸屬待確認寫在原因裡，但不影響健康度', () => {
    const r = health([unit([lease('active', '2026-01-01', '2027-12-31')])], 2);
    expect(r.level).toBe('on_track');
    expect(r.reasons).toEqual(['有 2 件動產歸屬待確認（不影響健康度）']);
  });

  it('同一物件有多個租賃單位時，取全部單位的訊號；原因依固定順序', () => {
    const a = unit([lease('closed', '2026-01-01', '2026-09-30'), lease('draft', null, null)], ['2026-11-01']);
    const b = unit([lease('active', '2026-01-01', '2027-01-31')]);
    const r = health([a, b]);
    expect(r.level).toBe('at_risk');
    expect(r.reasons).toEqual(['租賃單位空置超過 60 天（空置 79 天）', '租約 60 天內到期，還沒有續約或新的案件', '修繕開了超過 14 天還沒完成']);
  });

  it('只有已結束的案件，是沒有業務', () => {
    expect(health([unit([lease('aborted', null, null)])]).level).toBe('no_business');
  });

  it('兩個單位空置的天數不同時，各寫自己那一級的天數', () => {
    const a = unit([lease('closed', '2026-01-01', '2026-09-19'), lease('draft', null, null)]);
    const b = unit([lease('closed', '2026-01-01', '2026-11-08'), lease('draft', null, null)]);
    expect(health([a, b]).reasons).toEqual(['租賃單位空置超過 60 天（空置 90 天）', '租賃單位空置 30 到 60 天（空置 40 天）']);
  });

  it('從來沒出租過的單位，空置從公開刊登的發布日起算（#937）', () => {
    const draft = lease('draft', null, null);
    // 2026-11-05 到 2026-12-18 是 43 天
    expect(health([unit([draft], [], '2026-11-05')])).toMatchObject({ level: 'attention', reasons: ['租賃單位空置 30 到 60 天（空置 43 天）'] });
    expect(health([unit([draft], [], '2026-10-01')]).level).toBe('at_risk');
  });

  // 資產總覽改用共用推導後的三個行為（#963）
  it('包租案件算進空置：包租結束後沒有新的租約，空置從包租的結束日起算', () => {
    const master: HealthCase = { kind: 'master_lease', state: 'closed', termStart: '2026-01-01', termEnd: '2026-10-09' };
    expect(health([unit([master, lease('draft', null, null)])])).toMatchObject({ level: 'at_risk', reasons: ['租賃單位空置超過 60 天（空置 70 天）'] });
  });

  it('包租案件算進到期：生效中的包租在 60 天內到期且沒有後續案件', () => {
    const master: HealthCase = { kind: 'master_lease', state: 'active', termStart: '2026-01-01', termEnd: '2027-01-10' };
    expect(health([unit([master])])).toMatchObject({ level: 'attention', reasons: ['租約 60 天內到期，還沒有續約或新的案件'] });
  });

  it('生效中但租期起訖空白的租約算涵蓋今天：不空置、不到期', () => {
    expect(health([unit([lease('active', null, null)])])).toEqual({ level: 'on_track', reasons: ['沒有逾期、空置、修繕或到期的問題'] });
  });

  it('原因的順序：空置超過 60 天、空置 30 到 60 天、租約到期、修繕、所有權變更、動產待確認', () => {
    const risk = unit([lease('closed', '2026-01-01', '2026-09-19'), lease('draft', null, null)]);
    const attention = unit([lease('closed', '2026-01-01', '2026-11-08'), lease('draft', null, null)]);
    const expiring = unit([lease('active', '2026-01-01', '2027-01-10')], ['2026-11-01']);
    const r = liveHealthOf({ today: TODAY, ownershipChanged: true, unconfirmedMovables: 2, units: [expiring, attention, risk] });
    expect(r.reasons).toEqual([
      '租賃單位空置超過 60 天（空置 90 天）',
      '租賃單位空置 30 到 60 天（空置 40 天）',
      '租約 60 天內到期，還沒有續約或新的案件',
      '修繕開了超過 14 天還沒完成',
      '所有權已變更，需要重新核對文件',
      '有 2 件動產歸屬待確認（不影響健康度）',
    ]);
  });
});
