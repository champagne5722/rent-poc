// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailData } from '@/lib/case-detail-load';
import type { CaseState } from '@/lib/cases';
import type { OwnerSession } from '@/lib/owner-session';
import CaseDetail from './CaseDetail';
import OwnerShell from './OwnerShell';

// 屋主唯讀的案件頁（#832）：外層是 OwnerShell，不是後台外框，但案件詳情和後台共用新版的工作區加資訊區。
// 這裡確認：外框裡版面正常（工作區與資訊區）、整頁只有一個 main 地標、唯讀的動作與文字不變。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。子區段只留標記。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/owner/cases/C1',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('./CaseLedgerPanel', () => ({ default: () => createElement('div', { 'data-stub': 'ledger' }) }));
vi.mock('./inspection/CaseInspectionPanel', () => ({ default: () => createElement('div', { 'data-stub': 'inspection' }) }));
vi.mock('./repairs/CaseRepairPanel', () => ({ default: () => createElement('div', { 'data-stub': 'repairs' }) }));
vi.mock('./inspection/CaseMoveOutPanel', () => ({ default: () => createElement('div', { 'data-stub': 'move-out' }) }));
vi.mock('./mandator-contact/MandatorContactPanel', () => ({ default: () => createElement('div', { 'data-stub': 'mandator-contact' }) }));
vi.mock('./settlement/CaseSettlementPanel', () => ({ default: () => createElement('div', { 'data-stub': 'settlement' }) }));
vi.mock('./sublease-notice/SubleaseOwnerNoticePanel', () => ({ default: () => createElement('div', { 'data-stub': 'owner-notice' }) }));

const CASE_ID = '01HZ0000000000000000000001';
const session: OwnerSession = { partyId: 'party-1', ownerOrgId: 'org-1', displayName: '王先生' };
const Shell = OwnerShell as ComponentType<{ session: OwnerSession | null; children?: ReactNode }>;

const detail: CaseDetailData = {
  case: {
    id: CASE_ID,
    orgId: 'org-a',
    title: '測試案件',
    state: 'active' as CaseState,
    caseKind: 'master_lease',
    businessType: null,
    currentContractId: null,
    leaseStart: null,
    leaseEnd: null,
    monthlyRent: null,
    socialHousing: false,
    createdAt: '2026-11-01T00:00:00.000Z',
  } as CaseDetailData['case'],
  orgName: '包租業者',
  isHost: false,
  members: [],
  contracts: [],
  events: [],
  canManageMembers: false,
  canTerminate: false,
  canRelease: false,
  canAbandon: false,
  abandonNeedsWithdraw: false,
  canSendOwnerNotice: false,
  canRecordOwnerNotice: false,
  masterLeaseRelease: null,
  ownerNoticeRecordedOn: null,
  mandateEnded: false,
};

const html = renderToStaticMarkup(
  createElement(Shell, { session }, createElement(CaseDetail, { caseId: CASE_ID, detail, readOnly: true, backHref: '/owner', backLabel: '返回資產總覽', layout: 'next' })),
);

describe('OwnerShell 裡的案件詳情', () => {
  it('版面是工作區加資訊區：有頁首、資訊區與摘要，外框用 workspace-frame 根類別', () => {
    expect(html).toContain('workspace-frame');
    expect(html).toContain('aria-label="進度與摘要"');
    expect(html).toContain('<h1 class="line-clamp-2 min-w-0 text-base font-semibold');
    expect(html).toContain('>案件階段<');
    expect(html).toContain('>案件種類<');
  });

  it('整頁只有一個 main 地標：屋主端外框的內容區，工作區自己不畫 main', () => {
    expect(html.match(/<main[\s>]/g)).toHaveLength(1);
    expect(html.indexOf('<main')).toBeLessThan(html.indexOf('workspace-frame'));
  });

  it('唯讀版本的文字與動作不變：標「唯讀」，返回連結回資產總覽，沒有加入共同承租人', () => {
    expect(html).toContain('唯讀');
    expect(html).toMatch(/<a[^>]*href="\/owner"[^>]*>返回資產總覽/);
    expect(html).not.toContain('加入共同承租人');
    expect(html).not.toContain('前往物件');
  });

  it('屋主端外框的內容區在有工作區時不留白，讓工作區與資訊區貼齊外框（比照後台外框）', () => {
    const css = readFileSync(join(__dirname, 'OwnerShell.module.css'), 'utf8');
    expect(css).toMatch(/\.content:has\(:global\(\.workspace-frame\)\)\s*\{[^}]*padding:\s*0;/);
  });

  it('有工作區時外框固定一個視窗高，只有工作區內捲動；沒有工作區的屋主頁面不受影響（#832）', () => {
    const css = readFileSync(join(__dirname, 'OwnerShell.module.css'), 'utf8');
    // 外框：只在內容有工作區時固定視窗高，且不捲動
    expect(css).toMatch(/div\.root:has\(:global\(\.workspace-frame\)\)\s*\{[^}]*height:\s*100svh;[^}]*overflow:\s*hidden;/);
    // 內容區：flex 欄，最小高度 0，自己不捲
    const content = css.match(/\.content:has\(:global\(\.workspace-frame\)\)\s*\{([^}]*)\}/)?.[1] ?? '';
    for (const decl of ['display: flex', 'flex-direction: column', 'min-height: 0', 'overflow: hidden']) expect(content).toContain(decl);
    // ant-app 那一層接成同一條 flex 欄，比照 AppShell.module.css
    expect(css).toMatch(/\.ant-app\):has\(:global\(\.workspace-frame\)\)\s*\{[^}]*display:\s*flex;[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;/);
    // 沒有工作區的規則（基本的 min-height: 100vh）不加條件，仍是原樣
    expect(css).toMatch(/\ndiv\.root\s*\{\s*min-height:\s*100vh;/);
  });

  it('窄螢幕時工作區頁首的連結與按鈕在屋主端至少 44px（觸控）', () => {
    const css = readFileSync(join(__dirname, 'OwnerShell.module.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width: 767\.98px\)\s*\{[^@]*workspace-frame[^{]*header[^{]*\{[^}]*min-block-size:\s*calc\(var\(--space-xl\) \+ var\(--space-sm\)\)/);
  });
});
