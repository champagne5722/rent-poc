// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailDocumentAction, CaseDetailItem, CaseDetailView } from '@/lib/case-detail/view';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseDetailNext from './CaseDetailNext';
import { SendDocumentConfirmSummary, WithdrawConfirmSummary } from './CaseDocumentActions';
import { signingLease } from './test-fixtures';

// 新版案件詳情文件項目列上的操作（#1047）：重送附件二、送簽不動產說明書、下載已簽檔。
// 判斷由 lib/case-detail/document-actions 給出；這裡檢查畫面：按鈕出現的位置、停用原因、確認內容、主要按鈕數量。

// 官方外框讀目前的網址（側欄反白），頁籤讀網址的 tab 參數（#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const base = signingLease();
const item = (requirementKey: string, title: string, over: Partial<CaseDetailItem> = {}): CaseDetailItem => ({
  requirementKey, title, required: true, status: 'todo', statusLabel: '還沒送簽', next: '送簽', tone: 'current', documentId: null, ...over,
});
const consent = (over: Partial<CaseDetailDocumentAction> = {}): CaseDetailDocumentAction => ({
  type: 'sublease_consent',
  send: { label: '重送附件二', enabled: true, disabledReason: null, recipients: [{ role: '出租人', name: '陳大明' }], documentName: '附件二 轉租同意確認書' },
  download: null,
  withdraw: null,
  ...over,
});
const disclosure = (over: Partial<CaseDetailDocumentAction> = {}): CaseDetailDocumentAction => ({
  type: 'property_disclosure',
  send: { label: '送簽不動產說明書', enabled: true, disabledReason: null, recipients: [{ role: '經紀人', name: '周經紀' }], documentName: '不動產說明書' },
  download: null,
  withdraw: null,
  ...over,
});
const render = (key: string, title: string, action: CaseDetailDocumentAction | undefined, over: Partial<CaseDetailView> = {}, itemOver: Partial<CaseDetailItem> = {}) =>
  renderToStaticMarkup(
    createElement(CaseDetailNext, {
      detail: { ...base, scope: 'host', signingItems: [item(key, title, itemOver)], otherItems: [], mainAction: undefined, ...(action ? { documentActions: { [key]: action } } : {}), ...over },
    }),
  );
const primaries = (html: string) => html.match(/data-slot="button"[^>]*data-variant="default"/g) ?? [];

describe('文件項目列上的操作', () => {
  it('附件二送失敗：該列出現「重送附件二」按鈕，不是連結；確認視窗在按下之前不出現', () => {
    const html = render('master_lease.sublease_consent', '附件二', consent());
    expect(html).toMatch(/<button[^>]*>重送附件二<\/button>/);
    expect(html).not.toMatch(/<a[^>]*>重送附件二<\/a>/);
    expect(html).not.toContain('role="alertdialog"');
  });

  it('沒有操作時列上沒有任何送簽按鈕', () => {
    const html = render('master_lease.sublease_consent', '附件二', undefined);
    expect(text(html)).not.toContain('重送附件二');
  });

  it('不動產說明書不能送：按鈕停用，原因寫在旁邊（不只放在提示框）', () => {
    const html = render('lease.property_disclosure', '不動產說明書', disclosure({ send: { label: '送簽不動產說明書', enabled: false, disabledReason: '經紀業者還沒上傳不動產說明書', recipients: [], documentName: '不動產說明書' } }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>送簽不動產說明書<\/button>/);
    expect(text(html)).toContain('經紀業者還沒上傳不動產說明書');
    expect(html).toMatch(/aria-describedby="[^"]+"/);
  });

  it('已簽：列上有下載已簽檔的連結，按下由畫面攔截', () => {
    const html = render('lease.property_disclosure', '不動產說明書', disclosure({ send: null, download: { documentId: 'D1', label: '下載不動產說明書' } }), {}, { status: 'done', statusLabel: '已完成', next: null, tone: 'done' });
    expect(html).toMatch(/<a[^>]*href="\/api\/cases\/[^"]+\/documents\/D1\/file"[^>]*>下載不動產說明書<\/a>/);
  });

  it('列上的按鈕都不是主要按鈕：和主要動作並存時，每個畫面仍至多一顆', () => {
    expect(primaries(render('master_lease.sublease_consent', '附件二', consent()))).toHaveLength(0);
    expect(primaries(render('lease.property_disclosure', '不動產說明書', disclosure()))).toHaveLength(0);
  });

  it('案件成員（scope 是 member）看不到任何操作，即使資料裡帶了', () => {
    const html = render('master_lease.sublease_consent', '附件二', consent(), { scope: 'member' });
    expect(text(html)).not.toContain('重送附件二');
  });
});

describe('送簽前的再次確認', () => {
  it('確認內容寫出文件名稱與收件人（依簽署順序）', () => {
    const html = renderToStaticMarkup(
      createElement(SendDocumentConfirmSummary, { documentName: '不動產說明書', recipients: [{ role: '經紀人', name: '周經紀' }, { role: '出租人', name: '陳大明' }, { role: '承租人', name: '林小華' }] }),
    );
    const t = text(html);
    expect(t).toContain('不動產說明書');
    expect(t.indexOf('周經紀')).toBeLessThan(t.indexOf('陳大明'));
    expect(t.indexOf('陳大明')).toBeLessThan(t.indexOf('林小華'));
  });

  it('沿用送簽確認視窗的元件與下載的做法，不另寫一套', () => {
    const source = readRepoFile('src/components/case-detail/CaseDocumentActions.tsx');
    expect(source).toMatch(/AlertDialog/);
    expect(source).toMatch(/DownloadLink/);
    expect(source).not.toMatch(/from 'antd'/);
  });
});

describe('撤回簽署中的文件（#1084）', () => {
  const withdraw = { label: '撤回' as const, documentId: 'D1', documentName: '不動產說明書', notified: [{ role: '經紀人', name: '周經紀', signed: true }, { role: '出租人', name: '陳大明', signed: false }] };
  const signingItem = { status: 'signing' as const, statusLabel: '簽署中', next: null, tone: 'current' as const };

  it('簽署中：該列出現「撤回」按鈕，危險樣式（框線加危險色字），不是主要按鈕；確認視窗在按下之前不出現', () => {
    const html = render('lease.property_disclosure', '不動產說明書', disclosure({ send: null, withdraw }), {}, signingItem);
    const button = html.match(/<button[^>]*>撤回<\/button>/)?.[0] ?? '';
    expect(button).toContain('text-destructive');
    expect(button).toContain('data-variant="outline"');
    expect(primaries(html)).toHaveLength(0);
    expect(html).not.toContain('role="alertdialog"');
  });

  it('沒有撤回操作時列上沒有「撤回」', () => {
    const html = render('lease.property_disclosure', '不動產說明書', disclosure({ send: null }), {}, signingItem);
    expect(text(html)).not.toContain('撤回');
  });

  it('案件成員（scope 是 member）看不到撤回，即使資料裡帶了', () => {
    const html = render('lease.property_disclosure', '不動產說明書', disclosure({ send: null, withdraw }), { scope: 'member' }, signingItem);
    expect(text(html)).not.toContain('撤回');
  });

  it('確認內容寫出文件名稱與已收到簽署通知的對象，並說明後果', () => {
    const t = text(renderToStaticMarkup(createElement(WithdrawConfirmSummary, { documentName: withdraw.documentName, notified: withdraw.notified })));
    expect(t).toContain('不動產說明書');
    expect(t).toContain('周經紀');
    expect(t).toContain('已簽');
    expect(t).toContain('陳大明');
    expect(t).toContain('待簽');
  });

  it('查不到已通知的對象時，寫通用說明，不顯示空清單', () => {
    const t = text(renderToStaticMarkup(createElement(WithdrawConfirmSummary, { documentName: '附件二 轉租同意確認書', notified: [] })));
    expect(t).toContain('附件二 轉租同意確認書');
    expect(t).toContain('已收到簽署通知的對象');
    expect(t).not.toContain('已簽');
    expect(t).not.toContain('待簽');
  });

  it('危險按鈕不用預設的 destructive 變體當觸發鈕（對比不足），確認鍵用實心紅底白字，沿用 AlertDialog', () => {
    const source = readRepoFile('src/components/case-detail/CaseDocumentActions.tsx');
    expect(source).toMatch(/className=\{DANGER_TRIGGER\}/);
    expect(readRepoFile('src/components/workspace/danger-trigger.ts')).toMatch(/border-destructive\/50 text-destructive/);
    expect(source).toMatch(/bg-destructive text-white/);
  });
});
