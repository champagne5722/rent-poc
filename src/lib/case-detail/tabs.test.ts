import { describe, expect, it } from 'vitest';
import { CASE_TAB_LABEL, type CaseTabKey } from '../case-detail-tabs';
import { CASE_STATES } from '../case-model/types';
import { caseDetailTabs, CASE_TAB_PARAM } from './tabs';

// 新版案件詳情的頁籤骨架（#1046）：哪些頁籤顯示、預設開哪一個、下一步連到哪一個。
// 規則沿用 case-detail-tabs（案件種類與狀態）；新版再加一條：頁籤沒有內容就不顯示。「有內容」由呼叫端傳 available。

const ALL: CaseTabKey[] = ['overview', 'billing', 'handover', 'settlement', 'events'];
const plan = (o: Partial<Parameters<typeof caseDetailTabs>[0]> = {}) => caseDetailTabs({ kind: 'lease', state: 'active', scope: 'host', available: ALL, ...o });
const keys = (o: Partial<Parameters<typeof caseDetailTabs>[0]> = {}) => plan(o).tabs.map((t) => t.key);

describe('新版案件詳情的頁籤骨架（#1046）', () => {
  it('網址參數是 tab，頁籤名稱照 #1040 到 #1044 與 #966 約定的五個', () => {
    expect(CASE_TAB_PARAM).toBe('tab');
    expect(Object.values(CASE_TAB_LABEL)).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
  });

  it('沒有內容的頁籤不顯示：還沒有任何內容時只剩概況', () => {
    expect(keys({ available: [] })).toEqual(['overview']);
    expect(keys({ available: ['overview'] })).toEqual(['overview']);
    expect(keys({ state: 'settling', available: [] })).toEqual(['overview']);
  });

  it('有內容的頁籤依案件種類與狀態顯示，順序固定', () => {
    expect(keys({ state: 'settling' })).toEqual(['overview', 'billing', 'handover', 'settlement', 'events']);
    expect(keys({ state: 'active' })).toEqual(['overview', 'billing', 'handover', 'events']);
    expect(keys({ state: 'draft' })).toEqual(['overview', 'billing', 'events']);
    expect(keys({ state: 'active', available: ['handover', 'events'] })).toEqual(['overview', 'handover', 'events']);
    expect(keys({ state: 'active', available: ['billing'] })).toEqual(['overview', 'billing']);
  });

  it('委託案件只有概況與事件，即使有人傳了帳務與點交的內容', () => {
    for (const kind of ['management', 'letting_mandate'] as const) {
      expect(keys({ kind, state: 'active' })).toEqual(['overview', 'events']);
    }
  });

  it('別的組織的成員只看到概況，不因骨架多看到操作', () => {
    for (const state of CASE_STATES) {
      expect(keys({ scope: 'member', state }), state).toEqual(['overview']);
    }
  });

  it('預設開概況；退租中開點交與修繕；結算中開結算', () => {
    expect(plan({ state: 'active' }).defaultKey).toBe('overview');
    expect(plan({ state: 'closed' }).defaultKey).toBe('overview');
    expect(plan({ state: 'move_out' }).defaultKey).toBe('handover');
    expect(plan({ state: 'settling' }).defaultKey).toBe('settlement');
  });

  it('預設的頁籤沒有內容時開概況', () => {
    expect(plan({ state: 'move_out', available: ['overview', 'billing'] }).defaultKey).toBe('overview');
    expect(plan({ state: 'settling', available: ['overview', 'handover'] }).defaultKey).toBe('overview');
    expect(plan({ state: 'settling', available: [] }).defaultKey).toBe('overview');
  });

  it('預設頁籤一定在清單裡：列舉所有種類、狀態與內容組合', () => {
    let checked = 0;
    for (const kind of ['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'] as const) {
      for (const state of CASE_STATES) {
        for (const scope of ['host', 'member'] as const) {
          for (let mask = 0; mask < 16; mask += 1) {
            const available = (['billing', 'handover', 'settlement', 'events'] as const).filter((_, i) => mask & (1 << i));
            const p = caseDetailTabs({ kind, state, scope, available });
            expect(p.tabs.map((t) => t.key), `${kind}/${state}/${scope}/${mask}`).toContain(p.defaultKey);
            expect(p.tabs[0].key).toBe('overview');
            if (p.linkToTab) expect(p.tabs.map((t) => t.key)).toContain(p.linkToTab);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(5 * 9 * 2 * 16);
  });

  it('下一步的連結：退租中到點交與修繕，結算中到結算，生效中的租賃類案件到點交與修繕', () => {
    expect(plan({ state: 'move_out' }).linkToTab).toBe('handover');
    expect(plan({ state: 'settling' }).linkToTab).toBe('settlement');
    expect(plan({ state: 'active' }).linkToTab).toBe('handover');
    expect(plan({ kind: 'sublease', state: 'active' }).linkToTab).toBe('handover');
  });

  it('下一步的連結：目標頁籤沒有顯示時不放連結；其他狀態、委託案件與成員沒有連結', () => {
    expect(plan({ state: 'move_out', available: ['billing'] }).linkToTab).toBeNull();
    expect(plan({ state: 'settling', available: [] }).linkToTab).toBeNull();
    expect(plan({ state: 'draft' }).linkToTab).toBeNull();
    expect(plan({ state: 'closed' }).linkToTab).toBeNull();
    expect(plan({ kind: 'management', state: 'active' }).linkToTab).toBeNull();
    expect(plan({ scope: 'member', state: 'move_out' }).linkToTab).toBeNull();
  });

  it('連結文字用頁籤名稱的唯一來源', () => {
    expect(plan({ state: 'settling' }).tabs.find((t) => t.key === 'settlement')?.label).toBe(CASE_TAB_LABEL.settlement);
  });
});
