import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { bindTemplate, LEASE_TEMPLATE_V7 } from '../clause-library';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '../lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { LETTING } from '../letting-mandate/fixtures';
import type { MandateItem } from '../mandate-schedule';
import { NOTICE_FIELDS_V5, NOTICE_ITEMS, NOTICE_PRACTITIONERS } from '../management-notice-fixtures';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from '../master-lease-annex/filled.fixture';
import { pageMapFromTexts } from '../pdf-layout';
import { SUBLEASE_FIELDS_V3, SUBLEASE_FIELDS_V5 } from '../pdf-sublease.fixture';
import { pageText, readPdfItems, squash } from '../pdf-text-kit';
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

/** 範本 v7：簽署欄之後接附件一與附件三（#1338）。 */
const LEASE_FIELDS_V7: LeaseContractFields = { ...LEASE_FIELDS, ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }), conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX };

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
  ['轉租（範本 v5，線上）', draftOf('sublease', SUBLEASE_FIELDS_V5), null, []],
  ['轉租（範本 v5，紙本）', { ...draftOf('sublease', SUBLEASE_FIELDS_V5), signing_method: 'paper' }, null, []],
  ['租賃代管', draftOf('letting_mandate', LETTING), { 'letting_mandate.practitioner': MANAGER }, []],
  ['住宅租賃（範本 v7，線上）', draftOf('lease', LEASE_FIELDS_V7), null, []],
  ['住宅租賃（範本 v7，紙本）', { ...draftOf('lease', LEASE_FIELDS_V7), signing_method: 'paper' }, null, []],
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

  // 送簽前檢查與簽名框的落點都用頁面地圖找附件頁：地圖寫的頁碼必須是實際 PDF 上印著那一欄的頁
  it.each(['online', 'paper'] as const)('住宅租賃範本 v7（%s）：頁面地圖的簽名頁、附件一、附件三、現況確認附件和實際的預覽相同', async (signing_method) => {
    const contract = { ...draftOf('lease', LEASE_FIELDS_V7), signing_method } as Contract;
    const texts = (await readPdfItems((await renderContractPreviewPdf(contract, printedFor(contract), []))!)).map(pageText);
    const pages = (await contractPreviewPageMap(contract, []))!;
    expect(texts[pages.signaturePage]).toContain('立契約書人');
    expect(texts[pages.conditionAnnexPage!]).toContain(squash('附件一　租賃標的現況確認書　簽署欄'));
    expect(texts[pages.tenantRepairAnnexPage!]).toContain(squash('附件三　承租人負責修繕項目及範圍確認書　簽署欄'));
    expect(texts[pages.statusAnnexPage!]).toContain('現況確認附件');
    expect(pages.signaturePage).toBeLessThan(pages.conditionAnnexPage!);
    expect(pages.conditionAnnexPage!).toBeLessThan(pages.tenantRepairAnnexPage!);
    expect(pages.tenantRepairAnnexPage!).toBeLessThan(pages.statusAnnexPage!);
    // 編輯器在瀏覽器從文字找頁，結果和伺服器的地圖相同
    expect(pageMapFromTexts(texts)).toEqual({ pageCount: pages.pageCount, signaturePage: pages.signaturePage, statusAnnexPage: pages.statusAnnexPage });
  });
});
