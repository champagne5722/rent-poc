import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { MASTER_LEASE_TEMPLATE, SUBLEASE_CONSENT_TEMPLATE, SUBLEASE_CONSENT_TEMPLATE_V1 } from '../clause-library';
import { LayoutDiagramMissingError } from '../lease-premises/layout-diagram-page';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import { pageText, readPdfItems, squash } from '../pdf-text-kit';
import { unreviewedNotice } from '../template-registry';
import { TEMPLATE_NOT_REVIEWED_CODE, templateReviewBlockOf } from '../template-review';
import type { MasterLeaseContractFields } from '../types';
import { SUBLEASE_CONSENT_DEVIATIONS, blankSubleaseConsent, renderSubleaseConsent, subleaseConsentFromMasterLease, subleaseConsentIssues, subleaseConsentOfMasterLease, type SubleaseConsent } from './index';
import { OFFICIAL_CONSENT } from './official.fixture';
import { generateSubleaseConsentPdf } from './pdf';
import golden from './sublease-consent.golden.json';

// 附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（#862、ADR-0112 決議 5）。

const MASTER: MasterLeaseContractFields = {
  landlordName: '林屋主',
  landlordEmail: 'owner@example.com',
  tenantName: '安居包租股份有限公司',
  tenantEmail: 'ops@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市信義區松仁路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rent: 38765,
  deposit: 77530,
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  payDay: 5,
  extra: '每月租金 38,765 元，押金 77,530 元',
  routing: { caseKind: 'master_lease', brokerMediated: false },
  terms: { rentPaymentNote: '範例銀行，戶名林屋主', managementFeeMonthly: 1234 },
  templateId: MASTER_LEASE_TEMPLATE.id,
  templateVersion: MASTER_LEASE_TEMPLATE.version,
  clauses: [],
};

const CONSENT = subleaseConsentFromMasterLease(MASTER, { masterLeaseContractDate: '2026-12-20' });

/** 兩戶，第二戶是一部轉租。 */
const CONSENT_TWO_UNITS: SubleaseConsent = {
  ...CONSENT,
  units: [
    CONSENT.units[0],
    { ...CONSENT.units[0], address: '臺北市信義區松仁路 1 號 6 樓', scope: 'part', partLocation: '進門右側第一間房，約 4 坪' },
  ],
};

describe('條文對得回官方原文', () => {
  it('空白文件的每一段文字都和官方附件二相同', () => {
    const doc = renderSubleaseConsent(blankSubleaseConsent());
    expect(doc.number).toBe('附件二');
    expect(doc.title).toBe(OFFICIAL_CONSENT.title);
    expect(canonical(doc.body)).toBe(canonical(OFFICIAL_CONSENT.body));
    expect(doc.addressee).toEqual(['此致', '包租業']);
    expect(canonical(doc.scheduleTitle)).toBe(canonical(OFFICIAL_CONSENT.scheduleTitle));
    expect(doc.columns).toEqual(OFFICIAL_CONSENT.columns);
    const [address, scope, period, early, remark] = doc.rows[0];
    for (const part of OFFICIAL_CONSENT.address) expect(address).toContain(part);
    expect(canonical(scope)).toBe(canonical(OFFICIAL_CONSENT.scope));
    expect(canonical(period)).toBe(canonical(OFFICIAL_CONSENT.period));
    expect(canonical(early)).toBe(canonical(OFFICIAL_CONSENT.earlyTermination));
    expect(canonical(remark)).toBe(canonical(OFFICIAL_CONSENT.partRemark));
    expect(canonical(doc.footnote)).toBe(canonical(OFFICIAL_CONSENT.footnote));
  });
});

describe('由包租契約帶入', () => {
  it('帶入雙方、立約日、標的、範圍與租期，綁範本 v1（包租契約書 v4 以下用的寫法）', () => {
    expect(CONSENT).toMatchObject({
      lessorName: '林屋主',
      operatorName: '安居包租股份有限公司',
      masterLeaseContractDate: '2026-12-20',
      templateId: SUBLEASE_CONSENT_TEMPLATE.id,
      templateVersion: 1,
      units: [{ address: '臺北市信義區松仁路 1 號 5 樓', scope: 'whole', startDate: '2027-01-01', endDate: '2029-12-31', earlyTermination: true }],
    });
    expect(subleaseConsentIssues(CONSENT)).toEqual([]);
  });

  it('終止租約的事由列出包租契約第十六條與第十七條的各款', () => {
    expect(CONSENT.terminationReasons).toContain('出租人為重新建築而必要收回。');
    expect(CONSENT.terminationReasons).toContain('包租業經主管機關撤銷、廢止其許可或登記。');
    expect(CONSENT.terminationReasons).toContain('因第三人就租賃住宅主張其權利');
    expect(CONSENT.terminationReasons).not.toContain('第十三條');
  });

  it('包租契約約定得提前終止時，事由多列第十三條', () => {
    const consent = subleaseConsentFromMasterLease({ ...MASTER, terms: { earlyTermination: 'allowed' } }, { masterLeaseContractDate: '2026-12-20' });
    expect(consent.terminationReasons).toContain('第十三條');
  });

  it('包租契約書 v6 起看雙方選的「期限屆滿前得否終止」，不讀舊的欄位（#1316）；v5 照舊讀舊的欄位', () => {
    const ARTICLE_13 = '（住宅包租契約書第十三條）';
    const reasons = (fields: Partial<MasterLeaseContractFields>) => subleaseConsentFromMasterLease({ ...MASTER, ...fields }, { masterLeaseContractDate: '2026-12-20' }).terminationReasons;
    expect(reasons({ templateVersion: 6, leaseTerms: { earlyTermination: 'allowed' } })).toContain(ARTICLE_13);
    expect(reasons({ templateVersion: 6, leaseTerms: { earlyTermination: 'not_allowed' }, terms: { earlyTermination: 'allowed' } })).not.toContain(ARTICLE_13);
    expect(reasons({ templateVersion: 6, terms: { earlyTermination: 'allowed' } })).not.toContain(ARTICLE_13);
    expect(reasons({ templateVersion: 5, leaseTerms: { earlyTermination: 'allowed' }, terms: {} })).not.toContain(ARTICLE_13);
    expect(reasons({ templateVersion: 5, terms: { earlyTermination: 'allowed' } })).toContain(ARTICLE_13);
  });

  it('包租契約只租一部時，帶入位置說明', () => {
    const consent = subleaseConsentFromMasterLease({ ...MASTER, terms: { scope: 'part', scopeNote: '5 樓左側兩間房' } }, { masterLeaseContractDate: '2026-12-20' });
    expect(consent.units[0]).toMatchObject({ scope: 'part', partLocation: '5 樓左側兩間房' });
  });

  it('包租契約書 v6 起，同意轉租的範圍讀租賃標的（#1317），不讀舊的欄位；v5 照舊讀舊的欄位', () => {
    const PART = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 } as const;
    const unitOf = (fields: Partial<MasterLeaseContractFields>) => subleaseConsentFromMasterLease({ ...MASTER, ...fields }, { masterLeaseContractDate: '2026-12-20' }).units[0];
    expect(unitOf({ templateVersion: 6, premisesTerms: PART, terms: { scope: 'whole' } })).toMatchObject({ scope: 'part', partLocation: '第3層房間2間，面積20平方公尺' });
    expect(unitOf({ templateVersion: 6, premisesTerms: { scope: 'whole' }, terms: { scope: 'part', scopeNote: '舊的位置' } })).toMatchObject({ scope: 'whole', partLocation: '' });
    // 還沒選時不當成全部，由附件二的檢查擋下
    const unset = subleaseConsentFromMasterLease({ ...MASTER, templateVersion: 6, terms: { scope: 'whole' } }, { masterLeaseContractDate: '2026-12-20' });
    expect(unset.units[0].scope).toBeNull();
    expect(subleaseConsentIssues(unset)).toContain('第 1 戶請選轉租範圍');
    expect(unitOf({ templateVersion: 5, premisesTerms: PART, terms: { scope: 'whole' } })).toMatchObject({ scope: 'whole', partLocation: '' });
  });
});

describe('沒有門牌的物件（#1492）', () => {
  const NO_DOOR = { ...MASTER, premises: { noDoorplate: true, houseTaxNo: ' 12345678 ' }, premisesTerms: { scope: 'whole' as const } };

  it('包租契約書 v6 起印房屋稅籍編號，和契約本文相同；有門牌時與 v5 以下照舊印地址', () => {
    const addressOf = (fields: Partial<MasterLeaseContractFields>) => subleaseConsentOfMasterLease({ ...NO_DOOR, ...fields }, 'online')!.units[0].address;
    expect(addressOf({ templateVersion: 6 })).toBe('房屋稅籍編號：12345678');
    expect(addressOf({ templateVersion: 6, premises: { noDoorplate: true } })).toBe('房屋稅籍編號：＿＿＿');
    expect(addressOf({ templateVersion: 6, premises: { noDoorplate: false, houseTaxNo: '12345678' } })).toBe(MASTER.propertyAddress);
    expect(addressOf({ templateVersion: 6, premises: undefined })).toBe(MASTER.propertyAddress);
    expect(addressOf({ templateVersion: 5 })).toBe(MASTER.propertyAddress);
  });
});

describe('出租一部分時附上位置格局示意圖（#1492）', () => {
  const PART = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 } as const;
  const fields = { ...MASTER, templateVersion: 6, premisesTerms: PART, layoutDiagramId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' };

  it('內容記下圖的編號，換了圖內容就不同；全部、沒有圖、v5 以下都沒有這個鍵', () => {
    const consent = subleaseConsentOfMasterLease(fields, 'online')!;
    expect(consent.layoutDiagram).toEqual({ id: fields.layoutDiagramId, caption: `門牌：${MASTER.propertyAddress}　租賃範圍：第3層房間2間，面積20平方公尺` });
    for (const over of [{ premisesTerms: { scope: 'whole' as const } }, { layoutDiagramId: undefined }, { templateVersion: 5 }]) {
      expect(subleaseConsentOfMasterLease({ ...fields, ...over }, 'online')).not.toHaveProperty('layoutDiagram');
    }
  });

  it('印在最後一頁，前面每一頁與簽署欄的位置不變；沒有取得圖時停止，不印空白框', async () => {
    const consent = subleaseConsentOfMasterLease(fields, 'online')!;
    const { layoutDiagram: _diagram, ...plain } = consent; // eslint-disable-line @typescript-eslint/no-unused-vars
    const jpeg = new Uint8Array(await sharp({ create: { width: 600, height: 400, channels: 3, background: '#336699' } }).jpeg().toBuffer());
    const [without, printed] = [await generateSubleaseConsentPdf(plain), await generateSubleaseConsentPdf(consent, 'online', { jpeg })];
    expect(printed.pages).toEqual({ ...without.pages, pageCount: without.pages.pageCount + 1 });
    const pages = (await readPdfItems(printed.pdf)).map(pageText);
    expect(pages.slice(0, -1)).toEqual((await readPdfItems(without.pdf)).map(pageText));
    expect(pages.at(-1)).toContain(squash('租賃住宅位置格局示意圖'));
    expect(pages.at(-1)).toContain(squash('租賃範圍：第3層房間2間，面積20平方公尺'));
    await expect(generateSubleaseConsentPdf(consent)).rejects.toThrow(LayoutDiagramMissingError);
  });
});

describe('立約日由呼叫端傳入', () => {
  it.each(['', '2026-02-30'])('「%s」不是日期時拋出例外，不產出沒有日期的附件二', (masterLeaseContractDate) => {
    expect(() => subleaseConsentFromMasterLease(MASTER, { masterLeaseContractDate })).toThrow('立約日');
  });
});

describe('缺欄位', () => {
  it('空白文件列出缺的欄位', () => {
    expect(subleaseConsentIssues(blankSubleaseConsent())).toEqual([
      '請填出租人姓名',
      '請填包租業名稱',
      '請填住宅包租契約書的立約日',
      '第 1 戶請填租賃住宅標的',
      '第 1 戶請選轉租範圍',
      '第 1 戶請填租賃起迄期間',
      '第 1 戶請選有無提前終止租約之約定',
    ]);
  });

  it('一部轉租沒有位置說明時擋下，訊息指出是哪一戶', () => {
    const [first, second] = CONSENT_TWO_UNITS.units;
    expect(subleaseConsentIssues({ ...CONSENT_TWO_UNITS, units: [first, { ...second, partLocation: ' ' }] })).toEqual(['第 2 戶是一部轉租，請填轉租部分的位置說明']);
  });

  it.each([
    ['沒有任何一戶', { units: [] }, '請至少填一戶租賃住宅標的'],
    ['迄日早於起日', { units: [{ ...CONSENT.units[0], endDate: '2026-01-01' }] }, '第 1 戶的租賃迄日不得早於起日'],
    ['有提前終止的約定但沒有事由', { terminationReasons: '' }, '有提前終止租約之約定，請填提前終止租約之事由'],
  ])('%s', (_name, over, message) => {
    expect(subleaseConsentIssues({ ...CONSENT, ...over })).toEqual([message]);
  });
});

describe('PDF', () => {
  it('對照檔：逐字位置', async () => {
    expect(await readPdfItems((await generateSubleaseConsentPdf(CONSENT_TWO_UNITS)).pdf)).toEqual(golden);
  });

  it('只有出租人一個簽署欄，簽章落點在回報的位置', async () => {
    const { pdf, pages } = await generateSubleaseConsentPdf(CONSENT);
    const items = await readPdfItems(pdf);
    const stamps = items.flatMap((page, index) => page.filter((i) => squash(i.str).includes('簽章')).map((i) => ({ page: index, ...i })));
    expect(stamps.map((s) => [s.page, s.str])).toEqual([[pages.signaturePage, '簽章：']]);
    expect(stamps[0].y).toBeCloseTo(pages.stampBaseline, 1);
    expect(pageText(items[pages.signaturePage])).toContain('出租人：林屋主');
  });

  it('逐戶列出，一部轉租印位置說明', async () => {
    const text = (await readPdfItems((await generateSubleaseConsentPdf(CONSENT_TWO_UNITS)).pdf)).map(pageText).join('');
    expect(text).toContain(squash('■全部□一部'));
    expect(text).toContain(squash('□全部■一部'));
    expect(text).toContain(squash('位置說明：進門右側第一間房，約 4 坪'));
  });

  it('不含包租契約的租金、押金、費用與收款資料', async () => {
    const text = (await readPdfItems((await generateSubleaseConsentPdf(CONSENT)).pdf)).map(pageText).join('');
    const stored = JSON.stringify(CONSENT);
    for (const secret of ['38765', '38,765', '77530', '77,530', '1234', '1,234', '範例銀行', 'owner@example.com']) {
      expect(text).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }
  });

  it('事由很長、戶數很多時換頁，簽署欄的位置不變', async () => {
    const long = { ...CONSENT, units: Array.from({ length: 20 }, () => CONSENT.units[0]), terminationReasons: '事由。'.repeat(1500) };
    const [a, b] = [await generateSubleaseConsentPdf(CONSENT), await generateSubleaseConsentPdf(long)];
    expect(b.pages.stampBaseline).toBe(a.pages.stampBaseline);
    expect(b.pages.signaturePage).toBe(a.pages.signaturePage);
    const text = (await readPdfItems(b.pdf)).map(pageText).join('');
    expect(text.split('臺北市信義區').length - 1).toBe(20);
  });

  it('每一頁都印「未經法務審閱」，正式金鑰下擋下送簽', async () => {
    const pages = (await readPdfItems((await generateSubleaseConsentPdf(CONSENT)).pdf)).map(pageText);
    // CONSENT 綁 v1：頁尾寫 v1，和 #1315 之前相同
    for (const page of pages) expect(page).toContain(squash(unreviewedNotice(SUBLEASE_CONSENT_TEMPLATE_V1)!));
    expect(templateReviewBlockOf(SUBLEASE_CONSENT_TEMPLATE, { DOTTEDSIGN_VERIFY_SIGNERS: '1' })?.code).toBe(TEMPLATE_NOT_REVIEWED_CODE);
    expect(templateReviewBlockOf(SUBLEASE_CONSENT_TEMPLATE, {})).toBeNull();
  });
});

describe('由包租契約書的範本版本與簽署方式決定（#1315）', () => {
  const V4 = { ...MASTER, templateVersion: 4, contractDate: '2026-12-20' };
  const V5 = { ...MASTER, templateVersion: 5, contractDate: '2026-12-20' };

  it('契約書 v4：附件二 v1，照舊印立約日，和 subleaseConsentFromMasterLease 相同；沒填立約日時產不出來', () => {
    for (const method of ['online', 'paper', null] as const) {
      expect(subleaseConsentOfMasterLease(V4, method)).toEqual(subleaseConsentFromMasterLease(V4, { masterLeaseContractDate: '2026-12-20' }));
      expect(subleaseConsentOfMasterLease({ ...V4, contractDate: '' }, method)).toBeNull();
    }
  });

  it('契約書 v5 線上：附件二 v2，不帶業者填的日期，本文與簽署欄寫租賃雙方完成電子簽署之日', async () => {
    const consent = subleaseConsentOfMasterLease(V5, 'online')!;
    expect(consent).toMatchObject({ templateVersion: SUBLEASE_CONSENT_TEMPLATE.version, signingMethod: 'online', masterLeaseContractDate: null });
    expect(SUBLEASE_CONSENT_TEMPLATE.version).toBe(2);
    expect(subleaseConsentIssues(consent)).toEqual([]);
    const doc = renderSubleaseConsent(consent);
    expect(doc.body).toContain('並於租賃雙方完成電子簽署之日簽訂住宅包租契約書在案');
    expect(doc.signingDateLine).toBe('中華民國　簽署日期以租賃雙方完成電子簽署之日（簽約日）為準');
    const text = (await readPdfItems((await generateSubleaseConsentPdf(consent)).pdf)).map(pageText).join('');
    expect(text).toContain(squash('中華民國　簽署日期以租賃雙方完成電子簽署之日（簽約日）為準'));
    expect(text).toContain(squash(unreviewedNotice(SUBLEASE_CONSENT_TEMPLATE)!));
    expect(text).not.toContain(squash('115年12月20日'));
  });

  it('契約書 v5 還沒選簽署方式：和線上相同，不要求立約日', () => {
    expect(subleaseConsentOfMasterLease({ ...V5, contractDate: '' }, null)).toMatchObject({ signingMethod: 'online', masterLeaseContractDate: null });
  });

  it('契約書 v5 紙本：印立約日，簽署欄也是同一天；沒填立約日時產不出來', async () => {
    const consent = subleaseConsentOfMasterLease(V5, 'paper')!;
    expect(consent).toMatchObject({ signingMethod: 'paper', masterLeaseContractDate: '2026-12-20' });
    const doc = renderSubleaseConsent(consent);
    expect(doc.body).toContain('並於民國115年12月20日簽訂');
    expect(doc.signingDateLine).toBe('中華民國115年12月20日');
    const text = (await readPdfItems((await generateSubleaseConsentPdf(consent, 'paper')).pdf)).map(pageText).join('');
    expect(text).toContain(squash('中華民國115年12月20日'));
    expect(subleaseConsentOfMasterLease({ ...V5, contractDate: '' }, 'paper')).toBeNull();
  });

  it('和官方原文不同的文字登記在 SUBLEASE_CONSENT_DEVIATIONS', () => {
    const blank = { ...blankSubleaseConsent(), templateVersion: 2, signingMethod: 'online' as const };
    expect(canonical(renderSubleaseConsent(blank).body)).toBe(withDeviations(OFFICIAL_CONSENT.body, '附件二本文（範本 v2，線上簽署）', SUBLEASE_CONSENT_DEVIATIONS));
    expect(canonical(renderSubleaseConsent(blank).signingDateLine!)).toBe(withDeviations('中華民國＿年＿月＿日', '附件二簽署欄（範本 v2，線上簽署）', SUBLEASE_CONSENT_DEVIATIONS));
    // v1 的輸出不變：沒有簽署方式時不帶日期句，PDF 照簽署方式印附件三同一句
    expect(renderSubleaseConsent(CONSENT)).not.toHaveProperty('signingDateLine');
  });
});
