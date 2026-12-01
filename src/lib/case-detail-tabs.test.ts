import { describe, expect, it } from 'vitest';
import { caseTabsPlan, type CaseTabsInput } from './case-detail-tabs';

const base: CaseTabsInput = { caseKind: 'lease', state: 'active', showLedger: true, showSettlement: true, hasEvents: true };
const keys = (input: Partial<CaseTabsInput>) => caseTabsPlan({ ...base, ...input }).tabs.map((t) => t.key);
const labels = (input: Partial<CaseTabsInput>) => caseTabsPlan({ ...base, ...input }).tabs.map((t) => t.label);

describe('案件詳情的頁籤（#260）', () => {
  it('租賃案件：概況、帳務、點交與修繕、結算、事件', () => {
    expect(labels({})).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
    expect(keys({})).toEqual(['overview', 'billing', 'handover', 'settlement', 'events']);
  });

  it('委託管理案件：概況、帳務、點交、事件，網址值與租賃相同', () => {
    expect(labels({ caseKind: 'management', showSettlement: false })).toEqual(['概況', '帳務', '點交', '事件']);
    expect(keys({ caseKind: 'management', showSettlement: false })).toEqual(['overview', 'billing', 'handover', 'events']);
  });

  it('沒有內容或沒有權限的頁籤不顯示', () => {
    expect(keys({ showSettlement: false, hasEvents: false })).toEqual(['overview', 'billing', 'handover']);
    expect(keys({ showLedger: false, showSettlement: false, hasEvents: false })).toEqual(['overview']);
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
