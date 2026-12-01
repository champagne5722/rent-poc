import { describe, expect, it } from 'vitest';
import { caseTabsPlan, type CaseTabsInput } from './case-detail-tabs';

const base: CaseTabsInput = { caseKind: 'lease', state: 'active', showLedger: true, showSettlement: true, hasEvents: true };
const keys = (input: Partial<CaseTabsInput>) => caseTabsPlan({ ...base, ...input }).tabs.map((t) => t.key);
const labels = (input: Partial<CaseTabsInput>) => caseTabsPlan({ ...base, ...input }).tabs.map((t) => t.label);

describe('案件詳情的頁籤（#260）', () => {
  it('租賃類案件在結算中：概況、帳務、點交與修繕、結算、事件', () => {
    expect(labels({ state: 'settling' })).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
    expect(keys({ state: 'settling' })).toEqual(['overview', 'billing', 'handover', 'settlement', 'events']);
  });

  it('委託管理案件：只有概況與事件，沒有帳務、點交與修繕、結算', () => {
    for (const state of ['draft', 'signing', 'active', 'terminated', 'expired', 'aborted'] as const) {
      expect(keys({ caseKind: 'management', state }), state).toEqual(['overview', 'events']);
    }
  });

  it('點交與修繕只在生效中以後顯示，結算只在結算中與已結案顯示', () => {
    expect(keys({ state: 'draft' })).toEqual(['overview', 'billing', 'events']);
    expect(keys({ state: 'signing' })).toEqual(['overview', 'billing', 'events']);
    expect(keys({ state: 'aborted' })).toEqual(['overview', 'billing', 'events']);
    expect(keys({ state: 'active' })).toEqual(['overview', 'billing', 'handover', 'events']);
    expect(keys({ state: 'move_out' })).toEqual(['overview', 'billing', 'handover', 'events']);
    expect(keys({ state: 'closed' })).toEqual(['overview', 'billing', 'handover', 'settlement', 'events']);
  });

  it('沒有權限或沒有內容的頁籤不顯示', () => {
    expect(keys({ state: 'settling', showSettlement: false, hasEvents: false })).toEqual(['overview', 'billing', 'handover']);
    expect(keys({ state: 'settling', showLedger: false, showSettlement: false, hasEvents: false })).toEqual(['overview']);
  });

  it('預設開概況，退租中開點交與修繕，結算中開結算', () => {
    expect(caseTabsPlan(base).defaultKey).toBe('overview');
    expect(caseTabsPlan({ ...base, state: 'move_out' }).defaultKey).toBe('handover');
    expect(caseTabsPlan({ ...base, state: 'settling' }).defaultKey).toBe('settlement');
    expect(caseTabsPlan({ ...base, state: 'closed' }).defaultKey).toBe('overview');
  });

  it('預設的頁籤不顯示時開概況', () => {
    expect(caseTabsPlan({ ...base, state: 'settling', showSettlement: false }).defaultKey).toBe('overview');
    expect(caseTabsPlan({ ...base, state: 'move_out', showLedger: false }).defaultKey).toBe('overview');
  });
});
