import { describe, expect, it } from 'vitest';
import type { OverviewRowData } from './OverviewTemplate';
import { overviewFactText, type OverviewFact } from './overview-fact';

// 事實標籤必須帶數字（成因三：用抽象的狀態代替事實）。
// 下面的 @ts-expect-error 是型別層的證明：只給形容詞、給字串、少了數字，都過不了型別檢查。
// 哪一行變得合法，tsc 會回報「Unused '@ts-expect-error' directive」，npm run typecheck 就失敗。

describe('事實標籤', () => {
  it('文字只由事實與數字組成', () => {
    expect(overviewFactText({ kind: 'vacant', days: 77 })).toBe('空置 77 天');
    expect(overviewFactText({ kind: 'repair-open', days: 14 })).toBe('報修 14 天還沒修好');
    expect(overviewFactText({ kind: 'lease-ending', daysLeft: 45 })).toBe('租賃合約 45 天後到期');
    expect(overviewFactText({ kind: 'lease-ending', daysLeft: 0 })).toBe('租賃合約今天到期');
    expect(overviewFactText({ kind: 'registration-awaiting-transcript', days: 6 })).toBe('登錄申請已 6 天，待交謄本');
    expect(overviewFactText({ kind: 'registration-failed', days: 9 })).toBe('登錄申請已 9 天，未通過');
  });

  it('只給形容詞、給字串或少了數字，過不了型別檢查', () => {
    // @ts-expect-error 只有形容詞，沒有事實
    const adjective: OverviewFact = { kind: 'attention' };
    // @ts-expect-error 事實標籤不收字串
    const text: OverviewFact = '需要注意';
    // @ts-expect-error 少了天數
    const noNumber: OverviewFact = { kind: 'vacant' };
    // @ts-expect-error 天數必須是數字
    const wordForNumber: OverviewFact = { kind: 'vacant', days: '很久' };
    // @ts-expect-error 登錄申請的步驟沒有天數時，不能當事實
    const stepOnly: OverviewFact = { kind: 'registration-failed' };
    // @ts-expect-error 登錄申請的事實不收步驟的名稱當文字
    const stepLabel: OverviewFact = { kind: 'registration-awaiting-transcript', label: '待交謄本' };
    // @ts-expect-error 「標籤加數字」的列，數字必須是數字
    const countWord: OverviewRowData = { id: '1', kind: 'count', label: '出租中', value: '很多', unit: '間' };
    // @ts-expect-error 「標籤加數字」的列不帶事實標籤
    const countFact: OverviewRowData = { id: '1', kind: 'count', label: '出租中', value: 1, unit: '間', fact: { kind: 'vacant', days: 3 } };
    // @ts-expect-error 列的事實不收「標籤文字加色調」的舊寫法
    const row: OverviewRowData = { id: '1', icon: 'property', title: '臺北市某路 1 號', fact: { tone: 'danger', label: '有風險' } };
    // @ts-expect-error 列沒有只放一段字的狀態欄位
    const badge: OverviewRowData = { id: '1', icon: 'property', title: '臺北市某路 1 號', badge: { tone: 'warning', label: '需要注意' } };
    expect([adjective, text, noNumber, wordForNumber, stepOnly, stepLabel, countWord, countFact, row, badge]).toHaveLength(10);
  });
});
