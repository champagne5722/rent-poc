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

  it('代管業者：能新增租賃。只有經紀業別的業者不列租賃：伺服端的代管租賃案件要求代管業別（#1249）', () => {
    expect(availableFlowActions(op(['rental_management']), [[]])).toEqual(['lease']);
    expect(availableFlowActions(op(['brokerage']), [[]])).toEqual([]);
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
    expect(availableFlowActions(mlb, [[]], { masterLease: [true] })).toEqual(['master_lease']);
    expect(availableFlowActions(mlb, [[]], { masterLease: [false] })).toEqual([]);
    expect(availableFlowActions(mlb, [[c('master_lease', 'signing')]], { masterLease: [true] })).toEqual([]);
    expect(availableFlowActions(mlb, [[c('master_lease', 'aborted')]], { masterLease: [true] })).toEqual(['master_lease']);
    expect(availableFlowActions(mlb, [[c('master_lease', 'active')], []], { masterLease: [true, true] })).toEqual(['master_lease', 'sublease']);
  });

  it('沒有包租業別的業者，申請再多也不列包租', () => {
    expect(availableFlowActions(op(['rental_management']), [[]], { masterLease: [true] })).toEqual(['lease']);
  });

  // 委託管理與委託租賃：業者從已接受、涵蓋這個租賃單位的申請建立（ADR-0112 決議 10，#1249）
  describe('業者的委託管理與委託租賃', () => {
    const mgr = op(['rental_management']);
    const brk = op(['brokerage']);
    it('有對應業別，且有已接受的對應申請涵蓋的單位才列；順序是租賃、委託管理、委託租賃、包租、轉租', () => {
      expect(availableFlowActions(mgr, [[]], { management: [true] })).toEqual(['lease', 'management']);
      expect(availableFlowActions(brk, [[]], { lettingMandate: [true] })).toEqual(['letting_mandate']);
      expect(availableFlowActions(op(['rental_management', 'brokerage', 'master_lease_business']), [[c('master_lease', 'active')]], { management: [true], lettingMandate: [true], masterLease: [true] })).toEqual(['lease', 'management', 'letting_mandate', 'sublease']);
    });
    it('沒有這種申請不列', () => {
      expect(availableFlowActions(mgr, [[]], { management: [false] })).toEqual(['lease']);
      expect(availableFlowActions(mgr, [[]])).toEqual(['lease']);
      expect(availableFlowActions(brk, [[]], { lettingMandate: [false] })).toEqual([]);
    });
    it('缺業別時，申請再多也不列', () => {
      expect(availableFlowActions(brk, [[]], { management: [true] })).toEqual([]);
      expect(availableFlowActions(mgr, [[]], { lettingMandate: [true] })).toEqual(['lease']);
    });
    it('同一個租賃單位已有進行中的同種案件不列；已結束的不擋；別家業者主辦的也算', () => {
      expect(availableFlowActions(mgr, [[c('management', 'draft')]], { management: [true] })).toEqual(['lease']);
      expect(availableFlowActions(mgr, [[c('management', 'active', 'OTHER')]], { management: [true] })).toEqual(['lease']);
      expect(availableFlowActions(mgr, [[c('management', 'terminated')]], { management: [true] })).toEqual(['lease', 'management']);
      expect(availableFlowActions(brk, [[c('letting_mandate', 'signing')]], { lettingMandate: [true] })).toEqual([]);
    });
    it('申請涵蓋的單位與沒有進行中案件的單位必須是同一個：申請涵蓋的單位已有案件時，別的單位空著也不列', () => {
      expect(availableFlowActions(brk, [[c('letting_mandate', 'active')], []], { lettingMandate: [true, false] })).toEqual([]);
      expect(availableFlowActions(brk, [[c('letting_mandate', 'active')], []], { lettingMandate: [true, true] })).toEqual(['letting_mandate']);
    });
  });

  it('唯讀成員（沒有建立案件的權限）：不列任何動作，不論業別與身分', () => {
    expect(availableFlowActions({ ...owner, canCreate: false }, [[]])).toEqual([]);
    expect(availableFlowActions({ ...op(['rental_management']), canCreate: false }, [[]], { management: [true] })).toEqual([]);
    expect(availableFlowActions({ ...owner, canCreate: true }, [[]])).toEqual(['lease', 'management', 'letting_mandate']);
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
    expect(flowActionsOf({ orgId: 'OW', capabilities: [] }, asset(), {})).toEqual(['lease', 'management', 'letting_mandate']);
    expect(flowActionsOf({ orgId: 'X', capabilities: ['rental_management'] }, asset({ owned: false }), {})).toEqual(['lease']);
  });

  it('兩頁共用的輸入：委託申請涵蓋的單位與唯讀成員（#1249）', () => {
    const viewer = { orgId: 'X', capabilities: ['rental_management', 'brokerage'] as const };
    expect(flowActionsOf(viewer, asset({ owned: false }), { management: new Set(['U1']), lettingMandate: new Set(['U1']) })).toEqual(['lease', 'management', 'letting_mandate']);
    expect(flowActionsOf(viewer, asset({ owned: false }), { management: new Set(['U2']) })).toEqual(['lease']);
    expect(flowActionsOf({ ...viewer, canCreate: false }, asset({ owned: false }), { management: new Set(['U1']) })).toEqual([]);
  });

  it('已封存的資產不列任何可新增的案件', () => {
    expect(flowActionsOf({ orgId: 'OW', capabilities: [] }, asset({ archived: true }), {})).toEqual([]);
    expect(flowActionsOf({ orgId: 'X', capabilities: ['master_lease_business', 'rental_management'] }, asset({ owned: false, archived: true }), { masterLease: new Set(['U1']) })).toEqual([]);
  });

  it('有已接受的住宅包租申請涵蓋的單位才列包租', () => {
    const viewer = { orgId: 'X', capabilities: ['master_lease_business'] as const };
    expect(flowActionsOf(viewer, asset({ owned: false }), {})).toEqual([]);
    expect(flowActionsOf(viewer, asset({ owned: false }), { masterLease: new Set(['U1']) })).toEqual(['master_lease']);
  });

  describe('整戶被分租單位取代之後（#1255）', () => {
    const viewer = { orgId: 'X', capabilities: ['master_lease_business', 'rental_management', 'brokerage'] as const };
    const subdivided = (wholeCases: FlowActionCase[] = []) => asset({ owned: false, units: [{ rentalUnitId: 'S1', cases: [] as FlowActionCase[] }], retiredUnits: [{ rentalUnitId: 'W', cases: wholeCases }] });
    const covered = { masterLease: new Set(['W']), management: new Set(['W']), lettingMandate: new Set(['W']) };
    const open = (kind: FlowActionCase['kind']): FlowActionCase => ({ kind, state: 'active', hostOrg: 'X' });

    it('申請原本涵蓋的整戶空著：三種都列', () => {
      expect(flowActionsOf(viewer, subdivided(), covered)).toEqual(['lease', 'management', 'letting_mandate', 'master_lease']);
    });

    it('來源集合沒有整戶（讀申請時已把業者新增的分租單位排除）：不列', () => {
      expect(flowActionsOf(viewer, subdivided(), { masterLease: new Set(), management: new Set(), lettingMandate: new Set() })).toEqual(['lease']);
    });

    it('整戶已有進行中的同種案件：該種不列，分租單位空著也不補上', () => {
      // 整戶上生效的包租案件讓轉租可列（#1255）
      expect(flowActionsOf(viewer, subdivided([open('management'), open('letting_mandate'), open('master_lease')]), covered)).toEqual(['lease', 'sublease']);
      expect(flowActionsOf(viewer, subdivided([open('management')]), covered)).toEqual(['lease', 'letting_mandate', 'master_lease']);
    });

    it('整戶的案件已結束：照列', () => {
      expect(flowActionsOf(viewer, subdivided([{ kind: 'management', state: 'closed', hostOrg: 'X' }]), covered)).toContain('management');
    });
  });

  describe('代管租賃與轉租的來源（#1255）', () => {
    const viewer = { orgId: 'X', capabilities: ['rental_management', 'master_lease_business'] as const, today: '2026-12-21' };
    const master = (over: Partial<FlowActionCase> = {}): FlowActionCase => ({ kind: 'master_lease', state: 'active', hostOrg: 'X', termStart: '2026-01-01', termEnd: '2027-12-31', ...over });

    it('代表單位沒有委託管理申請涵蓋（只靠包租或委託租賃申請持有）：不列代管租賃', () => {
      expect(flowActionsOf(viewer, asset({ owned: false, repUnitId: 'U1' }), { lease: new Set() })).toEqual([]);
      expect(flowActionsOf(viewer, asset({ owned: false, repUnitId: 'U1' }), { lease: new Set(['U1']) })).toEqual(['lease']);
    });

    it('沒給代表單位時不判斷代管租賃的來源', () => {
      expect(flowActionsOf(viewer, asset({ owned: false }), {})).toEqual(['lease']);
    });

    it('整戶上有生效的包租案件，分租單位取代整戶後仍列轉租', () => {
      const subdivided = asset({ owned: false, units: [{ rentalUnitId: 'S1', cases: [] as FlowActionCase[] }], retiredUnits: [{ rentalUnitId: 'W', cases: [master()] }] });
      expect(flowActionsOf(viewer, subdivided, {})).toEqual(['lease', 'sublease']);
    });

    it('包租案件租期已屆滿、還沒生效、不是自己主辦：不列轉租', () => {
      const on = (c: FlowActionCase) => asset({ owned: false, units: [{ rentalUnitId: 'U1', cases: [c] }] });
      expect(flowActionsOf(viewer, on(master({ termEnd: '2026-12-20' })), {})).toEqual(['lease']);
      expect(flowActionsOf(viewer, on(master({ state: 'signing' })), {})).toEqual(['lease']);
      expect(flowActionsOf(viewer, on(master({ hostOrg: 'Y' })), {})).toEqual(['lease']);
      expect(flowActionsOf(viewer, on(master({ termEnd: '2026-12-21' })), {})).toEqual(['lease', 'sublease']);
    });
  });
});
