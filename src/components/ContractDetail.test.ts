// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDetail from '@/components/ContractDetail';
import type { ContractDetailData } from '@/lib/contract-detail-load';
import type { PrintedPractitioner } from '@/lib/practitioner-assignment/seats';
import { certificateBadge } from '@/lib/registry-rules';
import { CONSENT_CLOSING, consentNoticeOfFacts, type ConsentNotice } from '@/lib/ownership/consent-notice';
import { CONSENT_STATUTE, evaluateConsent, type CoOwnerConsentFacts } from '@/lib/ownership/consent-threshold';
import { consentRows, type CaseShare } from '@/lib/ownership/consent-threshold-cases';
import type { Contract, ContractStatus } from '@/lib/types';

// 合約詳情頁的共有人同意說明（MIL-226 畫面段）：只有草稿顯示，已送簽與已完成不顯示。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

// 頁籤選擇寫在網址的 tab 參數（#259）。測試用 currentTab 模擬網址，沒有設定時開預設的「簽署」
const url = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  useSearchParams: () => new URLSearchParams(url.tab ? `tab=${url.tab}` : ''),
}));

beforeEach(() => {
  url.tab = null;
});

function contract(status: ContractStatus, contractType: 'lease' | 'sublease' = 'lease'): Contract {
  const base = {
    id: '01HZ0000000000000000000001',
    property_id: null,
    status,
    signature_fields: [],
    declined_reason: null,
    derived_from: null,
    created_at: '2026-11-29 09:00:00',
    updated_at: null,
  };
  const fields = {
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
  };
  return { ...base, contract_type: contractType, fields } as unknown as Contract;
}

function factsOf(shares: CaseShare[], signer = 1): CoOwnerConsentFacts {
  const rows = consentRows(shares);
  return {
    status: 'evaluated',
    ownershipType: shares.length === 1 ? 'sole' : 'common',
    signerRowNo: signer,
    signerRow: rows[signer - 1],
    evaluation: evaluateConsent({ rows, signerRowNo: signer, coveredRowNos: [] }),
  };
}

function render(
  status: ContractStatus,
  facts: CoOwnerConsentFacts | undefined,
  contractType: 'lease' | 'sublease' = 'lease',
  forced?: ConsentNotice | null,
  practitioner?: { printed: Record<string, PrintedPractitioner>; badges: ContractDetailData['practitionerBadges'] },
): string {
  // 與 loadContractDetail 相同：只有草稿才載入事實並組說明。forced 用來模擬資料帶了說明、畫面仍不顯示的情況
  const coOwnerConsent = forced !== undefined ? forced : status === 'draft' ? consentNoticeOfFacts(facts, contractType) : null;
  const data: ContractDetailData = {
    contract: contract(status, contractType),
    relations: { derived_from: null, derived_contracts: [] },
    parentCase: { id: 'C1', title: '大安套房' },
    signingProgress: null,
    events: [],
    files: [],
    practitioners: practitioner?.printed ?? {},
    practitionerBadges: practitioner?.badges ?? {},
    signatureRecords: [],
    signingLapses: [],
    displayCode: undefined,
    mock: true,
    coOwnerConsent,
    mandateItems: null,
  };
  return renderToStaticMarkup(createElement(ContractDetail, data));
}

describe('合約詳情頁（草稿）：共有人同意說明', () => {
  it('未達門檻：顯示依據、差距、需要誰同意與上傳同意書', () => {
    const html = render('draft', factsOf([[1, 2], [1, 2]]));
    expect(html).toContain(CONSENT_STATUTE);
    expect(html).toContain('人數過半至少要 2 位，還差 1 位。');
    expect(html).toContain('依最新核對的謄本，需要你與共有人○2同意。');
    expect(html).toContain(CONSENT_CLOSING);
    expect(html).not.toMatch(/無效|租約無效/);
  });

  it('未達門檻且有多種組合：列出候選', () => {
    const html = render('draft', factsOf([[1, 3], [1, 3], [1, 3]]));
    expect(html).toContain('下列共有人當中再有 1 位同意：');
    expect(html).toContain('共有人○2（1/3）');
  });

  it('簽約人不在所有權部：顯示固定句子', () => {
    const html = render('draft', { status: 'signer_not_on_roster' });
    expect(html).toContain('最新核對的所有權部沒有你的資料，無法送簽。');
  });

  it('已達門檻：不顯示', () => {
    expect(render('draft', factsOf([[3, 4], [1, 8], [1, 8]]))).not.toContain(CONSENT_STATUTE);
  });

  it('單獨所有：畫面沒有任何共有的文字', () => {
    const html = render('draft', factsOf([[1, 1]]));
    expect(html).not.toMatch(/共有人|同意書|co-owner-consent-notice/);
  });

  it('轉租：不顯示', () => {
    const html = render('draft', factsOf([[1, 2], [1, 2]]), 'sublease');
    expect(html).not.toContain(CONSENT_STATUTE);
  });

  it('已送簽與已完成的合約：即使資料帶了說明也不顯示', () => {
    const notice = consentNoticeOfFacts(factsOf([[1, 2], [1, 2]]), 'lease');
    for (const status of ['awaiting_tenant', 'awaiting_landlord', 'completed'] as const) {
      expect(render(status, undefined, 'lease', notice), status).not.toContain(CONSENT_STATUTE);
    }
  });
});

// 委託管理合約的詳情頁摘要（MIL-212 畫面段甲，驗收條件 7）：委託人、受託人、委託期間與委託標的。
// 委託管理合約沒有物件與出租人欄位，摘要不能出現「undefined」。
describe('合約詳情頁（委託管理合約）：委託標的摘要', () => {
  const managementContract = (): Contract =>
    ({
      id: '01HZ0000000000000000000002',
      property_id: null,
      status: 'draft',
      contract_type: 'management',
      signature_fields: [],
      declined_reason: null,
      derived_from: null,
      created_at: '2026-11-29 09:00:00',
      updated_at: null,
      fields: {
        mandatorName: '陳屋主',
        mandatorEmail: 'owner@example.com',
        mandataryName: '王建國',
        mandataryEmail: 'wang@beichen.example.com',
        termStart: '2027-01-01',
        termEnd: '2027-12-31',
        feeMode: 'rent_percentage',
        feeValue: 8,
        extra: '',
        templateId: 'management-agreement',
        templateVersion: 3,
        clauses: [],
      },
    }) as unknown as Contract;

  const renderManagement = (mandateItems: ContractDetailData['mandateItems']): string => {
    url.tab = 'content';
    return renderToStaticMarkup(
      createElement(ContractDetail, {
        contract: managementContract(),
        relations: { derived_from: null, derived_contracts: [] },
        parentCase: { id: 'C1', title: '大安套房' },
        signingProgress: null,
        events: [],
        files: [],
        practitioners: {},
        practitionerBadges: {},
        signatureRecords: [],
        signingLapses: [],
        displayCode: undefined,
        mock: true,
        coOwnerConsent: null,
        mandateItems,
      } satisfies ContractDetailData),
    );
  };

  it('列出委託人、受託人、委託期間與每個租賃單位的名稱、地址與委託範圍', () => {
    const html = renderManagement([
      { propertyId: 'P1', propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號', scopes: ['rent_collection', 'repair', 'handover'] },
      { propertyId: 'P2', propertyName: '大安套房', propertyAddress: '台北市大安區和平東路 2 號', scopes: ['repair', 'handover'] },
    ]);
    expect(html).toContain('委託人');
    expect(html).toContain('陳屋主（owner@example.com）');
    expect(html).toContain('受託人');
    expect(html).toContain('王建國（wang@beichen.example.com）');
    expect(html).toContain('委託標的');
    expect(html).toContain('信義小宅（台北市信義區松仁路 1 號）：收租、修繕、點交');
    expect(html).toContain('大安套房（台北市大安區和平東路 2 號）：修繕、點交');
    expect(html).not.toContain('undefined');
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('清單是空的：寫明沒有租賃單位，不空白', () => {
    expect(renderManagement([])).toContain('清單沒有租賃單位');
  });

  it('租賃合約不受影響：仍列物件與地址，沒有委託標的列', () => {
    url.tab = 'content';
    const html = render('draft', undefined);
    expect(html).toContain('信義套房');
    expect(html).toContain('台北市測試路 1 號');
    expect(html).not.toContain('委託標的');
  });
});

// MIL-189：執業人員一列的證書標章。只顯示現況的標章加核對日，沒有標章時不顯示任何字。
describe('合約詳情頁：執業人員的證書標章', () => {
  const SLOT = 'lease.master_lease.practitioner';
  const printed: Record<string, PrintedPractitioner> = {
    [SLOT]: { name: '陳怡君', title: '租賃住宅管理人員', entityName: '北辰租賃住宅管理股份有限公司' },
  };

  it('有標章：顯示「證書資料已核對」加核對日，不含禁用字樣', () => {
    url.tab = 'content';
    const html = render('draft', undefined, 'lease', undefined, { printed, badges: { [SLOT]: certificateBadge('2026-11-20') } });
    expect(html).toContain('陳怡君');
    expect(html).toContain('證書資料已核對 2026-11-20');
    expect(html).not.toMatch(/保證合法|認證|擔保/);
  });

  it('沒有標章：只顯示人員，不出現任何核對狀態的字', () => {
    url.tab = 'content';
    const html = render('draft', undefined, 'lease', undefined, { printed, badges: {} });
    expect(html).toContain('陳怡君');
    expect(html).not.toMatch(/證書資料已核對|未核對|已失效|待驗證/);
  });

  it('沒有指派執業人員：整列不顯示', () => {
    url.tab = 'content';
    expect(render('draft', undefined)).not.toContain('執業人員');
  });
});

// MIL-250 畫面段甲：紙本簽署區塊只在讀到紙本任務之後才出現。
// 伺服器端渲染時還沒有讀取，所以簽署中、草稿與已完成的畫面都沒有紙本簽署的文字。線上送簽的畫面不變。
describe('合約詳情頁：紙本簽署區塊', () => {
  it('簽署中的合約在讀到紙本任務之前，沒有紙本簽署的區塊與文字', () => {
    for (const status of ['awaiting_tenant', 'awaiting_landlord'] as const) {
      const html = render(status, undefined);
      expect(html, status).not.toMatch(/紙本簽署|待上傳掃描檔|待對方確認|對方已確認/);
      expect(html, status).toContain('等待');
    }
  });

  it('草稿與已完成的合約沒有紙本簽署的區塊', () => {
    for (const status of ['draft', 'completed'] as const) {
      expect(render(status, undefined), status).not.toMatch(/紙本簽署|待上傳掃描檔|待對方確認/);
    }
  });
});

// 工作區加屬性欄的版型（#786，#832 起是唯一的版型）。E2E 暫停期間（docs/agents/implementing.md）改在這裡檢查標記
describe('合約詳情頁：工作區加屬性欄（#786、#877）', () => {
  const renderNext = (status: ContractStatus) => renderToStaticMarkup(createElement(ContractDetail, nextData(status)));

  it('屬性欄第一列是狀態；簽署的區段直接放在工作區，不是頁籤', () => {
    const next = renderNext('draft');
    const aside = next.slice(next.indexOf('aria-label="屬性"'));
    expect(aside.match(/<dt[^>]*>(?:(?!<\/dt>).)*<\/dt>/)?.[0]).toContain('狀態</dt>');
    expect(next).toMatch(/role="tab"[^>]*>(?:(?!<\/div>).)*合約內容/);
    expect(next).not.toMatch(/role="tab"[^>]*>(?:(?!<\/div>).)*>簽署</);
    expect(next).not.toContain('<main');
  });

  it('已送簽的合約：簽署人是標題下的清單，有進度 n/m，不放在屬性欄', () => {
    const next = renderNext('awaiting_tenant');
    const aside = next.slice(next.indexOf('aria-label="屬性"'));
    expect(next).toMatch(/aria-label="簽署人"(?:(?!<\/section>).)*\d\/\d/);
    expect(aside).not.toContain('簽署人');
    expect(next).not.toMatch(/ant-card-head-title[^>]*>簽署進度</);
  });

  it('頁首用麵包屑連回案件，沒有舊版詳情頁的頁首', () => {
    const next = renderNext('awaiting_tenant');
    expect(next).toMatch(/href="\/cases"[^>]*>案件<(?:(?!<\/ol>).)*href="\/cases\/C1"[^>]*>大安套房</);
    expect(next).not.toContain('ant-page-header');
  });
});

function nextData(status: ContractStatus): ContractDetailData {
  return {
    contract: contract(status),
    relations: { derived_from: null, derived_contracts: [] },
    parentCase: { id: 'C1', title: '大安套房' },
    signingProgress: null,
    events: [],
    files: [],
    practitioners: {},
    practitionerBadges: {},
    signatureRecords: [],
    signingLapses: [],
    displayCode: undefined,
    mock: true,
    coOwnerConsent: null,
    mandateItems: null,
  };
}
