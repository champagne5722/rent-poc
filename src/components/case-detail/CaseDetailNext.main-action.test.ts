// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailView, CaseMainAction } from '@/lib/case-detail/view';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseDetailNext from './CaseDetailNext';
import { signingLease } from './test-fixtures';

// 新版案件詳情的主要動作（#945）。動作由 lib/contract-doc/actions 的同一份判斷給出（load.test.ts 與 actions.test.ts 驗證），
// 這裡檢查畫面：按鈕種類與順序、每個畫面至多一顆主要按鈕、缺項的說明、案件成員與沒有權限的人看不到。

// 官方外框讀目前的網址（側欄反白），頁籤讀網址的 tab 參數（#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const base = signingLease();
const SIGNERS = [{ order: 1, role: '承租人', name: '林小華' }, { order: 2, role: '出租人', name: '陳大明' }];
const action = (over: Partial<CaseMainAction> = {}): CaseMainAction => ({ contractId: '01JABCDEFGHJKMNPQRSTVWXYZ0', documentName: '住宅租賃契約', keys: ['send'], primary: 'send', sendPlan: { blockers: [], signers: SIGNERS, method: 'online' }, ...over });
const render = (mainAction?: CaseMainAction, over: Partial<CaseDetailView> = {}) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...base, scope: 'host', ...over, ...(mainAction ? { mainAction } : {}) } }));
const primaries = (html: string) => html.match(/data-slot="button"[^>]*data-variant="default"/g) ?? [];

describe('案件詳情的主要動作', () => {
  it('草稿可送簽：送簽是按鈕、是唯一的主要按鈕；確認視窗在按下之前不出現', () => {
    const html = render(action());
    expect(html).toMatch(/<button[^>]*data-variant="default"[^>]*>送簽<\/button>/);
    expect(primaries(html)).toHaveLength(1);
    expect(html).not.toContain('role="alertdialog"');
  });

  it('草稿還不能送簽：沒有送簽按鈕，列出還差哪幾項', () => {
    const html = render(action({ keys: [], primary: null, sendPlan: { blockers: ['租金還沒填', '契約全文最早可簽日是 2026-12-23'], signers: SIGNERS, method: 'online' } }));
    expect(html).not.toMatch(/<button[^>]*>送簽<\/button>/);
    const t = text(html);
    expect(t).toContain('送簽前還差');
    expect(t).toContain('租金還沒填');
    expect(t).toContain('2026-12-23');
    expect(primaries(html)).toHaveLength(0);
  });

  it('還沒選簽署方式（#1137）：沒有送簽按鈕，第一項是選簽署方式，連到草稿續編頁的簽署區', () => {
    const href = '/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/edit#signature-area';
    const html = render(action({ keys: [], primary: null, sendPlan: { blockers: ['選簽署方式', '租金還沒填'], links: [href, null], signers: SIGNERS, method: null } }));
    expect(html).not.toMatch(/<button[^>]*>送簽<\/button>/);
    expect(html).toContain(`aria-label="繼續編輯：選簽署方式"`);
    expect(html).toContain(`href="${href}"`);
    expect(html.indexOf('選簽署方式')).toBeLessThan(html.indexOf('租金還沒填'));
  });

  it('簽署中：只有撤回，是危險樣式的次要按鈕，不是主要按鈕', () => {
    const html = render(action({ keys: ['void'], primary: null, sendPlan: null }));
    expect(html).toMatch(/<button[^>]*data-variant="outline"[^>]*class="[^"]*text-destructive[^"]*"[^>]*>撤回<\/button>/);
    expect(primaries(html)).toHaveLength(0);
  });

  it('已撤回與已拒簽：複製為新草稿是主要按鈕', () => {
    const html = render(action({ keys: ['copy'], primary: 'copy', sendPlan: null }));
    expect(html).toMatch(/<button[^>]*data-variant="default"[^>]*>複製為新草稿<\/button>/);
    expect(primaries(html)).toHaveLength(1);
  });

  // 改寫名稱（#1394）：詳情沒有屬性欄，撤回在那一項文件的列底下，所以主要動作仍在撤回之前。這條只斷言順序；主要動作在頁首右端的位置由 CaseDetailNext.official.test.ts 驗
  it('主要動作排在撤回之前', () => {
    const html = render(action({ keys: ['copy', 'void'], primary: 'copy', sendPlan: null }));
    expect(html.indexOf('>複製為新草稿<')).toBeLessThan(html.indexOf('>撤回<'));
  });

  it('案件成員（scope 是 member）與沒有 mainAction 的人看不到任何動作，即使資料裡帶了', () => {
    for (const html of [render(undefined), render(action(), { scope: 'member', signingItems: [], otherItems: [] })]) {
      expect(html).not.toMatch(/<button[^>]*>(送簽|撤回|複製為新草稿)<\/button>/);
      expect(text(html)).not.toContain('送簽前還差');
    }
  });

  it('不放任何不可逆動作的連結：撤回與送簽都不是 <a>', () => {
    const html = render(action({ keys: ['send', 'void'], primary: 'send' }));
    expect(html).not.toMatch(/<a[^>]*>(送簽|撤回)<\/a>/);
  });

  it('與文件頁共用同一組按鈕元件，不另寫一份', () => {
    const source = readRepoFile('src/components/case-detail/CaseMainActions.tsx');
    expect(source).toMatch(/from '@\/components\/contract-doc\/DocActionButtons'/);
    expect(source).toMatch(/from '@\/components\/contract-doc\/SendActions'/);
    expect(source).not.toMatch(/fetch\(/);
  });
});
