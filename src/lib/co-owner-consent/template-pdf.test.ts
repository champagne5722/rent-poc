import { describe, expect, it } from 'vitest';
import { CURRENT_CONSENT_TEMPLATE_VERSION } from './review';
import { consentTemplateBlocks } from './template';
import { generateConsentTemplatePdf } from './template-pdf';

// 同意書範本的 PDF（MIL-269）。用合約 PDF 的寫入器與字型產出，內容取自 template.ts。

async function pageTexts(pdf: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push((content.items as { str: string }[]).map((item) => item.str).join(''));
  }
  return pages;
}

describe('同意書範本 PDF', () => {
  it('是 PDF 檔，每一頁都印範本版本', async () => {
    const pdf = await generateConsentTemplatePdf(CURRENT_CONSENT_TEMPLATE_VERSION);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-');
    const pages = await pageTexts(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(1);
    for (const [index, text] of pages.entries()) {
      expect(text, `第 ${index + 1} 頁`).toContain(`版本 ${CURRENT_CONSENT_TEMPLATE_VERSION}`);
      expect(text).toContain(`第 ${index + 1} 頁，共 ${pages.length} 頁`);
    }
  });

  it('印出範本的標題、版本、各欄標籤與兩個簽名欄', async () => {
    const text = (await pageTexts(await generateConsentTemplatePdf(CURRENT_CONSENT_TEMPLATE_VERSION))).join('');
    for (const expected of [
      '共有人同意書',
      `範本版本：${CURRENT_CONSENT_TEMPLATE_VERSION}`,
      '門牌',
      '建號（含分號）',
      '租賃單位',
      '租賃：同意將上列租賃單位出租給承租人',
      '委託管理',
      '住宅包租',
      '開始日',
      '結束日',
      '應有部分',
      '同意出租',
      '同意個人資料處理',
      '簽署日期',
      '蒐集機關',
    ]) {
      expect(text, expected).toContain(expected);
    }
  });

  it('簽名表格的欄寬合計等於版心寬', () => {
    const table = consentTemplateBlocks(CURRENT_CONSENT_TEMPLATE_VERSION).find((b) => b.kind === 'table');
    const total = table && table.kind === 'table' ? table.columns.reduce((sum, c) => sum + c.width, 0) : 0;
    expect(total).toBeCloseTo(595.28 - 56 * 2, 2);
  });
});
