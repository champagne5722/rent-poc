// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseContractRow } from '@/lib/case-store';
import type { CaseDetailData } from '@/lib/case-detail-load';
import type { CaseState } from '@/lib/cases';
import { MASTER_LEASE_DOWNLOAD_TEXT } from '@/lib/labels/lease-family-labels';
import CaseDetail from './CaseDetail';

// 案件詳情裡包租與轉租的畫面（MIL-211 畫面段甲）：屋主下載已簽包租合約、轉租案件主辦組織的「通知屋主」區塊。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。子區段只留標記。區塊內部的狀態在 sublease-notice 的測試。

// 案件詳情是頂層頁籤（#260）：伺服器端只畫出目前的頁籤，網址的 tab 參數決定哪一個
const url = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(url.tab ? `tab=${url.tab}` : ''),
}));

vi.mock('./CaseLedgerPanel', () => ({ default: () => createElement('div', { 'data-stub': 'ledger' }) }));
vi.mock('./inspection/CaseInspectionPanel', () => ({ default: () => createElement('div', { 'data-stub': 'inspection' }) }));
vi.mock('./repairs/CaseRepairPanel', () => ({ default: () => createElement('div', { 'data-stub': 'repairs' }) }));
vi.mock('./inspection/CaseMoveOutPanel', () => ({ default: () => createElement('div', { 'data-stub': 'move-out' }) }));
vi.mock('./mandator-contact/MandatorContactPanel', () => ({ default: () => createElement('div', { 'data-stub': 'mandator-contact' }) }));
vi.mock('./settlement/CaseSettlementPanel', () => ({ default: () => createElement('div', { 'data-stub': 'settlement' }) }));
vi.mock('./sublease-notice/SubleaseOwnerNoticePanel', () => ({
  default: (props: { caseId: string; canSend: boolean; canRecord: boolean }) =>
    createElement('div', { 'data-stub': 'owner-notice', 'data-can-send': String(props.canSend), 'data-can-record': String(props.canRecord) }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const DOWNLOAD_HREF = `/api/cases/${CASE_ID}/master-lease-contract`;

const contract = (over: Partial<CaseContractRow> = {}): CaseContractRow => ({
  id: '01HZ0000000000000000000099',
  status: 'completed',
  isCurrent: true,
  derivedFrom: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

function detail(over: { case?: Partial<CaseDetailData['case']> } & Partial<Omit<CaseDetailData, 'case'>> = {}): CaseDetailData {
  const { case: caseOver, ...rest } = over;
  return {
    case: {
      id: CASE_ID,
      orgId: 'org-a',
      title: '測試案件',
      state: 'active' as CaseState,
      caseKind: 'master_lease',
      businessType: null,
      currentContractId: null,
      termStart: null,
      termEnd: null,
      monthlyRent: null,
      socialHousing: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      ...caseOver,
    } as CaseDetailData['case'],
    orgName: '包租業者',
    isHost: false,
    members: [],
    contracts: [contract()],
    events: [],
    canManageMembers: false,
    canTerminate: false,
    canRelease: false,
    canAbandon: false,
    abandonBlocker: null,
    canSendOwnerNotice: false,
    canRecordOwnerNotice: false,
    masterLeaseRelease: null,
    ownerNoticeRecordedOn: null,
    mandateEnded: false,
    ...rest,
  };
}

const render = (d: CaseDetailData, readOnly: boolean, tab: string | null = null) => {
  url.tab = tab;
  return renderToStaticMarkup(createElement(CaseDetail, { caseId: CASE_ID, detail: d, readOnly, parent: { label: '資產總覽', href: '/owner' } }));
};

describe('屋主下載已簽包租合約', () => {
  it('屋主頁、包租案件、目前而且已完成的合約：有「下載已簽合約」連到 route', () => {
    const html = render(detail(), true);
    expect(html).toContain(MASTER_LEASE_DOWNLOAD_TEXT.column);
    expect(html).toContain(`href="${DOWNLOAD_HREF}"`);
    expect(html).toContain(MASTER_LEASE_DOWNLOAD_TEXT.link);
  });

  it('合約是草稿或簽署中：沒有連結', () => {
    for (const status of ['draft', 'signing', 'rejected', 'withdrawn']) {
      const html = render(detail({ contracts: [contract({ status: status as CaseContractRow['status'] })] }), true);
      expect(html).not.toContain(DOWNLOAD_HREF);
      expect(html).toContain(MASTER_LEASE_DOWNLOAD_TEXT.column);
    }
  });

  it('已完成但不是目前的合約：沒有連結', () => {
    expect(render(detail({ contracts: [contract({ isCurrent: false })] }), true)).not.toContain(DOWNLOAD_HREF);
  });

  it('不是包租案件（租賃、轉租）：沒有這一欄', () => {
    for (const caseKind of ['lease', 'sublease'] as const) {
      const html = render(detail({ case: { caseKind } }), true);
      expect(html).not.toContain(MASTER_LEASE_DOWNLOAD_TEXT.column);
      expect(html).not.toContain(DOWNLOAD_HREF);
    }
  });

  it('主辦組織（包租業者）頁：沒有這一欄，合約走合約頁', () => {
    const html = render(detail({ isHost: true }), false);
    expect(html).not.toContain(MASTER_LEASE_DOWNLOAD_TEXT.column);
    expect(html).not.toContain(DOWNLOAD_HREF);
  });
});

describe('通知屋主區塊', () => {
  const sublease = { case: { caseKind: 'sublease' as const } };

  it('轉租案件的主辦組織：顯示，補寄的權限旗標照案件詳情的值', () => {
    expect(render(detail({ ...sublease, isHost: true, canSendOwnerNotice: true }), false)).toContain('data-stub="owner-notice" data-can-send="true"');
    expect(render(detail({ ...sublease, isHost: true, canSendOwnerNotice: false }), false)).toContain('data-stub="owner-notice" data-can-send="false"');
  });

  it('記錄書面通知的權限旗標（MIL-259）照案件詳情的值', () => {
    expect(render(detail({ ...sublease, isHost: true, canRecordOwnerNotice: true }), false)).toContain('data-can-record="true"');
    expect(render(detail({ ...sublease, isHost: true, canRecordOwnerNotice: false }), false)).toContain('data-can-record="false"');
  });

  it('屋主在轉租案件詳情看到業者記錄的通知日期，沒有備註、方式與憑證（MIL-259）', () => {
    const html = render(detail({ ...sublease, isHost: false, ownerNoticeRecordedOn: '2026-12-03' }), true);
    expect(html).toContain('業者已記錄書面通知，通知日期 2026-12-03。');
    expect(html).not.toContain('已送達');
  });

  it('沒有記錄、或主辦組織自己：不顯示屋主的那一句', () => {
    expect(render(detail({ ...sublease, isHost: false, ownerNoticeRecordedOn: null }), true)).not.toContain('業者已記錄書面通知');
    expect(render(detail({ ...sublease, isHost: true, ownerNoticeRecordedOn: '2026-12-03' }), false)).not.toContain('業者已記錄書面通知');
  });

  it('轉租案件的屋主與承租人（非主辦組織）：不放，也不會呼叫 API', () => {
    expect(render(detail({ ...sublease, isHost: false }), true)).not.toContain('data-stub="owner-notice"');
    expect(render(detail({ ...sublease, isHost: false, canSendOwnerNotice: true }), false)).not.toContain('data-stub="owner-notice"');
  });

  it('其他案件種類的主辦組織：不放', () => {
    for (const caseKind of ['lease', 'master_lease', 'management'] as const) {
      expect(render(detail({ case: { caseKind }, isHost: true }), false)).not.toContain('data-stub="owner-notice"');
    }
  });
});

// 工作區加屬性欄的版型（#787、#877，#832 起是唯一的版型）。E2E 暫停期間（docs/agents/implementing.md）改在這裡檢查標記
describe('案件詳情：工作區加屬性欄（#787、#877）', () => {
  const renderNext = () => {
    url.tab = null;
    return renderToStaticMarkup(createElement(CaseDetail, { caseId: CASE_ID, detail: detail(), readOnly: false, parent: { label: '案件', href: '/cases' } }));
  };

  it('屬性欄寫出走到第幾步與案件屬性，概況沒有案件屬性卡片', () => {
    const next = renderNext();
    const aside = next.slice(next.indexOf('aria-label="屬性"'));
    expect(aside).toMatch(/步驟<\/dt>(?:(?!<\/dd>).)*第 \d／6 步/);
    expect(aside).toContain('案件種類</dt>');
    expect(next).not.toMatch(/ant-card-head-title[^>]*>案件屬性</);
    expect(next).not.toContain('<main');
  });
});

describe('案件成員的 Email 欄（#1377）', () => {
  const member = (email: string | null): CaseDetailData['members'][number] => ({
    id: '01HZ0000000000000000000a01',
    caseId: CASE_ID,
    partyId: '01HZ0000000000000000000b01',
    relation: 'owner',
    displayName: '王大明',
    email,
    validFrom: '2026-11-01T00:00:00.000Z',
    validUntil: null,
  });

  it('沒有任何成員的 email：不顯示 Email 欄', () => {
    const html = render(detail({ members: [member(null)] }), true);
    expect(html).toContain('王大明');
    expect(html).not.toContain('>Email<');
  });

  it('成員自己的 email 有值：顯示 Email 欄與值', () => {
    const html = render(detail({ members: [member('owner@example.com')] }), true);
    expect(html).toContain('>Email<');
    expect(html).toContain('owner@example.com');
  });
});
