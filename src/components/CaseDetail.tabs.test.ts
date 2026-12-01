// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseDetailData } from '@/lib/case-detail-load';
import type { CaseMemberRecord } from '@/lib/case-store';
import type { CaseState } from '@/lib/cases';
import { MANDATE_TERMINATE_TEXT } from '@/lib/labels/mandate-end-labels';
import { OWNER_NOTICE_TEXT } from '@/lib/labels/lease-family-labels';
import { MANDATOR_CONTACT_TEXT } from '@/lib/labels/mandator-contact-labels';
import CaseDetail from './CaseDetail';

// 案件詳情頁的頂層頁籤（#260）：依案件種類與狀態斷言頁籤清單、預設頁籤、每個頁籤的卡片、primary 與提示框的數量。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記。伺服器端只畫出目前的頁籤，所以逐個頁籤用網址的 tab 參數渲染。

const url = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(url.tab ? `tab=${url.tab}` : ''),
}));

// 子區段只留標記。有自己卡片的區段（委託人資料、通知屋主）用同標題的卡片替身，才能數卡片。內部畫面由各自的測試負責
vi.mock('./CaseLedgerPanel', () => ({ default: () => createElement('div', { 'data-stub': 'ledger' }) }));
vi.mock('./inspection/CaseInspectionPanel', () => ({ default: () => createElement('div', { 'data-stub': 'inspection' }) }));
vi.mock('./repairs/CaseRepairPanel', () => ({ default: () => createElement('div', { 'data-stub': 'repairs' }) }));
vi.mock('./inspection/CaseMoveOutPanel', () => ({ default: () => createElement('div', { 'data-stub': 'move-out' }) }));
vi.mock('./settlement/CaseSettlementPanel', () => ({ default: () => createElement('div', { 'data-stub': 'settlement' }) }));
vi.mock('./mandator-contact/MandatorContactPanel', async () => {
  const { Card } = await import('antd');
  return { default: () => createElement(Card, { size: 'small', title: '委託人資料' }, '三個欄位') };
});
vi.mock('./sublease-notice/SubleaseOwnerNoticePanel', async () => {
  const { Card } = await import('antd');
  return { default: () => createElement(Card, { size: 'small', title: '通知屋主' }, '通知狀態') };
});
vi.mock('./inspection/ConfirmButton', () => ({
  default: (props: { label: string }) => createElement('button', { type: 'button', 'data-confirm': props.label }, props.label),
}));

beforeEach(() => {
  url.tab = null;
});

const CASE_ID = '01HZ0000000000000000000001';

type CaseOver = Partial<CaseDetailData['case']>;
function detail(over: { case?: CaseOver } & Partial<Omit<CaseDetailData, 'case'>> = {}): CaseDetailData {
  const { case: caseOver, ...rest } = over;
  return {
    case: {
      id: CASE_ID,
      orgId: 'org-a',
      title: '測試案件',
      state: 'active' as CaseState,
      caseKind: 'lease',
      businessType: 'self_managed',
      currentContractId: '01HZ0000000000000000000099',
      propertyId: '01HZ00000000000000000000P1',
      leaseStart: null,
      leaseEnd: null,
      monthlyRent: null,
      socialHousing: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      ...caseOver,
    } as CaseDetailData['case'],
    orgName: '業者',
    isHost: true,
    members: [
      { id: 'm1', displayName: '王承租', email: 'tenant@example.com', relation: 'tenant', validFrom: '2026-11-01T00:00:00.000Z', validUntil: null } as unknown as CaseMemberRecord,
    ],
    contracts: [{ id: '01HZ0000000000000000000099', status: 'completed', isCurrent: true, derivedFrom: null, createdAt: '2026-11-01T00:00:00.000Z' }],
    events: [{ id: 'e1', occurredAt: '2026-11-02T00:00:00.000Z', type: 'state_changed', payload: {} } as unknown as CaseDetailData['events'][number]],
    canManageMembers: true,
    canTerminate: false,
    canRelease: false,
    canAbandon: false,
    abandonNeedsWithdraw: false,
    canSendOwnerNotice: false,
    canRecordOwnerNotice: false,
    masterLeaseRelease: null,
    ownerNoticeRecordedOn: null,
    mandateEnded: false,
    ...rest,
  };
}

function render(d: CaseDetailData, tab: string | null = null, readOnly = false): string {
  url.tab = tab;
  return renderToStaticMarkup(createElement(CaseDetail, { caseId: CASE_ID, detail: d, readOnly, backHref: '/cases' }));
}

const tabLabels = (html: string) => [...html.matchAll(/class="ant-tabs-tab-btn"[^>]*>([^<]*)</g)].map((m) => m[1]);
const activeLabel = (html: string) => html.match(/ant-tabs-tab-active"><div role="tab" aria-selected="true" class="ant-tabs-tab-btn"[^>]*>([^<]*)</)?.[1];
/** 目前頁籤裡的卡片標題，依畫面順序。「下一步」區塊沒有標題，不算。 */
const cardTitles = (html: string) => [...html.matchAll(/class="ant-card-head-title"[^>]*>(?:<span[^>]*>)?([^<]*)</g)].map((m) => m[1].trim());
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const PRIMARY = /ant-btn-color-primary/g;
const ALERT = /class="ant-alert[ "]/g;
const nextStepPart = (html: string) => html.slice(html.indexOf('aria-label="下一步"'));
const headerPart = (html: string) => html.slice(0, html.indexOf('aria-label="下一步"'));

const TAB_VALUES = ['overview', 'billing', 'handover', 'settlement', 'events'];

describe('案件詳情頁：租賃案件的頁籤', () => {
  const lease = (state: CaseState) => detail({ case: { state } });

  it('頁籤依序是概況、帳務、點交與修繕、結算、事件', () => {
    expect(tabLabels(render(lease('active')))).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
  });

  it('預設頁籤跟著狀態：生效中與已結案開概況，退租中開點交與修繕，結算中開結算', () => {
    expect(activeLabel(render(lease('active')))).toBe('概況');
    expect(activeLabel(render(lease('move_out')))).toBe('點交與修繕');
    expect(activeLabel(render(lease('settling')))).toBe('結算');
    expect(activeLabel(render(lease('closed')))).toBe('概況');
  });

  it('網址有 tab 參數時照網址，無效的值開狀態的預設頁籤', () => {
    expect(activeLabel(render(lease('settling'), 'overview'))).toBe('概況');
    expect(activeLabel(render(lease('active'), 'events'))).toBe('事件');
    expect(activeLabel(render(lease('settling'), 'nope'))).toBe('結算');
  });

  it('全頁不用 Collapse 當結構，也不畫側欄', () => {
    for (const tab of TAB_VALUES) {
      const html = render(lease('active'), tab);
      expect(html, tab).not.toContain('ant-collapse');
      expect(html, tab).not.toContain('ant-col-xl-8');
    }
  });

  for (const state of ['active', 'move_out', 'settling', 'closed'] as const) {
    it(`${state}：每個頁籤的卡片、primary、提示框`, () => {
      const overview = render(lease(state), 'overview');
      expect(cardTitles(overview), '概況').toEqual(['案件屬性', '案件成員 1', '合約 1']);
      const billing = render(lease(state), 'billing');
      expect(cardTitles(billing), '帳務').toEqual(['帳務設定']);
      const handover = render(lease(state), 'handover');
      expect(cardTitles(handover), '點交與修繕').toEqual(['入住點交', '退租點交', '修繕紀錄']);
      const settlement = render(lease(state), 'settlement');
      expect(cardTitles(settlement), '結算').toEqual(['系統外結算']);
      const events = render(lease(state), 'events');
      expect(cardTitles(events), '事件').toEqual(['案件事件 1']);

      for (const html of [overview, billing, handover, settlement, events]) {
        expect(cardTitles(html).length).toBeLessThanOrEqual(5);
        expect(count(html, PRIMARY), `${state} primary`).toBeLessThanOrEqual(1);
        expect(count(html, ALERT), `${state} alert`).toBeLessThanOrEqual(1);
        expect(headerPart(html), `${state} 頁首沒有 primary`).not.toMatch(PRIMARY);
      }
    });
  }

  it('生效中：下一步寫明退租從「點交與修繕」頁籤的「發起退租」開始，有前往的入口，沒有 primary', () => {
    const html = render(lease('active'));
    const next = nextStepPart(html);
    expect(next).toContain('要退租時，到「點交與修繕」頁籤按「發起退租」。');
    expect(next).toContain('href="?tab=handover"');
    expect(next).toContain('前往點交與修繕');
    expect(count(html, PRIMARY)).toBe(0);
  });

  it('結算中：下一步有前往結算的入口', () => {
    expect(nextStepPart(render(lease('settling')))).toContain('href="?tab=settlement"');
  });

  it('概況的案件成員：加入共同承租人是 default 按鈕，不再有行內表單', () => {
    const html = render(lease('active'), 'overview');
    expect(html).toContain('加入共同承租人');
    expect(html).not.toContain('ant-form-inline');
    const button = html.match(/<button[^>]*><span>加入共同承租人<\/span><\/button>/)?.[0] ?? '';
    expect(button).toContain('ant-btn-default');
  });

  it('沒有成員管理權限：沒有加入按鈕', () => {
    expect(render(detail({ canManageMembers: false }), 'overview')).not.toContain('加入共同承租人');
  });

  it('沒有事件：沒有事件頁籤', () => {
    expect(tabLabels(render(detail({ events: [] })))).toEqual(['概況', '帳務', '點交與修繕', '結算']);
  });

  it('草稿：放棄案件在概況的最後一張卡片', () => {
    const html = render(detail({ case: { state: 'draft' as CaseState }, canAbandon: true }), 'overview');
    const titles = cardTitles(html);
    expect(titles[titles.length - 1]).toBe('放棄案件');
    expect(titles.length).toBeLessThanOrEqual(5);
  });
});

describe('案件詳情頁：委託管理案件的頁籤', () => {
  const mgmt = (over: Partial<CaseDetailData> = {}, state: CaseState = 'active') =>
    detail({ case: { caseKind: 'management', businessType: null, state }, canTerminate: true, ...over });

  it('頁籤是概況、帳務、點交、事件，沒有結算', () => {
    expect(tabLabels(render(mgmt()))).toEqual(['概況', '帳務', '點交', '事件']);
  });

  it('點交頁籤只有入住點交，與租賃共用同一個網址值 handover', () => {
    const html = render(mgmt(), 'handover');
    expect(cardTitles(html)).toEqual(['入住點交']);
    expect(count(html, PRIMARY)).toBeLessThanOrEqual(1);
  });

  it('概況：終止委託排在最後，用 danger 的確認按鈕，說明原文在內容之後', () => {
    const html = render(mgmt(), 'overview');
    const titles = cardTitles(html);
    expect(titles).toEqual(['案件屬性', '案件成員 1', '合約 1', '終止委託']);
    expect(count(html, PRIMARY)).toBe(0);
    expect(html).toContain(MANDATE_TERMINATE_TEXT.intro);
    expect(html.indexOf(MANDATE_TERMINATE_TEXT.intro)).toBeGreaterThan(html.indexOf('data-confirm="終止委託"'));
  });

  it('下一步：終止委託在概況，入口指向 overview', () => {
    const next = nextStepPart(render(mgmt()));
    expect(next).toContain('到「概況」頁籤最下方的「終止委託」');
    expect(next).toContain('href="?tab=overview"');
  });

  it('屋主的唯讀版本：委託人資料排在概況最上面，終止委託在最後，每個頁籤至多一顆 primary', () => {
    const d = mgmt({ isHost: false, canManageMembers: false });
    const overview = render(d, 'overview', true);
    expect(cardTitles(overview)).toEqual(['委託人資料', '案件屬性', '案件成員 1', '合約 1', '終止委託']);
    for (const tab of ['overview', 'billing', 'handover', 'events']) {
      const html = render(d, tab, true);
      expect(count(html, PRIMARY), tab).toBeLessThanOrEqual(1);
      expect(count(html, ALERT), tab).toBeLessThanOrEqual(1);
    }
  });

  it('終止後：概況沒有終止委託，預設仍是概況', () => {
    const html = render(mgmt({}, 'terminated'));
    expect(activeLabel(html)).toBe('概況');
    expect(cardTitles(html)).not.toContain('終止委託');
  });
});

describe('案件詳情頁：其他案件種類與唯讀版本', () => {
  it('轉租：通知屋主排在案件屬性之後，原文說明在內容之後（元件測試另有）', () => {
    const d = detail({ case: { caseKind: 'sublease', businessType: null }, canSendOwnerNotice: true });
    expect(cardTitles(render(d, 'overview'))).toEqual(['案件屬性', '通知屋主', '案件成員 1', '合約 1']);
    expect(OWNER_NOTICE_TEXT.intro).toContain('30 日內');
  });

  it('轉租的屋主：「業者已記錄書面通知」是頁首之下唯一的提示，每個頁籤都看得到', () => {
    const d = detail({ case: { caseKind: 'sublease', businessType: null }, isHost: false, canManageMembers: false, ownerNoticeRecordedOn: '2026-12-03' });
    for (const tab of ['overview', 'billing', 'handover', 'events']) {
      const html = render(d, tab, true);
      expect(count(html, ALERT), tab).toBe(1);
      expect(html, tab).toContain('業者已記錄書面通知，通知日期 2026-12-03。');
    }
  });

  it('包租的屋主：旗標 ok 時概況最後是結束此案件，用 danger', () => {
    const d = detail({ case: { caseKind: 'master_lease', businessType: null }, isHost: false, canManageMembers: false, canRelease: true, masterLeaseRelease: 'ok' });
    const html = render(d, 'overview', true);
    const titles = cardTitles(html);
    expect(titles[titles.length - 1]).toBe('結束此案件');
    expect(titles.length).toBeLessThanOrEqual(5);
    expect(count(html, PRIMARY)).toBe(0);
  });

  it('屋主的結算：委託已結束的代管租賃案件在結算中，有結算頁籤並預設開它', () => {
    const d = detail({ case: { state: 'settling' as CaseState, businessType: 'managed' }, isHost: false, canManageMembers: false, mandateEnded: true });
    const html = render(d, null, true);
    expect(tabLabels(html)).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
    expect(activeLabel(html)).toBe('結算');
  });

  it('屋主的唯讀版本沒有結算頁籤，也不寫入：沒有加入按鈕', () => {
    const d = detail({ isHost: false, canManageMembers: false });
    const html = render(d, null, true);
    expect(tabLabels(html)).toEqual(['概況', '帳務', '點交與修繕', '事件']);
    expect(render(d, 'overview', true)).not.toContain('加入共同承租人');
  });

  it('別組織的非唯讀成員：只有概況，不畫頁籤列', () => {
    const d = detail({ isHost: false, canManageMembers: false, events: [] });
    const html = render(d, null, false);
    expect(tabLabels(html)).toEqual([]);
    expect(html).not.toContain('ant-tabs');
    expect(cardTitles(html)).toEqual(['案件屬性', '案件成員 1', '合約 1']);
  });

  it('隱私與法律效果的說明原文沒有刪：委託人資料、終止委託', () => {
    expect(MANDATOR_CONTACT_TEXT.intro).toBe('委託管理合約必須記載委託人的戶籍地址、通訊地址與聯絡電話。業者要等你填完這三項，才能送出合約簽署。');
    expect(MANDATE_TERMINATE_TEXT.intro).toBe('平台只記錄終止，不判斷終止的事由。終止立刻生效，沒有終止日。');
  });
});
