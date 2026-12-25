import { describe, expect, it } from 'vitest';
import { annexSignatureFields } from './annex-signature-fields';
import { contractPdfRenderer } from './contract-pdf';
import { OFFICIAL_OPERATOR_REPAIR, OFFICIAL_SUBLEASE_CLAUSE_11_2 } from './master-lease-annex/operator-repair-official.fixture';
import { OFFICIAL_SUBLEASE_CONDITION_ITEMS } from './master-lease-annex/sublease-official.fixture';
import { MARGIN } from './pdf-layout';
import { SUBLEASE_FIELDS_V3, SUBLEASE_FIELDS_V4 as V4, SUBLEASE_FIELDS_V5 as V5 } from './pdf-sublease.fixture';
import { pageText, readPdfItems, squash, type PdfTextItem } from './pdf-text-kit';
import goldenV3 from './pdf-sublease-v3.golden.json';
import { stampFieldRect } from './signature-layout';
import { evaluateRouting } from './signature-routing';
import { defaultStatusAnnex } from './status-annex';
import type { SubleaseContractFields } from './types';

// 住宅轉租契約書的 PDF（#1318）。接縫是合約類型的 PDF 產出函式（contractPdfRenderer）與送簽時補的附件簽名框（annexSignatureFields）。
// v3 的對照檔在改附件之前產出，證明已建立的合約內容與版面不變（ADR-0005）。

const render = (fields: SubleaseContractFields, signingMethod?: 'online' | 'paper') =>
  contractPdfRenderer('sublease')!.renderWithPages(fields, {}, { statusAnnex: null, reviewDeliveredOn: '2027-01-20', ...(signingMethod ? { signingMethod } : {}) });

describe('範本 v3 的轉租合約不變（對照檔）', () => {
  it('v3：逐字位置與改附件之前一致，仍是現況確認附件', async () => {
    const { pdf, pages } = await contractPdfRenderer('sublease')!.renderWithPages(SUBLEASE_FIELDS_V3, {}, { statusAnnex: defaultStatusAnnex(), reviewDeliveredOn: '2027-01-20' });
    expect(await readPdfItems(pdf)).toEqual(goldenV3);
    expect(pages.statusAnnexPage).toBe(pages.pageCount - 1);
    expect(pages.conditionAnnexPage).toBeUndefined();
  });
});

describe('範本 v4：附件一照轉租公告', () => {
  it('簽署欄之後是「附件一　租賃標的現況確認書」，12 項照公告，沒有現況確認附件', async () => {
    const { pdf, pages } = await render(V4);
    const texts = (await readPdfItems(pdf)).map(pageText);
    const annex = texts.slice(pages.signaturePage + 1).join('');
    expect(texts[pages.signaturePage + 1].startsWith(squash('附件一　租賃標的現況確認書'))).toBe(true);
    expect(annex).toContain(squash('填表日期115年12月24日'));
    // 示範內容選了供水不正常、由承租人維修（轉租公告才有的選項）
    expect(annex).toContain(squash('由□包租業■承租人負責維修'));
    expect(annex).toContain(squash(OFFICIAL_SUBLEASE_CONDITION_ITEMS[0].remark));
    expect(texts.join('')).not.toContain('現況確認附件');
    expect(pages.statusAnnexPage).toBeNull();
  });

  it('最後一頁是三方的簽署欄：包租業、租賃住宅管理人員、承租人', async () => {
    const { pdf, pages } = await render(V4);
    const last = (await readPdfItems(pdf)).map(pageText)[pages.pageCount - 1];
    expect(pages.conditionAnnexPage).toBe(pages.pageCount - 1);
    expect(last.startsWith(squash('附件一　租賃標的現況確認書　簽署欄'))).toBe(true);
    const order = ['包租業：安居包租股份有限公司', '租賃住宅管理人員：', '承租人：李小華'].map((s) => last.indexOf(squash(s)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('簽章日期：線上以電子簽署完成日為準，紙本印公告的空白日期', async () => {
    const last = async (method?: 'online' | 'paper') => {
      const { pdf, pages } = await render(V4, method);
      return (await readPdfItems(pdf)).map(pageText)[pages.pageCount - 1];
    };
    expect(await last('online')).toContain(squash('簽章日期：以電子簽署完成日為準'));
    expect(await last()).toContain(squash('簽章日期：以電子簽署完成日為準'));
    expect(await last('paper')).toContain(squash('簽章日期：＿年＿月＿日'));
  });

  it('每一頁的頁尾印這個範本版本未經法務審閱（v4 已登錄，印範本名稱與版本）', async () => {
    const { pdf } = await render(V4);
    const texts = (await readPdfItems(pdf)).map(pageText);
    for (const text of texts) expect(text).toContain(squash('住宅轉租契約書範本 v4 未經法務審閱，不得用於正式簽約'));
  });

  it('還沒填附件一時印公告的空白表單，第 12 項由設備清單帶入', async () => {
    const { pdf, pages } = await render({ ...V4, conditionAnnex: undefined });
    const annex = (await readPdfItems(pdf)).map(pageText).slice(pages.signaturePage + 1).join('');
    expect(annex).toContain(squash('■冷氣2臺'));
    expect(annex).toContain(squash('□有□無滲漏水之情形'));
  });
});

/** 這一頁印的名稱下面第一個「簽章：」的 y（PDF 座標，越下面越小）。 */
function stampBelow(page: readonly PdfTextItem[], label: string): number {
  const name = page.find((item) => item.str.startsWith(label));
  if (!name) throw new Error(`這一頁沒有「${label}」`);
  return Math.max(...page.filter((item) => item.str === '簽章：' && item.y < name.y).map((item) => item.y));
}
/** 簽名框的上緣。readPdfItems 的 y 取到小數第二位，框的 y 是頁高的比例，取到小數第四位比對。 */
const boxTopAt = (stampY: number) => expect.closeTo(stampFieldRect(stampY).y, 4) as number;

describe('範本 v5：附件三照轉租公告（#1319）', () => {
  const read = async (fields: SubleaseContractFields = V5, method?: 'online' | 'paper') => {
    const { pdf, pages } = await render(fields, method);
    const items = await readPdfItems(pdf);
    return { items, texts: items.map(pageText), pages };
  };

  it('第十一條第二項印公告原文，引用附件二與附件三', async () => {
    const { texts, pages } = await read();
    // 這一句可能跨頁，先去掉每頁頁尾的「未經法務審閱」再接起來
    const clauses = texts.slice(0, pages.signaturePage).map((text) => text.replace(/住宅轉租契約書範本v5未經法務審閱，不得用於正式簽約/, '')).join('');
    expect(clauses).toContain(squash(OFFICIAL_SUBLEASE_CLAUSE_11_2));
    expect(clauses).not.toContain('負責修繕項目及範圍：');
  });

  it.each(['online', 'paper'] as const)('%s：附件三排在附件一之後，整份附件三只有包租業一個簽章欄', async (method) => {
    const { items, texts, pages } = await read(V5, method);
    const page = pages.repairAnnexPage!;
    expect(page).toBe(pages.conditionAnnexPage! + 1);
    expect(texts[page].startsWith(squash(`附件三${OFFICIAL_OPERATOR_REPAIR.title}`))).toBe(true);
    expect(texts[page]).toContain(squash('包租業安居包租股份有限公司將住宅出租予承租人李小華，'));
    expect(texts[page]).toContain(squash('依本契約第十一條第二項約定出具'));
    const stamps = items.slice(page).flatMap((p) => p.filter((item) => item.str.includes('簽章：')));
    expect(stamps).toHaveLength(1);
    const lines = items[page].filter((item) => item.y >= stamps[0].y).map((item) => item.str);
    expect(lines.at(-1)).toBe('簽章：');
    expect(lines).toContain('包租業：安居包租股份有限公司');
    expect(lines.some((line) => /^(承租人|出租人|租賃住宅管理人員)：/.test(line))).toBe(false);
  });

  it('日期：線上以電子簽署完成日為準，紙本印公告的空白日期', async () => {
    const online = await read(V5, 'online');
    expect(online.texts[online.pages.repairAnnexPage!]).toContain(squash('並於租賃雙方完成電子簽署之日簽訂住宅轉租契約書在案'));
    expect(online.texts[online.pages.repairAnnexPage!]).toContain(squash('中華民國　簽署日期以電子簽署完成日為準'));
    const paper = await read(V5, 'paper');
    expect(paper.texts[paper.pages.repairAnnexPage!]).toContain(squash('並於民國＿年＿月＿日簽訂住宅轉租契約書在案'));
    expect(paper.texts[paper.pages.repairAnnexPage!]).toContain(squash('中華民國＿年＿月＿日'));
  });

  it('明細表印每一區的設備、填的內容與五條附註；每一頁都有欄名與未經法務審閱', async () => {
    const { texts, pages } = await read();
    const schedule = texts.slice(pages.repairAnnexPage! + 1);
    const all = schedule.join('');
    for (const text of ['大門×1■現狀□修繕後點交■有□無', '紗門×2□現狀■修繕後點交□有■無更換紗網', '熱水器×1■現狀□修繕後點交■有□無']) expect(all).toContain(squash(text));
    for (const items of Object.values(OFFICIAL_OPERATOR_REPAIR.items)) for (const item of items) expect(all).toContain(item);
    expect(all).toContain(squash('2. 未經約定確認之設備或設施，除其損壞係可歸責於承租人之事由外，由包租業負責修繕。'));
    expect(all).toContain(squash('■同本契約第二十四條包租業基本資料。'));
    for (const text of texts) expect(text).toContain(squash('住宅轉租契約書範本 v5 未經法務審閱，不得用於正式簽約'));
    // 換頁的明細表重印欄名
    const tablePages = schedule.filter((text) => text.includes('□修繕後點交') || text.includes('■修繕後點交'));
    for (const text of tablePages) expect(text).toContain(squash('區域設備或設施及數量'));
  });

  it('備註填到上限、自己加很多列時換頁，文字不會掉，也不會印到版心外', async () => {
    const note = '更換零件並重新測試，'.repeat(20);
    const extras = Array.from({ length: 50 }, (_, i) => ({ item: `設備${i + 1}號`, quantity: '1', handover: 'after_repair' as const, repair: 'yes' as const, note }));
    const { items, texts, pages } = await read({ ...V5, operatorRepairAnnex: { ...V5.operatorRepairAnnex!, extras } });
    const all = texts.slice(pages.repairAnnexPage! + 1).join('');
    expect(all.split('更換零件並重新測試').length - 1).toBe(20 * 50);
    for (const { item } of extras) expect(all).toContain(item);
    for (const page of items.slice(pages.repairAnnexPage! + 1)) {
      const body = page.filter((item) => !item.str.includes('未經法務審閱'));
      expect(Math.min(...body.map((item) => item.y))).toBeGreaterThanOrEqual(MARGIN - 12);
    }
  });

  it('附件一第 4 項備註印公告原文「住宅所有權人」', async () => {
    const { texts, pages } = await read();
    const annex = texts.slice(pages.signaturePage + 1, pages.repairAnnexPage).join('');
    expect(annex).toContain('住宅所有權人應依消防法');
    expect(annex).not.toContain('住宅場所管理權人');
  });

  it('還沒填附件三時印公告的空白表單', async () => {
    const { texts, pages } = await read({ ...V5, operatorRepairAnnex: undefined });
    const all = texts.slice(pages.repairAnnexPage! + 1).join('');
    expect(all).not.toContain('■');
    expect(all).toContain(squash('□同本契約第二十四條包租業基本資料。'));
  });
});

describe('線上簽署時，附件一的三個簽名框由平台放', () => {
  const plan = (() => {
    const evaluation = evaluateRouting(V4.routing, 'sublease');
    if (!evaluation.ok) throw new Error('預期有簽署序列');
    return evaluation.plan;
  })();

  it('落點照簽署欄印的順序：包租業、管理人員、承租人', async () => {
    const { pdf, pages } = await render(V4);
    const fields = annexSignatureFields(plan, pages, []);
    expect(fields.map((f) => [f.signer, f.page])).toEqual([
      ['party_a', pages.conditionAnnexPage],
      ['practitioner', pages.conditionAnnexPage],
      ['party_b', pages.conditionAnnexPage],
    ]);
    // 期望值來自 PDF 裡印的位置：第 i 個框落在這一位的名稱下面那個「簽章：」（#1319）
    const page = (await readPdfItems(pdf))[pages.conditionAnnexPage!];
    expect(fields.map((f) => f.y)).toEqual(['包租業：', '租賃住宅管理人員：', '承租人：'].map((label) => boxTopAt(stampBelow(page, label))));
  });

  it('v5：附件三多一個包租業的簽名框，落在印的「簽章：」上；附件一的三個框照舊', async () => {
    const { pdf, pages } = await render(V5);
    const fields = annexSignatureFields(plan, pages, []);
    expect(fields.map((f) => [f.signer, f.page])).toEqual([
      ['party_a', pages.conditionAnnexPage],
      ['practitioner', pages.conditionAnnexPage],
      ['party_b', pages.conditionAnnexPage],
      ['party_a', pages.repairAnnexPage],
    ]);
    const page = (await readPdfItems(pdf))[pages.repairAnnexPage!];
    expect(fields[3].y).toEqual(boxTopAt(stampBelow(page, '包租業：')));
  });

  it('v3 的合約不補框，執業人員仍在精靈自己放', async () => {
    const { pages } = await contractPdfRenderer('sublease')!.renderWithPages(SUBLEASE_FIELDS_V3, {}, { statusAnnex: defaultStatusAnnex() });
    expect(annexSignatureFields(plan, pages, [])).toEqual([]);
  });
});
