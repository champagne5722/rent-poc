// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TenantCaseDetail } from '@/lib/tenant';
import TenantCaseView from '../TenantCaseView';

// #929：次承租人在自己的案件頁看得到並能下載出租人簽的轉租同意確認書。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與下載連結。

const CASE_ID = '01HZ0000000000000000000001';
const DOC_ID = '01HZ0000000000000000000009';

function detail(extra: Partial<TenantCaseDetail> = {}): TenantCaseDetail {
  return {
    id: CASE_ID,
    orgName: '好住包租公司',
    state: 'signing',
    businessType: null,
    caseKind: 'sublease',
    title: '士林區某路 3 號',
    leaseStart: '2027-01-01',
    leaseEnd: '2027-12-31',
    monthlyRent: 20000,
    relation: 'lessee',
    lessorNames: ['好住包租公司'],
    contract: { status: 'awaiting_tenant', hasSignedPdf: false },
    enclosedCopies: [{ id: DOC_ID, documentType: 'sublease_consent', downloadable: true }],
    createdAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

const render = (d: TenantCaseDetail) => renderToStaticMarkup(createElement(TenantCaseView, { detail: d }));

describe('承租人案件頁的轉租同意確認書', () => {
  it('轉租案件：列出轉租同意確認書與下載連結', () => {
    const html = render(detail());
    expect(html).toContain('轉租同意確認書');
    expect(html).toContain(`href="/api/tenant/cases/${CASE_ID}/enclosed-copies/${DOC_ID}"`);
    expect(html).toContain('下載轉租同意確認書');
  });

  it('沒有可下載的電子檔（紙本簽署或取檔失敗）：寫該向誰索取，沒有下載連結', () => {
    const html = render(detail({ enclosedCopies: [{ id: DOC_ID, documentType: 'sublease_consent', downloadable: false }] }));
    expect(html).toContain('沒有可下載的電子檔，請向包租業者索取');
    expect(html).not.toContain('enclosed-copies');
  });

  it('轉租案件還沒有可下載的同意書：寫該找誰', () => {
    const html = render(detail({ enclosedCopies: [] }));
    expect(html).toContain('轉租同意確認書');
    expect(html).toContain('請聯絡包租業者');
  });

  it('租賃案件：沒有轉租同意確認書這一列', () => {
    const html = render(detail({ caseKind: 'lease', businessType: 'self_managed', enclosedCopies: [] }));
    expect(html).not.toContain('轉租同意確認書');
  });
});
