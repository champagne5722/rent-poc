import { describe, expect, it } from 'vitest';
import { annexSignatureFields } from './annex-signature-fields';
import { contractPdfRenderer } from './contract-pdf';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from './master-lease-annex/filled.fixture';
import { OFFICIAL_SUBLEASE_CONDITION_ITEMS } from './master-lease-annex/sublease-official.fixture';
import { signatureBlockLayout } from './pdf-layout';
import { SUBLEASE_FIELDS_V3 } from './pdf-sublease.fixture';
import { pageText, readPdfItems, squash } from './pdf-text-kit';
import goldenV3 from './pdf-sublease-v3.golden.json';
import { stampFieldRect } from './signature-layout';
import { evaluateRouting } from './signature-routing';
import { defaultStatusAnnex } from './status-annex';
import type { SubleaseContractFields } from './types';

// 住宅轉租契約書的 PDF（#1318）。接縫是合約類型的 PDF 產出函式（contractPdfRenderer）與送簽時補的附件簽名框（annexSignatureFields）。
// v3 的對照檔在改附件之前產出，證明已建立的合約內容與版面不變（ADR-0005）。

const render = (fields: SubleaseContractFields, signingMethod?: 'online' | 'paper') =>
  contractPdfRenderer('sublease')!.renderWithPages(fields, {}, { statusAnnex: null, reviewDeliveredOn: '2027-01-20', ...(signingMethod ? { signingMethod } : {}) });

const V4: SubleaseContractFields = { ...SUBLEASE_FIELDS_V3, templateVersion: 4, conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX };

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

describe('線上簽署時，附件一的三個簽名框由平台放', () => {
  const plan = (() => {
    const evaluation = evaluateRouting(V4.routing, 'sublease');
    if (!evaluation.ok) throw new Error('預期有簽署序列');
    return evaluation.plan;
  })();

  it('落點照簽署欄印的順序：包租業、管理人員、承租人', async () => {
    const { pages } = await render(V4);
    const fields = annexSignatureFields(plan, pages, []);
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
    expect(fields.map((f) => [f.signer, f.page])).toEqual([
      ['party_a', pages.conditionAnnexPage],
      ['practitioner', pages.conditionAnnexPage],
      ['party_b', pages.conditionAnnexPage],
    ]);
    // 簽署欄每一列的形狀相同，第 i 個框落在第 i 列的「簽章：」
    expect(fields.map((f) => f.y)).toEqual(spots.map((s) => stampFieldRect(s.stampBaseline).y));
    // 框的 y 從頁面上緣算起：包租業在最上面
    expect(fields[0].y).toBeLessThan(fields[1].y);
  });

  it('v3 的合約不補框，執業人員仍在精靈自己放', async () => {
    const { pages } = await contractPdfRenderer('sublease')!.renderWithPages(SUBLEASE_FIELDS_V3, {}, { statusAnnex: defaultStatusAnnex() });
    expect(annexSignatureFields(plan, pages, [])).toEqual([]);
  });
});
