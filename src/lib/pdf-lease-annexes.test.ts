import { describe, expect, it } from 'vitest';
import { annexSignatureFields } from './annex-signature-fields';
import { DEFAULT_TEMPLATE, LEASE_TEMPLATE_V7, bindTemplate } from './clause-library';
import { contractPdfRenderer } from './contract-pdf';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from './lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from './lease-notice/fixtures';
import { OFFICIAL_LEASE_CONDITION_ITEMS } from './master-lease-annex/lease-official.fixture';
import { pageText, readPdfItems, squash } from './pdf-text-kit';
import { stampFieldRect } from './signature-layout';
import { evaluateRouting } from './signature-routing';
import type { LeaseContractFields } from './types';

// 住宅租賃契約書範本 v7 的附件一與附件三（#1338）。接縫是合約類型的 PDF 產出函式（contractPdfRenderer）與送簽時補的附件簽名框（annexSignatureFields）。
// v6 以下的合約仍印「附屬設備清單」，沒有這兩份附件（ADR-0005）。

const ROUTING = { caseKind: 'lease' as const, businessType: 'self_managed' as const, brokerMediated: false };
const V7: LeaseContractFields = {
  routing: ROUTING,
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [
    { movableId: '01MVB0000000000000BHVEJFK1', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' },
    { movableId: '01MVB0000000000000BHVEJFK2', provider: 'host', name: '燈泡', quantity: 6, repair: 'tenant', note: '' },
  ],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: { ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '2026-12-24', equipmentZones: { '01MVB0000000000000BHVEJFK2': 'living' } },
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
};

const render = (fields: LeaseContractFields, signingMethod: 'online' | 'paper' = 'online') =>
  contractPdfRenderer('lease')!.renderWithPages(fields, {}, { reviewDeliveredOn: '2027-01-20', signingMethod });
const textsOf = async (fields: LeaseContractFields, signingMethod: 'online' | 'paper' = 'online') => {
  const { pdf, pages } = await render(fields, signingMethod);
  return { texts: (await readPdfItems(pdf)).map(pageText), pages };
};

describe('範本 v7：簽署欄之後是附件一與附件三，不再另印附屬設備清單', () => {
  it('附件一照住宅租賃公告，第 12 項由設備表產生；最後是出租人、承租人兩方的簽署欄', async () => {
    const { texts, pages } = await textsOf(V7);
    const all = texts.join('');
    expect(all).not.toContain('附屬設備清單');
    expect(texts[pages.signaturePage + 1].startsWith(squash('附件一　租賃標的現況確認書'))).toBe(true);
    const annex1 = texts.slice(pages.signaturePage + 1, pages.conditionAnnexPage! + 1).join('');
    expect(annex1).toContain(squash('填表日期115年12月24日'));
    expect(annex1).toContain(squash(OFFICIAL_LEASE_CONDITION_ITEMS[0].remark));
    expect(annex1).toContain(squash('□由承租人修繕。'));
    expect(annex1).toContain(squash('■冷氣2臺'));
    const sign = texts[pages.conditionAnnexPage!];
    expect(sign.startsWith(squash('附件一　租賃標的現況確認書　簽署欄'))).toBe(true);
    const order = ['出租人：王大明', '承租人：李小姐'].map((s) => sign.indexOf(squash(s)));
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[1]).toBeGreaterThan(order[0]);
    expect(sign).toContain(squash('簽章日期：以電子簽署完成日為準'));
    expect(sign).not.toContain('租賃住宅管理人員');
  });

  it('附件三：開頭、明細表與附註，最後一頁是兩方的簽署欄；承租人修的設備列在選的範圍', async () => {
    const { texts, pages } = await textsOf(V7);
    expect(pages.tenantRepairAnnexPage).toBe(pages.pageCount - 1);
    const annex3 = texts.slice(pages.conditionAnnexPage! + 1).join('');
    expect(texts[pages.conditionAnnexPage! + 1].startsWith(squash('附件三　承租人負責修繕項目及範圍確認書'))).toBe(true);
    expect(annex3).toContain(squash('承租人李小姐向出租人王大明承租住宅，並於租賃雙方完成電子簽署之日簽訂住宅租賃契約書在案，茲依本契約第十一條第三項約定'));
    expect(annex3).toContain(squash('承租人負責修繕項目及範圍明細表'));
    expect(annex3).toContain(squash('客餐廳及臥室燈泡6'));
    expect(annex3).toContain(squash('室外無'));
    expect(annex3).toContain(squash('■同本契約第二十三條出租人基本資料。'));
    const sign = texts[pages.tenantRepairAnnexPage!];
    expect(sign.startsWith(squash('附件三　承租人負責修繕項目及範圍確認書　簽署欄'))).toBe(true);
    expect(sign.indexOf(squash('承租人：李小姐'))).toBeGreaterThan(sign.indexOf(squash('出租人：王大明')));
  });

  it('紙本：簽章日期印公告的空白日期，附件三的簽訂日留白', async () => {
    const { texts, pages } = await textsOf(V7, 'paper');
    expect(texts[pages.conditionAnnexPage!]).toContain(squash('簽章日期：民國＿年＿月＿日'));
    expect(texts[pages.tenantRepairAnnexPage!]).toContain(squash('民國＿年＿月＿日'));
    expect(texts.join('')).toContain(squash('並於民國＿年＿月＿日簽訂住宅租賃契約書在案'));
  });

  it('還沒填兩份附件時印公告的空白表單：附件一第 12 項仍由設備表帶入；附件三列出承租人修的設備，還沒選範圍時在「其他」', async () => {
    const { texts, pages } = await textsOf({ ...V7, conditionAnnex: undefined, tenantRepairAnnex: undefined });
    const annex1 = texts.slice(pages.signaturePage + 1, pages.conditionAnnexPage! + 1).join('');
    expect(annex1).toContain(squash('□有□無滲漏水之情形'));
    expect(annex1).toContain(squash('■冷氣2臺'));
    expect(texts.slice(pages.conditionAnnexPage! + 1).join('')).toContain(squash('其他燈泡6'));
  });

  it('第二條引用附件一，第十一條引用附件三，名稱和附件標題一致', async () => {
    const { texts, pages } = await textsOf(V7);
    const body = texts.slice(0, pages.signaturePage).join('');
    expect(body).toContain(squash('■有□無附屬設備，若有，詳如附件一租賃標的現況確認書。'));
    expect(body).toContain(squash('出租人應先向承租人說明並經承租人確認（如附件三），未經約明確認者'));
  });
});

describe('v6 的租賃合約不變', () => {
  it('仍印附屬設備清單，沒有附件一與附件三', async () => {
    const v6 = { ...V7, ...bindTemplate([], { template: DEFAULT_TEMPLATE }) };
    const { texts, pages } = await textsOf(v6);
    expect(texts.join('')).toContain('附屬設備清單');
    expect(texts.join('')).not.toContain('租賃標的現況確認書');
    expect(pages.conditionAnnexPage).toBeUndefined();
    expect(pages.tenantRepairAnnexPage).toBeUndefined();
  });
});

describe('線上簽署時，兩份附件的簽名框由平台放', () => {
  const plan = (() => {
    const evaluation = evaluateRouting(ROUTING, 'lease');
    if (!evaluation.ok) throw new Error('預期有簽署序列');
    return evaluation.plan;
  })();

  it('附件一與附件三的簽署欄各放出租人、承租人兩個框，落點對著 PDF 裡印出的「簽章：」', async () => {
    const { pdf, pages } = await render(V7);
    const items = await readPdfItems(pdf);
    const { conditionAnnexPage, tenantRepairAnnexPage } = pages;
    if (conditionAnnexPage === undefined || tenantRepairAnnexPage === undefined) throw new Error('預期有兩份附件的頁碼');
    // 期望值從 PDF 讀出「簽章：」實際印的位置，不用實作的版面函式算
    const stampsOn = (page: number) => items[page].filter((i) => i.str === '簽章：').map((i) => i.y);
    expect(stampsOn(conditionAnnexPage)).toHaveLength(2);
    expect(stampsOn(tenantRepairAnnexPage)).toHaveLength(2);
    const fields = annexSignatureFields(plan, pages, []);
    const expected = (page: number) => stampsOn(page).map((baseline) => stampFieldRect(baseline).y);
    expect(fields.map((f) => [f.signer, f.page])).toEqual([
      ['party_a', conditionAnnexPage],
      ['party_b', conditionAnnexPage],
      ['party_a', tenantRepairAnnexPage],
      ['party_b', tenantRepairAnnexPage],
    ]);
    // PDF 的座標只留兩位小數，所以比到小數點後三位
    const ys = [...expected(conditionAnnexPage), ...expected(tenantRepairAnnexPage)];
    fields.forEach((f, i) => expect(f.y).toBeCloseTo(ys[i], 3));
  });

  it('v6 的合約不補框', async () => {
    const { pages } = await render({ ...V7, ...bindTemplate([], { template: DEFAULT_TEMPLATE }) });
    expect(annexSignatureFields(plan, pages, [])).toEqual([]);
  });
});
