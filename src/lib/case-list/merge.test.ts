import { describe, expect, it } from 'vitest';
import { mergeDemoRows } from './merge';
import type { CaseListRow } from './row';

const row = (over: Partial<CaseListRow>): CaseListRow => ({
  id: 'x',
  title: '甲路 1 號',
  property: '甲路 1 號',
  kind: 'management',
  state: 'draft',
  statusClass: 'not_started',
  step: 'parties',
  blockedBy: [],
  progress: { done: 0, total: 1 },
  host: '安家',
  termStart: null,
  termEnd: null,
  documentStates: [],
  keywords: '',
  facts: [],
  documents: [],
  ...over,
});

describe('mergeDemoRows：資料庫的案件優先，示範資料只補資料庫還沒有的', () => {
  it('資料庫已有同一件案件（同業務、同主辦、同物件）時，示範的那一列不再出現，即使示範的狀態在後面', () => {
    const real = [row({ id: 'DB1' })];
    const demo = [row({ id: 'M-01', state: 'active', statusClass: 'in_progress', step: 'ongoing', source: 'demo' })];
    expect(mergeDemoRows(real, demo)).toEqual({ rows: real, demoCount: 0 });
  });

  it('資料庫沒有的案件由示範資料補上，並標成示範', () => {
    const real = [row({ id: 'DB1' })];
    const demo = [row({ id: 'L-05c', kind: 'lease', property: '乙路 2 號', source: 'demo' })];
    const merged = mergeDemoRows(real, demo);
    expect(merged.rows.map((r) => r.id)).toEqual(['DB1', 'L-05c']);
    expect(merged.demoCount).toBe(1);
  });

  it('同一物件有兩件同業務同主辦的案件時，一對一相消，不多不少', () => {
    const real = [row({ id: 'DB1' }), row({ id: 'DB2', state: 'aborted', statusClass: 'ended' })];
    const demo = [row({ id: 'A', source: 'demo' }), row({ id: 'B', source: 'demo' }), row({ id: 'C', source: 'demo' })];
    const merged = mergeDemoRows(real, demo);
    expect(merged.rows.map((r) => r.id)).toEqual(['DB1', 'DB2', 'C']);
  });

  it('沒有示範資料時，只有資料庫的列', () => {
    const real = [row({ id: 'DB1' })];
    expect(mergeDemoRows(real, [])).toEqual({ rows: real, demoCount: 0 });
  });
});
