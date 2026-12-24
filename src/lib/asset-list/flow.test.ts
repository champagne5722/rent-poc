import { describe, expect, it } from 'vitest';
import type { CaseKind, CaseState, OwnerCaseRow, OwnerSection, OwnerUnitView } from '../case-model';
import { deriveFlowStatus, flowSummaryOf, flowSummaryText, FLOW_STATUS_LABEL, FLOW_STATUS_ORDER, lesseeFactsOf, nextFlowFilter, onlyWithFlow } from './flow';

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

  it('統計：依出租中、招租中、待轉租、閒置的順序，沒有的不寫', () => {
    expect(FLOW_STATUS_ORDER).toEqual(['renting', 'letting', 'awaiting_sublease', 'idle']);
    expect(flowSummaryOf(['renting', 'renting', 'letting', 'idle'])).toEqual({ renting: 2, letting: 1, awaiting_sublease: 0, idle: 1 });
    expect(flowSummaryOf(['idle', 'renting'])).toEqual({ renting: 1, letting: 0, awaiting_sublease: 0, idle: 1 });
    expect(flowSummaryOf(['awaiting_sublease', 'awaiting_sublease'])).toEqual({ renting: 0, letting: 0, awaiting_sublease: 2, idle: 0 });
  });

  it('統計的文字', () => {
    expect(FLOW_STATUS_LABEL).toEqual({ renting: '出租中', letting: '招租中', awaiting_sublease: '待轉租', idle: '閒置' });
  });

  it('統計的文字：出租中 2・招租中 1・待轉租 1・閒置 1，數量是 0 的不寫', () => {
    expect(flowSummaryText({ renting: 2, letting: 1, awaiting_sublease: 1, idle: 1 })).toBe('出租中 2・招租中 1・待轉租 1・閒置 1');
    expect(flowSummaryText({ renting: 0, letting: 3, awaiting_sublease: 0, idle: 0 })).toBe('招租中 3');
    expect(flowSummaryText({ renting: 1, letting: 0, awaiting_sublease: 2, idle: 0 })).toBe('出租中 1・待轉租 2');
    expect(flowSummaryText({ renting: 0, letting: 0, awaiting_sublease: 0, idle: 0 })).toBe('');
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

// 待轉租（#1323）：看的人是承租這個單位的包租業者時，包租生效而還沒轉租、也還沒招租。屋主與其他業者看不到這個狀況。
describe('待轉租：只有承租這個單位的包租業者看得到', () => {
  const master = view({ entrust: [row('master_lease', 'active')] });
  const lessee = { subleaseBeforeActive: false };

  it('包租生效，沒有轉租，也還沒招租：包租業者看到待轉租，屋主看到出租中', () => {
    expect(deriveFlowStatus(master, false, null, lessee)).toBe('awaiting_sublease');
    expect(deriveFlowStatus(master, false, null, null)).toBe('renting');
    expect(deriveFlowStatus(master, false)).toBe('renting');
  });

  it('包租生效，已公開刊登：包租業者看到招租中', () => {
    expect(deriveFlowStatus(master, true, null, lessee)).toBe('letting');
  });

  it('包租生效，轉租契約草擬中或簽署中：包租業者看到招租中', () => {
    expect(deriveFlowStatus(master, false, null, { subleaseBeforeActive: true })).toBe('letting');
  });

  it('包租生效，轉租生效中或退租中：包租業者看到出租中', () => {
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'active')], subleases: 1 }), false, null, lessee)).toBe('renting');
    // 轉租生效時，就算還有公開刊登或另一件草擬中的轉租，也是出租中
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'active')], subleases: 1 }), true, null, { subleaseBeforeActive: true })).toBe('renting');
  });

  it('招租中沿用現有定義：別的組織造成的 listed 與生效中的委託租賃也是招租中', () => {
    expect(deriveFlowStatus(master, false, 'listed', lessee)).toBe('letting');
    expect(deriveFlowStatus(view({ entrust: [row('master_lease', 'active'), row('letting_mandate', 'active')] }), false, null, lessee)).toBe('letting');
  });

  it('別的組織造成的 rented 仍是出租中，不蓋成待轉租', () => {
    expect(deriveFlowStatus(master, false, 'rented', lessee)).toBe('renting');
  });
});

describe('看的人是不是承租這個單位的包租業者', () => {
  const NOW = new Date('2026-12-24T04:00:00Z');
  const c = (kind: CaseKind, state: CaseState, hostOrgId?: string, termEnd: string | null = '2028-12-31') => ({ kind, state, termEnd, hostOrgId });

  it('自己主辦的包租案件生效中才是；退租中、簽署中、已結束都不是', () => {
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP')], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
    expect(lesseeFactsOf([c('master_lease', 'move_out', 'OP')], 'OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'signing', 'OP')], 'OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'settling', 'OP')], 'OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'closed', 'OP')], 'OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'aborted', 'OP')], 'OP', NOW)).toBeNull();
  });

  // 租期屆滿不轉移狀態（ADR-0016），屆滿的包租仍是 active：要看迄日（迄日當天還算生效）
  it('包租租期屆滿後不是：狀態仍是生效中，但迄日已過', () => {
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP', '2026-12-23')], 'OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP', '2026-12-24')], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP', '2026-12-25')], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
  });

  it('別人主辦的包租案件不算：屋主與受委託招租的另一家業者', () => {
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP')], 'OWNER', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP')], 'OTHER-OP', NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP')], undefined, NOW)).toBeNull();
    expect(lesseeFactsOf([c('master_lease', 'active', undefined)], 'OP', NOW)).toBeNull();
  });

  it('轉租在簽署前（草擬、簽署中）記成 subleaseBeforeActive', () => {
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP'), c('sublease', 'draft', 'OP')], 'OP', NOW)).toEqual({ subleaseBeforeActive: true });
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP'), c('sublease', 'signing', 'OP')], 'OP', NOW)).toEqual({ subleaseBeforeActive: true });
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP'), c('sublease', 'active', 'OP')], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
    // 不是看的人主辦的轉租（讀得到也不算），和包租案件的條件一致
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP'), c('sublease', 'draft', 'OTHER')], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
    expect(lesseeFactsOf([c('master_lease', 'active', 'OP'), c('sublease', 'signing', undefined)], 'OP', NOW)).toEqual({ subleaseBeforeActive: false });
  });
});
