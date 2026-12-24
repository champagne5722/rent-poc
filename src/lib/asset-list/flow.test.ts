import { describe, expect, it } from 'vitest';
import type { CaseState, OwnerCaseRow, OwnerSection, OwnerUnitView } from '../case-model';
import { deriveFlowStatus, flowSummaryOf, flowSummaryText, FLOW_STATUS_LABEL, FLOW_STATUS_ORDER, nextFlowFilter, onlyWithFlow } from './flow';

// 流動狀況（#873 決定 6）：由屋主的租賃單位檢視與「有沒有公開刊登」推導，不是存在資料裡的欄位。

const row = (caseKind: string, state: CaseState): OwnerCaseRow => ({
  caseId: `${caseKind}-${state}`, caseKind, caseName: caseKind, hostOrgName: '某組織', state, termStart: null, termEnd: null, requiredDone: 0, requiredTotal: 0, blockers: [], items: [],
});
const section = (cases: OwnerCaseRow[]): OwnerSection => ({ done: 0, total: cases.length, cases, past: [] });
const view = (o: { rent?: OwnerCaseRow[]; entrust?: OwnerCaseRow[]; subleases?: number } = {}): OwnerUnitView => ({
  rentalMode: null,
  rent: section(o.rent ?? []),
  entrust: section(o.entrust ?? []),
  subleases: Array.from({ length: o.subleases ?? 0 }, (_, i) => ({ caseId: `S${i}`, operatorName: '業者', termStart: '2026-01-01', termEnd: '2026-12-31', notifiedOn: null, sublesseeName: null })),
});

describe('流動狀況', () => {
  it('什麼都沒有時是閒置', () => {
    expect(deriveFlowStatus(view(), false)).toBe('idle');
  });

  it('租約生效中或退租中是出租中', () => {
    expect(deriveFlowStatus(view({ rent: [row('lease', 'active')] }), false)).toBe('renting');
    expect(deriveFlowStatus(view({ rent: [row('lease', 'move_out')] }), false)).toBe('renting');
  });

  it('包租約生效中或退租中是出租中；簽署中還不是', () => {
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'active')] }), false)).toBe('renting');
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'move_out')] }), false)).toBe('renting');
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'signing')] }), false)).toBe('idle');
  });

  it('已轉租是出租中', () => {
    expect(deriveFlowStatus(view({ subleases: 1 }), false)).toBe('renting');
  });

  it('租約結算中不再算出租中', () => {
    expect(deriveFlowStatus(view({ rent: [row('lease', 'settling')] }), false)).toBe('idle');
  });

  it('有公開刊登是招租中', () => {
    expect(deriveFlowStatus(view(), true)).toBe('letting');
  });

  it('別的組織造成的狀況碼（#1114）：rented 是出租中，listed 是招租中，rented 優先於自己的刊登', () => {
    expect(deriveFlowStatus(view(), false, 'rented')).toBe('renting');
    expect(deriveFlowStatus(view(), false, 'listed')).toBe('letting');
    expect(deriveFlowStatus(view(), true, 'rented')).toBe('renting');
    expect(deriveFlowStatus(view({ rent: [row('lease', 'draft')] }), false, 'rented')).toBe('renting');
    expect(deriveFlowStatus(view(), false, null)).toBe('idle');
  });

  it('草擬或簽署中的租約是招租中', () => {
    expect(deriveFlowStatus(view({ rent: [row('lease', 'draft')] }), false)).toBe('letting');
    expect(deriveFlowStatus(view({ rent: [row('lease', 'signing')] }), false)).toBe('letting');
  });

  it('簽署中與生效中的委託租賃是招租中；草稿還不是', () => {
    expect(deriveFlowStatus(view({ entrust: [row('letting_mandate', 'signing')] }), false)).toBe('letting');
    expect(deriveFlowStatus(view({ entrust: [row('letting_mandate', 'active')] }), false)).toBe('letting');
    expect(deriveFlowStatus(view({ entrust: [row('letting_mandate', 'draft')] }), false)).toBe('idle');
  });

  it('委託管理與包租的草稿、簽署中不改變狀況', () => {
    expect(deriveFlowStatus(view({ entrust: [row('management', 'active'), row('management', 'signing')] }), false)).toBe('idle');
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'draft')] }), false)).toBe('idle');
  });

  it('出租中優先於招租中', () => {
    expect(deriveFlowStatus(view({ rent: [row('lease', 'active')], entrust: [row('letting_mandate', 'active')] }), true)).toBe('renting');
  });

  it('統計：依出租中、招租中、閒置的順序，沒有的不寫', () => {
    expect(FLOW_STATUS_ORDER).toEqual(['renting', 'letting', 'idle']);
    expect(flowSummaryOf(['renting', 'renting', 'letting', 'idle'])).toEqual({ renting: 2, letting: 1, idle: 1 });
    expect(flowSummaryOf(['idle', 'renting'])).toEqual({ renting: 1, letting: 0, idle: 1 });
  });

  it('統計的文字', () => {
    expect(FLOW_STATUS_LABEL).toEqual({ renting: '出租中', letting: '招租中', idle: '閒置' });
  });

  it('統計的文字：出租中 2・招租中 1・閒置 1，數量是 0 的不寫', () => {
    expect(flowSummaryText({ renting: 2, letting: 1, idle: 1 })).toBe('出租中 2・招租中 1・閒置 1');
    expect(flowSummaryText({ renting: 0, letting: 3, idle: 0 })).toBe('招租中 3');
    expect(flowSummaryText({ renting: 0, letting: 0, idle: 0 })).toBe('');
  });

  it('摘要的狀況數字是按鈕：點了只留該狀況的租賃單位，再點同一個取消，點別的換成別的', () => {
    const units = [{ n: 1, flow: 'renting' as const }, { n: 2, flow: 'letting' as const }, { n: 3, flow: 'letting' as const }];
    expect(onlyWithFlow(units, null).map((u) => u.n)).toEqual([1, 2, 3]);
    expect(onlyWithFlow(units, 'letting').map((u) => u.n)).toEqual([2, 3]);
    expect(nextFlowFilter(null, 'letting')).toBe('letting');
    expect(nextFlowFilter('letting', 'letting')).toBeNull();
    expect(nextFlowFilter('letting', 'renting')).toBe('renting');
  });
});
