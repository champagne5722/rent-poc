// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailData } from '@/lib/case-detail-load';
import type { CaseState } from '@/lib/cases';
import CaseDetail from './CaseDetail';

// 案件詳情裡「終止委託」「結束此案件」與屋主結算的顯示（MIL-245、MIL-246 畫面段）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。子區段（帳務、點交、結算）只在伺服器端畫出骨架，不呼叫網路。
// 顯示條件的完整組合在 src/lib/mandate-end-view.test.ts，這裡驗證 CaseDetail 有接上。

// 案件詳情是頂層頁籤（#260）：伺服器端只畫出目前的頁籤，網址的 tab 參數決定哪一個
const url = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(url.tab ? `tab=${url.tab}` : ''),
}));

// 子區段的內容與這裡無關，換成只留標記的替身，避免它們各自的資料讀取干擾
vi.mock('./CaseLedgerPanel', () => ({ default: () => createElement('div', { 'data-stub': 'ledger' }) }));
vi.mock('./inspection/CaseInspectionPanel', () => ({ default: () => createElement('div', { 'data-stub': 'inspection' }) }));
vi.mock('./repairs/CaseRepairPanel', () => ({ default: () => createElement('div', { 'data-stub': 'repairs' }) }));
vi.mock('./inspection/CaseMoveOutPanel', () => ({ default: () => createElement('div', { 'data-stub': 'move-out' }) }));
vi.mock('./mandator-contact/MandatorContactPanel', () => ({ default: () => createElement('div', { 'data-stub': 'mandator-contact' }) }));
vi.mock('./settlement/CaseSettlementPanel', () => ({ default: () => createElement('div', { 'data-stub': 'settlement' }) }));
vi.mock('./inspection/ConfirmButton', () => ({
  default: (props: { label: string }) => createElement('button', { type: 'button', 'data-confirm': props.label }, props.label),
}));

const CASE_ID = '01HZ0000000000000000000001';

function detail(over: { case?: Partial<CaseDetailData['case']> } & Partial<Omit<CaseDetailData, 'case'>> = {}): CaseDetailData {
  const { case: caseOver, ...rest } = over;
  return {
    case: {
      id: CASE_ID,
      orgId: 'org-a',
      title: '測試案件',
      state: 'active' as CaseState,
      caseKind: 'lease',
      businessType: 'managed',
      currentContractId: null,
      termStart: null,
      termEnd: null,
      monthlyRent: null,
      socialHousing: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      ...caseOver,
    } as CaseDetailData['case'],
    orgName: '業者',
    isHost: false,
    members: [],
    contracts: [],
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

describe('終止委託區段', () => {
  const mgmt = { case: { caseKind: 'management' as const, businessType: null }, canTerminate: true };

  it('屋主頁（唯讀）與業者頁都顯示，只看權限', () => {
    expect(render(detail({ ...mgmt, isHost: false }), true)).toContain('終止委託');
    expect(render(detail({ ...mgmt, isHost: true }), false)).toContain('終止委託');
  });

  it('沒有權限、不在生效中、不是委託管理案件：不顯示', () => {
    expect(render(detail({ ...mgmt, canTerminate: false }), true)).not.toContain('終止委託');
    expect(render(detail({ ...mgmt, case: { ...mgmt.case, state: 'terminated' } }), true)).not.toContain('終止委託');
    expect(render(detail({ canTerminate: true }), true)).not.toContain('終止委託');
  });
});

describe('結束此案件區段', () => {
  it('屋主頁：委託已無效且有權限：說明與按鈕，頁首標籤是「檢視」', () => {
    const html = render(detail({ canRelease: true, mandateEnded: true }), true);
    expect(html).toContain('data-confirm="結束此案件"');
    expect(html).toContain('委託已結束，業者不能再處理這個案件。');
    expect(html).toMatch(/ant-tag[^>]*>檢視</);
    expect(html).not.toMatch(/ant-tag[^>]*>唯讀</);
    // 下一步文字
    expect(html).toContain('委託已結束，請結束此案件');
  });

  it('屋主頁：委託仍然有效：沒有結束的區段，頁首標籤維持「唯讀」', () => {
    const html = render(detail({ canRelease: true, mandateEnded: false }), true);
    expect(html).not.toContain('data-confirm="結束此案件"');
    expect(html).not.toContain('委託已結束');
    expect(html).toMatch(/ant-tag[^>]*>唯讀</);
    expect(html).not.toMatch(/ant-tag[^>]*>檢視</);
  });

  it('屋主頁：沒有權限：不顯示', () => {
    expect(render(detail({ canRelease: false, mandateEnded: true }), true)).not.toContain('data-confirm="結束此案件"');
  });

  it('主辦組織頁：顯示「委託已結束，待屋主處理」；管理員有按鈕，其他人沒有', () => {
    const admin = render(detail({ isHost: true, canRelease: true, mandateEnded: true }), false);
    expect(admin).toContain('委託已結束，待屋主處理');
    expect(admin).toContain('data-confirm="結束此案件"');
    const staff = render(detail({ isHost: true, canRelease: false, mandateEnded: true }), false);
    expect(staff).toContain('委託已結束，待屋主處理');
    expect(staff).not.toContain('data-confirm="結束此案件"');
  });

  it('主辦組織頁：委託仍然有效：不顯示', () => {
    const html = render(detail({ isHost: true, canRelease: true, mandateEnded: false }), false);
    expect(html).not.toContain('委託已結束');
  });

  it('因委託結束而結案：下一步指向從物件建立新的租賃案件', () => {
    const html = render(detail({ case: { state: 'closed' as CaseState }, mandateEnded: true }), true);
    expect(html).toContain('從物件建立新的租賃案件');
    expect(html).not.toContain('data-confirm="結束此案件"');
  });
});

describe('包租案件的結束此案件區段（MIL-257）', () => {
  const master = { case: { caseKind: 'master_lease' as const, businessType: null }, canRelease: true };

  it('屋主頁、旗標 ok：說明與按鈕，標籤是「檢視」，下一步是租期已屆滿', () => {
    const html = render(detail({ ...master, masterLeaseRelease: 'ok' }), true);
    expect(html).toContain('包租合約的租期已經屆滿');
    expect(html).toContain('data-confirm="結束此案件"');
    expect(html).toMatch(/ant-tag[^>]*>檢視</);
    expect(html).toContain('租期已屆滿');
  });

  it('屋主頁、租期未屆滿：只有原因，沒有按鈕，標籤維持「唯讀」，下一步照舊', () => {
    const html = render(detail({ ...master, masterLeaseRelease: 'term_not_ended' }), true);
    expect(html).toContain('包租合約的租期還沒有屆滿');
    expect(html).not.toContain('data-confirm="結束此案件"');
    expect(html).toMatch(/ant-tag[^>]*>唯讀</);
    expect(html).toContain('租期進行中');
  });

  it('屋主頁、有進行中的轉租：只有原因，沒有按鈕，下一步等業者', () => {
    const html = render(detail({ ...master, masterLeaseRelease: 'sublease_in_progress' }), true);
    expect(html).toContain('這個物件還有進行中的轉租案件');
    expect(html).not.toContain('data-confirm="結束此案件"');
    expect(html).toContain('等業者處理轉租案件');
  });

  it('屋主頁、旗標是 null：不顯示區段', () => {
    const html = render(detail({ ...master, masterLeaseRelease: null }), true);
    expect(html).not.toContain('包租合約的租期');
    expect(html).not.toContain('data-confirm="結束此案件"');
  });

  it('主辦組織（業者）的頁面不顯示', () => {
    const html = render(detail({ ...master, isHost: true, masterLeaseRelease: 'ok' }), false);
    expect(html).not.toContain('包租合約的租期');
    expect(html).not.toContain('data-confirm="結束此案件"');
  });
});

describe('委託管理案件的下一步依權限而定（MIL-257 附帶小修）', () => {
  const mgmt = { case: { caseKind: 'management' as const, businessType: null }, isHost: true };

  it('有權限：下一步提「終止委託」，頁上有區段', () => {
    const html = render(detail({ ...mgmt, canTerminate: true }), false);
    expect(html).toContain('要終止委託時，到「概況」頁籤最下方的「終止委託」。');
  });

  it('沒有權限：頁上沒有區段，下一步不提終止委託', () => {
    const html = render(detail({ ...mgmt, canTerminate: false }), false);
    expect(html).not.toContain('要終止委託時');
    expect(html).toContain('委託進行中');
  });
});

describe('屋主的系統外結算', () => {
  it('屋主頁：結算中且委託已無效：放系統外結算區段', () => {
    expect(render(detail({ case: { state: 'settling' as CaseState }, mandateEnded: true }), true)).toContain('data-stub="settlement"');
  });

  it('屋主頁：委託仍然有效或不在結算中：不放', () => {
    expect(render(detail({ case: { state: 'settling' as CaseState }, mandateEnded: false }), true)).not.toContain('data-stub="settlement"');
    expect(render(detail({ case: { state: 'active' as CaseState }, mandateEnded: true }), true)).not.toContain('data-stub="settlement"');
  });

  it('主辦組織的可寫入頁維持原本的行為：代管租賃案件放，唯讀的不放', () => {
    expect(render(detail({ isHost: true, case: { state: 'settling' as CaseState } }), false)).toContain('data-stub="settlement"');
    expect(render(detail({ isHost: true, case: { state: 'settling' as CaseState } }), true)).not.toContain('data-stub="settlement"');
  });
});

describe('前往操作（MIL-268）', () => {
  const link = `href="/cases/${CASE_ID}"`;

  it('屋主端的唯讀頁，屋主的組織是主辦組織：頁首有「前往操作」，連到後台的案件頁', () => {
    const html = render(detail({ isHost: true }), true);
    expect(html).toContain('前往操作');
    expect(html).toContain(link);
  });

  it('屋主的組織不是主辦組織（業者代管、包租、委託管理）：沒有', () => {
    expect(render(detail({ isHost: false }), true)).not.toContain('前往操作');
  });

  it('後台的案件頁（不是唯讀）：沒有，已經在能操作的頁面', () => {
    expect(render(detail({ isHost: true }), false)).not.toContain('前往操作');
  });
});

describe('放棄案件區段（MIL-253）', () => {
  const host = { isHost: true, canAbandon: true, case: { state: 'draft' as CaseState } };

  it('草稿、主辦組織、有權限：顯示「放棄案件」按鈕', () => {
    const html = render(detail(host), false);
    expect(html).toContain('data-confirm="放棄案件"');
  });

  it('簽署中、有權限的人：只顯示撤回送簽的順序說明，沒有按鈕', () => {
    const html = render(detail({ isHost: true, canAbandon: true, abandonBlocker: 'document_in_signing', case: { state: 'signing' as CaseState } }), false);
    expect(html).toContain('還有文件在簽署中，不能直接放棄案件。');
    expect(html).not.toContain('data-confirm="放棄案件"');
  });

  it('沒有權限、唯讀的案件成員版本、其他狀態：不顯示', () => {
    expect(render(detail({ ...host, canAbandon: false }), false)).not.toContain('data-confirm="放棄案件"');
    expect(render(detail({ ...host, isHost: false }), true)).not.toContain('data-confirm="放棄案件"');
    expect(render(detail({ isHost: true, canAbandon: true, abandonBlocker: 'wrong_state', case: { state: 'active' as CaseState } }), false)).not.toContain('data-confirm="放棄案件"');
    expect(render(detail({ isHost: true, canAbandon: false, case: { state: 'signing' as CaseState } }), false)).not.toContain('還有文件在簽署中，不能直接放棄案件。');
  });
});
