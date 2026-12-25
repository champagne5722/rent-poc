import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { bindTemplate } from '../clause-library';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { LETTING } from '../letting-mandate/fixtures';
import type { MandateItem } from '../mandate-schedule';
import { NOTICE_FIELDS_V5, NOTICE_ITEMS, NOTICE_PRACTITIONERS } from '../management-notice-fixtures';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from '../master-lease-annex/filled.fixture';
import { SUBLEASE_FIELDS_V3 } from '../pdf-sublease.fixture';
import type { PrintedPractitioner } from '../practitioner-assignment/seats';
import { evaluateRouting } from '../signature-routing';
import type { Contract, ContractFields, LeaseContractFields } from '../types';
import { contractPreviewPageCount, contractPreviewPageMap, renderContractPreviewPdf } from './preview-pdf';

// #1521：存簽名框時用沒有指派執業人員的內容算頁數（contractPreviewPageCount），編輯器看的預覽印了執業人員。
// 兩者頁數必須相同，否則存檔對頁碼的判斷和編輯器畫的頁不一致。包租合約另見 pdf-master-lease.test.ts。

const MANAGER: PrintedPractitioner = { name: '歐陽怡君', title: '租賃住宅管理人員', entityName: '北辰租賃住宅管理股份有限公司台北分公司' };
const BROKER: PrintedPractitioner = { name: '司馬經紀', title: '不動產經紀人', entityName: '雲頂不動產經紀有限公司' };

const LEASE_FIELDS: LeaseContractFields = {
  ...bindTemplate(),
  propertyName: '測試物件',
  propertyAddress: '台北市中正區測試路 1 號',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  landlordName: '王大明',
  landlordEmail: 'landlord@example.com',
  tenantName: '李小華',
  tenantEmail: 'tenant@example.com',
  rent: 25000,
  deposit: 50000,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  payDay: 5,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  routing: { caseKind: 'sublease', brokerMediated: true },
};

const draftOf = (contract_type: Contract['contract_type'], fields: object): Contract =>
  ({ id: 'C1', contract_type, status: 'draft', fields: fields as ContractFields, signature_fields: [], signing_method: 'online', review_delivered_on: null }) as unknown as Contract;

/** 這份合約每一個執業人員席位都印上姓名。 */
function printedFor(contract: Contract): Record<string, PrintedPractitioner> {
  const routed = evaluateRouting((contract.fields as { routing?: unknown }).routing, contract.contract_type);
  if (!routed.ok) return {};
  const practitioners = routed.seats.filter((s) => s.role === 'practitioner');
  return Object.fromEntries(practitioners.map((s, i) => [s.ruleId, i === 0 ? MANAGER : BROKER]));
}

const pagesOf = async (pdf: Uint8Array | null) => (pdf ? (await PDFDocument.load(pdf)).getPageCount() : null);

const CASES: Array<[string, Contract, Record<string, PrintedPractitioner> | null, MandateItem[]]> = [
  ['住宅租賃（轉租案件、居間，兩位執業人員）', draftOf('lease', LEASE_FIELDS), null, []],
  ['委託管理（範本 v5）', draftOf('management', NOTICE_FIELDS_V5), NOTICE_PRACTITIONERS, NOTICE_ITEMS],
  ['轉租（範本 v3）', draftOf('sublease', SUBLEASE_FIELDS_V3), null, []],
  ['轉租（範本 v4）', draftOf('sublease', { ...SUBLEASE_FIELDS_V3, templateVersion: 4, conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX }), null, []],
  ['租賃代管', draftOf('letting_mandate', LETTING), { 'letting_mandate.practitioner': MANAGER }, []],
];

describe('用沒有指派執業人員的內容算頁數，頁數和實際的預覽相同', () => {
  it.each(CASES)('%s', async (_label, contract, given, items) => {
    const printed = given ?? printedFor(contract);
    const expected = await pagesOf(await renderContractPreviewPdf(contract, printed, items));
    expect(expected).not.toBeNull();
    expect(await contractPreviewPageCount(contract, items)).toBe(expected);
    // 送簽前檢查用頁面地圖的頁數（#1536），和實際的 PDF 相同
    expect((await contractPreviewPageMap(contract, items))?.pageCount).toBe(expected);
  });

  it('住宅租賃與轉租的夾具真的有執業人員席位（不是空的指派對空的指派）', () => {
    expect(Object.keys(printedFor(CASES[0][1]))).toHaveLength(2);
    expect(Object.keys(printedFor(CASES[2][1])).length).toBeGreaterThan(0);
  });
});
