// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CaseHistoryEntry } from '@/lib/case-history';
import { CaseHistoryList } from './CaseHistorySection';

// 不動產詳情的出租履歷（#1178，#1028 使用者故事 14）。

const base: CaseHistoryEntry = {
  caseId: '01HZZZZZZZZZZZZZZZZZZZZZZA',
  own: true,
  caseKind: 'lease',
  periodStart: '2025-01-01',
  periodEnd: '2025-12-31',
  endedOn: '2025-12-31',
  endReason: 'expiry',
  neverStarted: false,
  endReasonText: null,
};
const render = (entries: CaseHistoryEntry[]) => renderToStaticMarkup(createElement(CaseHistoryList, { entries }));

describe('出租履歷', () => {
  it('沒有履歷時顯示空狀態，說明結案、終止或到期後會自動寫進來', () => {
    const html = render([]);
    expect(html).toContain('還沒有出租履歷');
    expect(html).toContain('結案、終止或到期');
    expect(html).not.toContain('<li');
  });

  it('每筆顯示業務種類、期間、結束日與結束原因', () => {
    const html = render([base]);
    for (const t of ['租賃案件', '2025-01-01', '2025-12-31', '結束日', '到期']) expect(html).toContain(t);
  });

  it('六種結束原因用定案的詞', () => {
    const reasons = { expiry: '到期', early_termination: '提前終止', owner_release: '屋主結束此案件', handover: '舊制移交', unspecified: '未說明', renewal: '續約' } as const;
    for (const [reason, label] of Object.entries(reasons)) {
      expect(render([{ ...base, endReason: reason as CaseHistoryEntry['endReason'] }])).toContain(label);
    }
  });

  it('提前終止的原因文字會顯示', () => {
    const html = render([{ ...base, endReason: 'early_termination', endReasonText: '承租人搬離外縣市' }]);
    expect(html).toContain('承租人搬離外縣市');
  });

  it('自己組織的案件有案件連結，別的組織的沒有', () => {
    const own = render([base]);
    expect(own).toContain('href="/cases/01HZZZZZZZZZZZZZZZZZZZZZZA"');
    const other = render([{ ...base, own: false, caseId: null }]);
    expect(other).not.toContain('href=');
    expect(other).toContain('租賃案件');
  });

  it('沒有期間時不出現 null，寫「期間未記錄」', () => {
    const html = render([{ ...base, periodStart: null, periodEnd: null }]);
    expect(html).not.toContain('null');
    expect(html).toContain('期間未記錄');
  });

  it('依 API 給的順序排列（新的在前）', () => {
    const html = render([{ ...base, endedOn: '2026-06-30', periodEnd: '2026-06-30' }, base]);
    expect(html.indexOf('2026-06-30')).toBeLessThan(html.indexOf('2025-12-31'));
  });
});
