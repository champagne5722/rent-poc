// @vitest-environment node
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, bindTemplate } from './clause-library';
import { contractPdfRenderer } from './contract-pdf';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from './lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from './lease-notice/fixtures';
import { LAYOUT_DIAGRAM_PAGE_TITLE, layoutDiagramCaption, layoutDiagramPageRequired, type LayoutDiagramPrint } from './lease-premises/layout-diagram-page';
import { pageText, readPdfItems, squash } from './pdf-text-kit';
import type { LeaseContractFields } from './types';

// #1337：契約書最後一頁的位置格局示意圖。接縫是合約類型的 PDF 產出函式（contractPdfRenderer）。
// 有沒有這一頁由契約欄位決定，產出頁數時不讀圖；預覽、送簽、列印一定要帶圖，沒有圖就停止，不印空白框。

const ROUTING = { caseKind: 'lease' as const, businessType: 'self_managed' as const, brokerMediated: false };
const DIAGRAM_ID = '01KDIAGRAM000000000000000A';
const BASE: LeaseContractFields = {
  routing: ROUTING,
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFK1', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: { ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '2026-12-24', equipmentZones: {} },
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
};
const PART = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20, encumbrance: 'no', seizure: 'no' } as const;
const WITH_DIAGRAM: LeaseContractFields = { ...BASE, premisesTerms: PART, layoutDiagramId: DIAGRAM_ID };

const JPEG = async (width: number, height: number): Promise<LayoutDiagramPrint> => ({
  jpeg: new Uint8Array(await sharp({ create: { width, height, channels: 3, background: '#336699' } }).jpeg().toBuffer()),
});
const render = (fields: LeaseContractFields, layoutDiagram?: LayoutDiagramPrint) =>
  contractPdfRenderer('lease')!.renderWithPages(fields, {}, { reviewDeliveredOn: '2027-01-20', signingMethod: 'online', ...(layoutDiagram ? { layoutDiagram } : {}) });
const textsOf = async (pdf: Uint8Array) => (await readPdfItems(pdf)).map(pageText);

/** 最後一頁畫了幾張圖。 */
async function imagesOnLastPage(pdf: Uint8Array): Promise<{ count: number; width?: number; height?: number }> {
  const doc = await PDFDocument.load(pdf);
  const page = doc.getPages()[doc.getPageCount() - 1];
  const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjects || xobjects.keys().length === 0) return { count: 0 };
  const stream = doc.context.lookup(xobjects.values()[0]) as PDFRawStream;
  const size = (key: string) => (stream.dict.get(PDFName.of(key)) as PDFNumber).asNumber();
  return { count: xobjects.keys().length, width: size('Width'), height: size('Height') };
}

describe('layoutDiagramPageRequired：有沒有這一頁由契約欄位決定', () => {
  it('範本 v7、選「部分」、有圖才印；選「全部」、沒有圖、v6 以前都不印', () => {
    expect(layoutDiagramPageRequired('lease', WITH_DIAGRAM)).toBe(true);
    expect(layoutDiagramPageRequired('lease', { ...WITH_DIAGRAM, premisesTerms: { ...PART, scope: 'whole' } })).toBe(false);
    expect(layoutDiagramPageRequired('lease', { ...WITH_DIAGRAM, premisesTerms: undefined })).toBe(false);
    expect(layoutDiagramPageRequired('lease', { ...WITH_DIAGRAM, layoutDiagramId: undefined })).toBe(false);
    expect(layoutDiagramPageRequired('lease', { ...WITH_DIAGRAM, ...bindTemplate([]) })).toBe(false);
  });

  it('包租 v6、轉租 v5 起印；更早的版本與其他類型就算欄位裡有值也不印（#1317）', () => {
    for (const [type, since] of [['master_lease', 6], ['sublease', 5]] as const) {
      expect(layoutDiagramPageRequired(type, { ...WITH_DIAGRAM, templateVersion: since }), type).toBe(true);
      expect(layoutDiagramPageRequired(type, { ...WITH_DIAGRAM, templateVersion: since - 1 }), type).toBe(false);
    }
    expect(layoutDiagramPageRequired('management', WITH_DIAGRAM)).toBe(false);
  });
});

describe('位置格局示意圖頁', () => {
  it('放在整份 PDF 的最後：多一頁，簽名頁與各附件頁的頁碼不變', async () => {
    const without = await render({ ...BASE, premisesTerms: PART });
    const withPage = await render(WITH_DIAGRAM, await JPEG(1200, 800));
    expect(withPage.pages.pageCount).toBe(without.pages.pageCount + 1);
    expect({ ...withPage.pages, pageCount: 0 }).toEqual({ ...without.pages, pageCount: 0 });
    const before = without.pages;
    expect(before.signaturePage).toBeGreaterThan(0);
    const texts = await textsOf(withPage.pdf);
    expect(texts[withPage.pages.pageCount - 1].startsWith(squash(LAYOUT_DIAGRAM_PAGE_TITLE))).toBe(true);
    // 前面每一頁的文字和沒有這一頁時相同
    expect(texts.slice(0, -1)).toEqual(await textsOf(without.pdf));
  });

  it('標題下一行寫門牌與租賃範圍，圖畫在這一頁，等比例縮放', async () => {
    const { pdf, pages } = await render(WITH_DIAGRAM, await JPEG(1200, 800));
    const last = (await textsOf(pdf))[pages.pageCount - 1];
    expect(last).toContain(squash('門牌：臺北市（示範）信義區測試路 1 號 5 樓'));
    expect(last).toContain(squash('租賃範圍：第3層房間2間，面積20平方公尺'));
    const image = await imagesOnLastPage(pdf);
    expect(image).toMatchObject({ count: 1, width: 1200, height: 800 });
    // 直的圖也放得進同一頁，頁數不變
    expect((await render(WITH_DIAGRAM, await JPEG(500, 3000))).pages.pageCount).toBe(pages.pageCount);
  });

  it('物件沒有門牌：和第二條同一個判斷，印房屋稅籍編號，不印物件的地址', async () => {
    const noDoor = { ...WITH_DIAGRAM, premises: { noDoorplate: true, houseTaxNo: '12345678' } } as LeaseContractFields;
    const { pdf, pages } = await render(noDoor, await JPEG(600, 400));
    const texts = await textsOf(pdf);
    const last = texts[pages.pageCount - 1];
    expect(last).toContain(squash('房屋稅籍編號：12345678'));
    expect(last).not.toContain(squash('臺北市（示範）信義區測試路 1 號 5 樓'));
    expect(last).not.toContain('門牌');
    // 第二條也是同一個判斷：門牌留空、房屋稅籍編號填值
    const clause = texts.join('');
    expect(clause).toContain(squash('1、門牌：＿＿＿'));
    expect(clause).toContain(squash('房屋稅籍編號：12345678'));
    // 沒填編號時印底線
    expect(layoutDiagramCaption({ ...noDoor, premises: { noDoorplate: true } } as LeaseContractFields)).toContain('房屋稅籍編號：＿＿＿＿＿＿');
  });

  it('室號的租賃範圍照條文的寫法', async () => {
    const unit = { ...WITH_DIAGRAM, premisesTerms: { ...PART, partRoomKind: 'unit', partRooms: undefined, partUnitNo: '301室' } } as LeaseContractFields;
    const { pdf, pages } = await render(unit, await JPEG(600, 400));
    expect((await textsOf(pdf))[pages.pageCount - 1]).toContain(squash('租賃範圍：第3層第301室，面積20平方公尺'));
  });

  it('選「全部」時不印，圖留在契約欄位；v6 以前也不印', async () => {
    const whole = { ...WITH_DIAGRAM, premisesTerms: { ...PART, scope: 'whole' } } as LeaseContractFields;
    const plain = await render({ ...BASE, premisesTerms: { ...PART, scope: 'whole' } as LeaseContractFields['premisesTerms'] });
    const printed = await render(whole, await JPEG(600, 400));
    expect(printed.pages.pageCount).toBe(plain.pages.pageCount);
    expect(await textsOf(printed.pdf)).toEqual(await textsOf(plain.pdf));
    const v6 = { ...WITH_DIAGRAM, ...bindTemplate([]) } as LeaseContractFields;
    const v6Plain = await render({ ...v6, layoutDiagramId: undefined });
    expect((await render(v6, await JPEG(600, 400))).pages.pageCount).toBe(v6Plain.pages.pageCount);
  });

  it('算頁數不用讀圖：帶 measure 時有這一頁（頁數與有圖時相同），但沒有畫圖', async () => {
    const measured = await render(WITH_DIAGRAM, 'measure');
    const real = await render(WITH_DIAGRAM, await JPEG(1200, 800));
    expect(measured.pages).toEqual(real.pages);
    expect((await imagesOnLastPage(measured.pdf)).count).toBe(0);
  });

  it('要印這一頁卻沒有帶圖：丟例外，不印空白框', async () => {
    await expect(render(WITH_DIAGRAM)).rejects.toThrow(/位置格局示意圖/);
  });
});
