// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ContractDocMemberView } from '@/lib/contract-doc/member-view';
import ContractDocMember from './ContractDocMember';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/contracts/C1' }));

// 縮減檢視的畫面（#952）：只讀，只有稱謂與簽署進度，沒有操作區、附件、歷程與合約條件。

const doc: ContractDocMemberView = {
  id: 'C1',
  caseId: 'K1',
  caseTitle: '大安區溫馨兩房',
  documentName: '住宅包租契約書',
  statusLabel: '簽署中',
  nextStep: { headline: '輪到包租業者簽署', tone: 'progress' },
  parties: [{ title: '出租人' }, { title: '包租業者' }],
  signing: [
    { order: 1, role: '出租人', status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-01' },
    { order: 2, role: '包租業者', status: 'current', statusLabel: '輪到簽署', signedOn: null },
  ],
  signedPdfHref: null,
  contractDate: null,
};
const render = (d: ContractDocMemberView) => renderToStaticMarkup(createElement(ContractDocMember, { doc: d }));

describe('ContractDocMember', () => {
  it('簽完之後，屬性欄寫簽約日（#1315）；還沒有時不寫', () => {
    const html = render({ ...doc, statusLabel: '已完成', contractDate: '2026-12-23' });
    expect(html).toContain('簽約日');
    expect(html).toContain('2026-12-23');
    expect(render(doc)).not.toContain('簽約日');
  });

  it('標題、下一步、當事人稱謂與簽署進度（含已簽日期）', () => {
    const html = render(doc);
    expect(html).toContain('住宅包租契約書');
    expect(html).toContain('輪到包租業者簽署');
    expect(html).toContain('當事人');
    expect(html).toContain('簽署進度');
    expect(html).toContain('1/2');
    expect(html).toContain('已簽署');
    expect(html).toContain('2026-12-01');
    expect(html).toContain('aria-current="step"');
  });

  it('沒有操作區、附件、歷程、合約條件與預覽；沒有已簽 PDF 時沒有下載', () => {
    const html = render(doc);
    for (const text of ['設備附件', '合約歷程', '相關內容', '委託標的', '預覽', '稽核軌跡', '繼續編輯', '下載已簽 PDF']) expect(html, text).not.toContain(text);
  });

  it('已簽 PDF 的連結只在給了連結時出現', () => {
    const html = render({ ...doc, signedPdfHref: '/api/cases/K1/master-lease-contract' });
    expect(html).toContain('下載已簽 PDF');
    expect(html).toContain('href="/api/cases/K1/master-lease-contract"');
  });

  it('屋主的麵包屑從資產總覽進入，不走案件列表（ADR-0113 決議 1，#1118）', () => {
    const html = render(doc);
    expect(html).toContain('資產總覽');
    expect(html).toContain('href="/owner"');
    expect(html).toContain('href="/owner/cases/K1"');
    expect(html).not.toContain('href="/cases"');
  });
});
