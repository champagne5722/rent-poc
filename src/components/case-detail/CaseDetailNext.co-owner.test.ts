// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CASE_CO_OWNER_TEXT, CO_OWNER_GAP_TEXT } from '@/lib/case-detail/co-owner-consent';
import type { CaseDetailCoOwnerConsent, CaseDetailView } from '@/lib/case-detail/view';
import CaseDetailNext from './CaseDetailNext';

// 案件詳情的共有人同意區掛在概況（#1052）。這裡檢查整頁：哪些案件看得到這一區、業者主辦的 HTML 沒有票數、姓名與列號。
// 不引用示範資料：詳情資料在這個檔案內建。

// 官方外框讀目前的網址（側欄反白），頁籤讀網址的 tab 參數（#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const detail = (over: Partial<CaseDetailView> = {}): CaseDetailView => ({
  id: 'C1',
  title: '臺北市大安區測試路 1 號',
  kind: 'master_lease',
  caseName: '包租案件',
  state: 'draft',
  stateLabel: '草稿',
  stateTone: 'neutral',
  step: 'parties',
  stepNumber: 2,
  host: '甲管理公司',
  nextStep: { headline: '共有人同意書：還缺共有人同意。', owner: null, tone: 'progress' },
  prerequisites: [],
  progress: { done: 0, total: 3 },
  signingItems: [{ requirementKey: 'master_lease.co_owner_consent', title: '共有人同意書', required: true, status: 'todo', statusLabel: '待準備', next: '還缺共有人同意。', tone: 'current', documentId: null }],
  otherItems: [],
  deadlines: [],
  facts: [{ label: '狀態', value: '草稿' }],
  scope: 'host',
  ...over,
});
const render = (over: Partial<CaseDetailView>) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: detail(over) }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('案件詳情概況的共有人同意區', () => {
  it('業者主辦：這一區只有完成了沒有與原因；整頁 HTML 沒有票數、姓名、列號與上傳', () => {
    const status: CaseDetailCoOwnerConsent = { mode: 'status', met: false, gap: 'unclear' };
    const html = render({ coOwnerConsent: status });
    expect(html).toContain('id="co-owner-consent"');
    expect(text(html)).not.toContain(CASE_CO_OWNER_TEXT.statusNote);
    expect(text(html)).toContain(CO_OWNER_GAP_TEXT.unclear);
    expect(html).not.toMatch(/data-row=|role="checkbox"|type="file"|應有部分|agreed|row_no/);
    expect(text(html)).not.toMatch(/\d+ 位/);
  });

  it('沒有共有人同意區的案件（單獨所有、轉租）：整頁沒有這一區', () => {
    expect(render({})).not.toContain('id="co-owner-consent"');
  });

  it('屋主在業者主辦的案件（案件成員）：看到狀態與申請詳情的連結', () => {
    const html = render({ scope: 'member', coOwnerConsent: { mode: 'owner_member', met: false, gap: 'unclear', requestId: 'R1' } });
    expect(html).toContain('href="/requests/R1"');
  });

  it('屋主主辦且下一步有主要動作時，這一區沒有 primary 按鈕（每個畫面至多一顆）', () => {
    const html = render({
      coOwnerConsent: { mode: 'manage', met: false, gap: 'consent_missing', contractId: 'K1', propertyId: 'P1', draft: true },
      mainAction: { contractId: 'K1', documentName: '住宅租賃契約書', keys: [], primary: null },
    });
    // 掛載後才讀資料，伺服器端渲染沒有內容；不應有這一區的 primary 按鈕
    expect(html).not.toMatch(/data-variant="default"[^>]*>上傳同意書/);
  });
});
