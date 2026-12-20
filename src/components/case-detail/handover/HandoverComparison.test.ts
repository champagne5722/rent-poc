// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MoveOutComparison } from '@/lib/inspection-records/types';
import HandoverComparison from './HandoverComparison';

// 退租點交與入住點交的設備逐列對照（#1100）。只描述差異，不寫誰負責、不寫扣多少。

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const data = (over: Partial<MoveOutComparison> = {}): MoveOutComparison => ({
  baseline: 'move_in_record',
  moveInRecordId: 'I-in',
  comparison: {
    rows: [
      { kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' },
      { kind: 'changed', rowNo: 1, name: '冰箱', from: '正常', to: '門把鬆脫' },
      { kind: 'added', rowNo: 2, name: '電視', condition: '正常' },
      { kind: 'missing', rowNo: 3, name: '洗衣機', condition: '正常' },
    ],
    meters: [
      { meter: 'electricity', moveIn: 100, moveOut: 180, delta: 80, status: 'increased' },
      { meter: 'gas', moveIn: null, moveOut: 20, delta: null, status: 'not_comparable' },
    ],
    hasRowDifferences: true,
    counts: { unchanged: 1, changed: 1, added: 1, missing: 1 },
  } as MoveOutComparison['comparison'],
  ...over,
});
const render = (d: MoveOutComparison, draft = false) => renderToStaticMarkup(createElement(HandoverComparison, { data: d, draft }));

describe('退租點交對照入住點交', () => {
  it('每列設備寫入住時與退租時的狀態與差異標籤', () => {
    const t = text(render(data()));
    expect(t).toContain('與入住點交對照');
    expect(t).toContain('相同 1 列，有變動 1 列，新增 1 列，缺少 1 列');
    expect(t).toMatch(/冰箱\|+有變動/);
    expect(t).toContain('入住時：正常');
    expect(t).toContain('退租時：門把鬆脫');
    expect(t).toContain('入住點交沒有這一列');
    expect(t).toContain('退租點交沒有這一列');
  });

  it('度數寫入住、退租與差值；沒有入住度數時寫無入住度數可比', () => {
    const t = text(render(data()));
    expect(t).toContain('電表');
    expect(t).toContain('差：');
    expect(t).toContain('無入住度數可比');
  });

  it('基準是合約附件時只寫退租時的狀態，不標有變動', () => {
    const t = text(render(data({ baseline: 'contract_annex', moveInRecordId: null })));
    expect(t).toContain('沒有入住點交，對照合約的設備附件');
    expect(t).not.toContain('有變動');
    expect(t).toContain('退租時：門把鬆脫');
  });

  it('草稿加一句「對照的是已儲存的草稿」；沒有設備列時寫沒有可對照', () => {
    expect(text(render(data(), true))).toContain('對照的是已儲存的草稿');
    const empty = data();
    empty.comparison = { ...empty.comparison, rows: [] };
    expect(text(render(empty))).toContain('沒有設備列可對照');
  });
});
