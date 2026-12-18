import { describe, expect, it } from 'vitest';
import { availableFlowActions, type FlowActionCase, type FlowActionViewer } from './actions';

// 資產列的「發起流動」選單（#873 決定 10）：列出這件資產能新增的案件，不列出售。

const owner: FlowActionViewer = { side: 'owner', orgId: 'OW', capabilities: [] };
const op = (capabilities: FlowActionViewer['capabilities'], orgId = 'X'): FlowActionViewer => ({ side: 'operator', orgId, capabilities });
const c = (kind: FlowActionCase['kind'], state: FlowActionCase['state'], hostOrg = 'X'): FlowActionCase => ({ kind, state, hostOrg });

describe('發起流動', () => {
  it('屋主組織：租賃、委託管理、委託租賃、包租，依這個順序', () => {
    expect(availableFlowActions(owner, [[]])).toEqual(['lease', 'management', 'letting_mandate', 'master_lease']);
  });

  it('同一單位已有進行中的同種專屬期間案件時不列；已結束的不擋', () => {
    expect(availableFlowActions(owner, [[c('management', 'active'), c('letting_mandate', 'draft'), c('master_lease', 'signing')]])).toEqual(['lease']);
    expect(availableFlowActions(owner, [[c('management', 'expired'), c('letting_mandate', 'aborted'), c('master_lease', 'closed')]])).toEqual(['lease', 'management', 'letting_mandate', 'master_lease']);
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

  it('業者沒有業別時沒有動作', () => {
    expect(availableFlowActions(op([]), [[]])).toEqual([]);
  });

  it('沒有租賃單位（登錄申請還沒成立）時沒有動作', () => {
    expect(availableFlowActions(owner, [])).toEqual([]);
  });
});
