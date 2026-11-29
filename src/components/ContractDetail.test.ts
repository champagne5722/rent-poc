// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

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

// MIL-189：執業人員一列的證書標章。只顯示現況的標章加核對日，沒有標章時不顯示任何字。
describe('合約詳情頁：執業人員的證書標章', () => {
  const SLOT = 'lease.master_lease.practitioner';
  const printed: Record<string, PrintedPractitioner> = {
    [SLOT]: { name: '陳怡君', title: '租賃住宅管理人員', entityName: '北辰租賃住宅管理股份有限公司' },
  };

  it('有標章：顯示「證書資料已核對」加核對日，不含禁用字樣', () => {
    const html = render('draft', undefined, 'lease', undefined, { printed, badges: { [SLOT]: certificateBadge('2026-11-20') } });
    expect(html).toContain('陳怡君');
    expect(html).toContain('證書資料已核對 2026-11-20');
    expect(html).not.toMatch(/保證合法|認證|擔保/);
  });

  it('沒有標章：只顯示人員，不出現任何核對狀態的字', () => {
    const html = render('draft', undefined, 'lease', undefined, { printed, badges: {} });
    expect(html).toContain('陳怡君');
    expect(html).not.toMatch(/證書資料已核對|未核對|已失效|待驗證/);
  });

  it('沒有指派執業人員：整列不顯示', () => {
    expect(render('draft', undefined)).not.toContain('執業人員');
  });
});
