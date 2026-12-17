// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDetail, { HISTORY_NOTE, RECORDS_NOTE } from '@/components/ContractDetail';
import type { ContractDetailData } from '@/lib/contract-detail-load';
import type { SignerRecord } from '@/lib/signing-module/sign-task-store';
import type { SignatureRecordDetail } from '@/lib/signature-records/types';
import type { SigningLapseDetail } from '@/lib/signing-lapse/types';
import type { Contract, ContractStatus } from '@/lib/types';

// 合約詳情頁的區塊與頂層頁籤（#259，#832 起只有工作區加屬性欄的版型）：簽署的區塊（審閱期、紙本、簽章紀錄）直接放在「下一步」之下，
// 頁籤是合約內容、契約全文、文件與歷程；簽署人清單在標題下方。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記，檢查每個頁籤有哪些卡片、primary 與 Alert 的數量。

const url = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(url.tab ? `tab=${url.tab}` : ''),
}));

// 共有人同意書面板掛載後才讀 API，伺服器端渲染是空的，所以用替身：只保留面板的標題與送出按鈕樣式（取自 submitType），
// 驗證合約詳情頁有掛面板、位置在「交付契約全文的日期」之前、傳 default。面板本身的畫面由 CoOwnerConsentPanel.test.ts 測。
vi.mock('@/components/ownership/CoOwnerConsentPanel', async () => {
  const { Card, Button } = await import('antd');
  return {
    default: ({ submitType = 'primary' }: { submitType?: 'primary' | 'default' }) =>
      createElement(Card, { size: 'small', title: '共有人同意書' }, createElement(Button, { type: submitType }, '送出')),
  };
});

beforeEach(() => {
  url.tab = null;
});

const ID = '01HZ0000000000000000000001';

function contract(status: ContractStatus): Contract {
  return {
    id: ID,
    property_id: null,
    status,
    contract_type: 'lease',
    signature_fields: [],
    declined_reason: status === 'declined' ? '租金太高' : null,
    derived_from: null,
    created_at: '2026-11-29 09:00:00',
    updated_at: null,
    fields: {
      landlordName: '林屋主',
      landlordEmail: 'landlord@example.com',
      tenantName: '王承租',
      tenantEmail: 'tenant@example.com',
      propertyName: '信義套房',
      propertyAddress: '台北市測試路 1 號',
      propertyType: '套房',
      propertySize: 10,
      equipmentAnnex: [],
      rent: 15000,
      deposit: 30000,
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      payDay: 5,
      extra: '',
    },
  } as unknown as Contract;
}

const tenant = (status: SignerRecord['status']): SignerRecord => ({ role: 'party_b', name: '王承租', email: 'tenant@example.com', status, signedAt: status === 'signed' ? '2026-11-30 10:00:00' : null });
const landlord = (status: SignerRecord['status']): SignerRecord => ({ role: 'party_a', name: '林屋主', email: 'landlord@example.com', status, signedAt: status === 'signed' ? '2026-11-30 11:00:00' : null });

function progressOf(status: ContractStatus): ContractDetailData['signingProgress'] {
  switch (status) {
    case 'awaiting_tenant':
      return { status: 'in_progress', signers: [tenant('pending'), landlord('pending')], currentSigner: { role: 'party_b', name: '王承租', email: 'tenant@example.com' } } as ContractDetailData['signingProgress'];
    case 'completed':
      return { status: 'completed', signers: [tenant('signed'), landlord('signed')], currentSigner: null } as ContractDetailData['signingProgress'];
    case 'declined':
      return { status: 'declined', signers: [tenant('declined'), landlord('pending')], currentSigner: null } as ContractDetailData['signingProgress'];
    default:
      return null;
  }
}

const RECORD = {
  id: '01HZ00000000000000000000R1',
  contractId: ID,
  signerId: '01HZ0000000000000000000S02',
  ruleId: 'lease.master_lease.practitioner',
  statuteRef: '租賃條例 §32 第 2、3 款',
  ruleVersion: 1,
  practitionerId: 'pr-chen',
  employmentId: 'emp-pr-chen',
  entityId: 'org-pe-beichen',
  licenseKind: 'master_lease',
  concurrentRoles: [],
  snapshotAtSend: {
    decidedAt: '2026-11-09T12:00:00+08:00',
    certificateKind: 'rental_housing_manager',
    certificateNoMasked: '********200',
    validUntil: '2029-05-09',
    layers: {
      license: { state: 'verified', validUntil: null, latestCheckId: 'chk-lic' },
      practitioner: { state: 'verified', validUntil: '2029-05-09', latestCheckId: 'chk-cert' },
      employment: { state: 'verified', startsOn: '2024-11-09', endsOn: null, latestCheckId: 'chk-emp' },
    },
    result: { signable: true, renewalWindow: null },
  },
  snapshotAtSign: null,
  createdAt: '2026-11-09 12:00:00',
  signer: { name: '陳怡君', role: 'practitioner', status: 'pending', signedAt: null },
  entityName: '北辰租賃住宅管理股份有限公司',
} as unknown as SignatureRecordDetail;

const lapse = (id: string, state: SigningLapseDetail['state']): SigningLapseDetail => ({
  id,
  contractId: ID,
  signerId: 'S1',
  signerName: '陳怡君',
  ruleId: 'lease.master_lease.practitioner',
  state,
  reasons: ['證書已過期'],
  eventAt: '2026-11-30T02:00:00Z',
  voidError: state === 'void_failed' ? '點點簽暫時無法使用' : null,
  createdAt: '2026-11-30 10:00:00',
  updatedAt: '2026-11-30 10:00:00',
});

function render(status: ContractStatus, tab: string | null, overrides: Partial<ContractDetailData> = {}, mock = true): string {
  url.tab = tab;
  const data: ContractDetailData = {
    contract: contract(status),
    relations: { derived_from: null, derived_contracts: [] },
    parentCase: { id: 'C1', title: '大安套房' },
    signingProgress: progressOf(status),
    events: [],
    files: [],
    practitioners: {},
    practitionerBadges: {},
    signatureRecords: [],
    signingLapses: [],
    displayCode: undefined,
    mock,
    coOwnerConsent: null,
    mandateItems: null,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ContractDetail, data));
}

/** 目前頁籤裡的卡片標題，依畫面順序。「下一步」區塊沒有標題，不算。 */
function cardTitles(html: string): string[] {
  return [...html.matchAll(/class="ant-card-head-title"[^>]*>([^<]*)</g)].map((m) => m[1].trim());
}

const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const PRIMARY = /ant-btn-color-primary/g;
const ALERT = /class="ant-alert[ "]/g;

/** 工作區裡頁籤列之前的區塊：簽署的區塊直接放在這裡，不在頁籤裡。 */
const signPart = (html: string) => html.slice(0, html.indexOf('role="tablist"'));

/** 頁首只有麵包屑與換一筆；動作在屬性欄上方。 */
const headerPart = (html: string) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));

const STATUSES: ContractStatus[] = ['draft', 'awaiting_tenant', 'completed', 'declined', 'voided'];

describe('合約詳情頁：區塊與三個頁籤', () => {
  it('頁籤依序是合約內容、契約全文、文件與歷程，預設開合約內容；簽署人清單在頁籤之前，不是卡片', () => {
    const html = render('awaiting_tenant', null);
    const labels = [...html.matchAll(/class="ant-tabs-tab-btn"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(labels).toEqual(['合約內容', '契約全文', '文件與歷程']);
    expect(signPart(html)).toContain('aria-label="簽署人"');
    expect(cardTitles(html)).not.toContain('簽署進度');
    expect(cardTitles(html)).toContain('合約屬性');
  });

  it('網址的 tab 參數決定頁籤，無效的值（包含舊版的 sign）退回合約內容', () => {
    expect(cardTitles(render('draft', 'content'))).toContain('合約屬性');
    expect(cardTitles(render('draft', 'files'))).toEqual(['交付契約全文的日期', '文件', '合約歷程']);
    for (const tab of ['nope', 'sign']) expect(cardTitles(render('awaiting_tenant', tab)), tab).toContain('合約屬性');
  });

  it('不畫側欄：合約屬性、文件、合約歷程都在頁籤裡', () => {
    for (const status of STATUSES) {
      const html = render(status, null);
      expect(html, status).not.toContain('ant-col-xl-8');
    }
  });

  // 簽署的區塊在頁籤列之前：草稿有交付契約全文的日期，其他狀態只有簽章紀錄（沒有紀錄時沒有卡片）
  const SIGN_PART: Record<ContractStatus, string[]> = {
    draft: ['交付契約全文的日期'],
    awaiting_tenant: [],
    awaiting_practitioner: [],
    awaiting_landlord: [],
    completed: [],
    declined: [],
    voided: [],
  };

  for (const status of STATUSES) {
    it(`${status}：頁籤之前的區塊與每個頁籤的卡片、primary、Alert`, () => {
      const content = render(status, 'content');
      expect(cardTitles(signPart(content)), '簽署的區塊').toEqual(SIGN_PART[status]);
      expect(cardTitles(content), '合約內容').toEqual([...SIGN_PART[status], '合約屬性', '租賃條件', '條款與附件']);

      const full = render(status, 'document');
      expect(cardTitles(full), '契約全文').toEqual([...SIGN_PART[status], status === 'draft' ? '合約預覽（唯讀）' : '合約內容與簽署區域']);

      const files = render(status, 'files');
      expect(cardTitles(files), '文件與歷程').toEqual([...SIGN_PART[status], '文件', '合約歷程']);

      for (const html of [content, full, files]) {
        expect(cardTitles(html).length).toBeLessThanOrEqual(5);
        expect(count(html, PRIMARY), `${status} primary`).toBeLessThanOrEqual(1);
        expect(count(html, ALERT), `${status} alert`).toBeLessThanOrEqual(1);
        expect(headerPart(html), `${status} 頁首沒有 primary`).not.toMatch(PRIMARY);
      }
    });
  }

  it('草稿：主要動作是下一步區塊的繼續編輯，頁首沒有', () => {
    const html = render('draft', null);
    expect(headerPart(html)).not.toContain('繼續編輯');
    const next = html.slice(html.indexOf('data-workspace-actions'));
    expect(next).toContain('繼續編輯');
    expect(count(html, PRIMARY)).toBe(1);
  });

  it('簽署中：標題旁顯示第 N 位，共 M 位，下一步區塊只有撤回', () => {
    const html = render('awaiting_tenant', null);
    expect(html.slice(html.indexOf('<h1'), html.indexOf('aria-label="簽署人"'))).toContain('第 1 位，共 2 位');
    expect(count(html, PRIMARY)).toBe(0);
    expect(html).toContain('撤回');
  });

  it('只有簽署中才顯示第 N 位', () => {
    for (const status of ['draft', 'completed', 'declined', 'voided'] as const) {
      expect(render(status, null), status).not.toContain('第 1 位');
    }
  });

  it('已完成：下載放在屬性欄上方的動作區，用 default 樣式', () => {
    const html = render('completed', null);
    const actions = html.slice(html.indexOf('data-workspace-actions'), html.indexOf('<h1'));
    expect(actions).toContain('下載已簽 PDF');
    expect(actions).not.toMatch(PRIMARY);
  });

  it('已拒簽與已撤回：複製為新草稿是下一步區塊唯一的 primary', () => {
    for (const status of ['declined', 'voided'] as const) {
      const html = render(status, null);
      expect(count(html, PRIMARY), status).toBe(1);
      expect(html.slice(html.indexOf('data-workspace-actions')), status).toContain('複製為新草稿');
    }
  });

  it('mock 模式的模擬按鈕留在下一步區塊，不是 primary', () => {
    const html = render('awaiting_tenant', null);
    expect(html).toContain('模擬 webhook');
    expect(count(html, PRIMARY)).toBe(0);
  });

  it('多個原因同時出現：合併成一個 Alert，逐項列出，撤回按鈕留在 Alert 內', () => {
    const html = render('awaiting_tenant', null, {
      signingLapses: [lapse('1', 'void_failed'), lapse('2', 'void_pending')],
    });
    expect(count(html, ALERT)).toBe(1);
    expect(html).toContain('有 2 件事需要處理');
    expect(html).toContain('自動撤回失敗');
    expect(html).toContain('系統正在自動撤回');
    expect(count(html, PRIMARY)).toBe(0);
  });

  it('只有一個原因：Alert 的標題就是那一項', () => {
    const html = render('awaiting_tenant', null, { signingLapses: [lapse('1', 'void_pending')] });
    expect(count(html, ALERT)).toBe(1);
    expect(html).not.toContain('件事需要處理');
  });

  it('簽章紀錄卡片直接放在工作區（頁籤列之前），說明原文在所有紀錄之後，仍有小標題', () => {
    const html = signPart(render('completed', 'content', { signatureRecords: [RECORD] }));
    expect(cardTitles(html)).toEqual(['簽章紀錄']);
    expect(html).toContain('type-section-title');
    expect(RECORDS_NOTE).toBe('送簽與簽署當下的執業人員資料留存，只供查看。法律舉證以點點簽的 Audit Trail File 為準。');
    expect(html).toContain(RECORDS_NOTE);
    expect(html.indexOf(RECORDS_NOTE)).toBeGreaterThan(html.lastIndexOf('ant-table'));
  });

  it('合約歷程的說明原文在卡片內容之後，標題旁沒有說明圖示', () => {
    const html = render('draft', 'files');
    expect(HISTORY_NOTE).toBe(
      '此為活動歷程（只記里程碑事件）。草稿編輯與下載、查看不記錄。法律舉證以點點簽 Audit Trail File 為準（ADR-0007）。',
    );
    expect(html).toContain(HISTORY_NOTE);
    expect(html.indexOf(HISTORY_NOTE)).toBeGreaterThan(html.indexOf('尚無歷程事件'));
    expect(html).not.toContain('aria-label="合約歷程的說明"');
  });

  it('租賃草稿：共有人同意書與交付日期都在頁籤列之前，只有繼續編輯是 primary', () => {
    const html = render('draft', 'content', { contract: { ...contract('draft'), property_id: '01HZ0000000000000000000P01' } });
    expect(cardTitles(signPart(html))).toEqual(['共有人同意書', '交付契約全文的日期']);
    expect(count(html, PRIMARY)).toBe(1);
    expect(html.slice(html.indexOf('data-workspace-actions'))).toContain('繼續編輯');
    expect(count(html, ALERT)).toBeLessThanOrEqual(1);
  });
});
