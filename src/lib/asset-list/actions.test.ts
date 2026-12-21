import { describe, expect, it } from 'vitest';
import { availableFlowActions, flowActionsOf, type FlowActionCase, type FlowActionViewer } from './actions';

// 資產列的「發起流動」選單（#873 決定 10）：列出這件資產能新增的案件，不列出售。

const owner: FlowActionViewer = { side: 'owner', orgId: 'OW', capabilities: [] };
const op = (capabilities: FlowActionViewer['capabilities'], orgId = 'X'): FlowActionViewer => ({ side: 'operator', orgId, capabilities });
const c = (kind: FlowActionCase['kind'], state: FlowActionCase['state'], hostOrg = 'X'): FlowActionCase => ({ kind, state, hostOrg });

describe('發起流動', () => {
  it('屋主組織：租賃、委託管理、委託租賃，依這個順序；包租案件只有執業主體組織主辦，屋主不列（#947）', () => {
    expect(availableFlowActions(owner, [[]])).toEqual(['lease', 'management', 'letting_mandate']);
  });

  it('同一單位已有進行中的同種專屬期間案件時不列；已結束的不擋', () => {
    expect(availableFlowActions(owner, [[c('management', 'active'), c('letting_mandate', 'draft')]])).toEqual(['lease']);
    expect(availableFlowActions(owner, [[c('management', 'expired'), c('letting_mandate', 'aborted')]])).toEqual(['lease', 'management', 'letting_mandate']);
  });

  it('租賃不是專屬期間案件，已有租約也能再新增', () => {
    expect(availableFlowActions(owner, [[c('lease', 'active')]])).toContain('lease');
  });

  it('多個租賃單位：只要有一個單位還沒有那種案件就列', () => {
    expect(availableFlowActions(owner, [[c('management', 'active')], []])).toContain('management');
    expect(availableFlowActions(owner, [[c('management', 'active')], [c('management', 'signing')]])).not.toContain('management');
  });

  it('代管業者或經紀業者：只能新增租賃', () => {
    expect(availableFlowActions(op(['rental_management']), [[]])).toEqual(['lease']);
    expect(availableFlowActions(op(['brokerage']), [[]])).toEqual(['lease']);
    expect(availableFlowActions(op(['rental_management', 'brokerage']), [[]])).toEqual(['lease']);
  });

  it('包租業者：只在自己包租中的物件能新增轉租', () => {
    expect(availableFlowActions(op(['master_lease_business']), [[c('master_lease', 'active')]])).toEqual(['sublease']);
    expect(availableFlowActions(op(['master_lease_business']), [[c('master_lease', 'signing')]])).toEqual([]);
    expect(availableFlowActions(op(['master_lease_business']), [[c('master_lease', 'active', 'OTHER')]])).toEqual([]);
    expect(availableFlowActions(op(['master_lease_business']), [[]])).toEqual([]);
  });

  it('包租業者：有已接受的住宅包租申請涵蓋的單位，且那個單位還沒有進行中的包租案件時列包租（#947）', () => {
    const mlb = op(['master_lease_business']);
    expect(availableFlowActions(mlb, [[]], [true])).toEqual(['master_lease']);
    expect(availableFlowActions(mlb, [[]], [false])).toEqual([]);
    expect(availableFlowActions(mlb, [[c('master_lease', 'signing')]], [true])).toEqual([]);
    expect(availableFlowActions(mlb, [[c('master_lease', 'aborted')]], [true])).toEqual(['master_lease']);
    expect(availableFlowActions(mlb, [[c('master_lease', 'active')], []], [true, true])).toEqual(['master_lease', 'sublease']);
  });

  it('沒有包租業別的業者，申請再多也不列包租', () => {
    expect(availableFlowActions(op(['rental_management']), [[]], [true])).toEqual(['lease']);
  });

  it('業者沒有業別時沒有動作', () => {
    expect(availableFlowActions(op([]), [[]])).toEqual([]);
  });

  it('沒有租賃單位（登錄申請還沒成立）時沒有動作', () => {
    expect(availableFlowActions(owner, [])).toEqual([]);
  });
});

// 資產列表與資產詳情共用的判定（#1216）。
describe('flowActionsOf：兩頁共用', () => {
  const asset = (over: Partial<Parameters<typeof flowActionsOf>[1]> = {}) => ({ owned: true, archived: false, units: [{ rentalUnitId: 'U1', cases: [] as FlowActionCase[] }], ...over });

  it('屋主的資產：租賃、委託管理、委託租賃；業者受託的資產：依業別', () => {
    expect(flowActionsOf({ orgId: 'OW', capabilities: [] }, asset(), new Set())).toEqual(['lease', 'management', 'letting_mandate']);
    expect(flowActionsOf({ orgId: 'X', capabilities: ['rental_management'] }, asset({ owned: false }), new Set())).toEqual(['lease']);
  });

  it('已封存的資產不列任何可新增的案件', () => {
    expect(flowActionsOf({ orgId: 'OW', capabilities: [] }, asset({ archived: true }), new Set())).toEqual([]);
    expect(flowActionsOf({ orgId: 'X', capabilities: ['master_lease_business', 'rental_management'] }, asset({ owned: false, archived: true }), new Set(['U1']))).toEqual([]);
  });

  it('有已接受的住宅包租申請涵蓋的單位才列包租', () => {
    const viewer = { orgId: 'X', capabilities: ['master_lease_business'] as const };
    expect(flowActionsOf(viewer, asset({ owned: false }), new Set())).toEqual([]);
    expect(flowActionsOf(viewer, asset({ owned: false }), new Set(['U1']))).toEqual(['master_lease']);
  });
});
