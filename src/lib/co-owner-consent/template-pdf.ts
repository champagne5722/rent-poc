// 共有人同意書範本的 PDF（MIL-269）。重用合約 PDF 的寫入器與字型（pdf.ts），內容取自 template.ts。
// 伺服器端專用（讀字型檔）。前端不得 import 這個檔。
// 每一頁頁尾印範本版本與頁碼：只上傳其中一頁時，營運者仍看得到版本。

import { rgb } from 'pdf-lib';
import { createPdfWriter, type Writer } from '../pdf';
import { BODY_SIZE, MARGIN, PAGE_W } from '../pdf-layout';
import { CONSENT_TEMPLATE_TITLE, consentTemplateBlocks, type TemplateBlock } from './template';
import type { ConsentTemplateVersion } from './review';

const TITLE_SIZE = 20;
const BANNER_SIZE = 12;
const HEADING_SIZE = 12;
const FOOTER_SIZE = 9;
/** 簽名列內的空行數。列高約 57 點，放得下簽名或蓋章。 */
const SIGN_ROW_BLANK_LINES = 2;
const DATE_BLANK = '民國＿＿＿年＿＿月＿＿日';
const LINE_BLANK = '＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿';

/**
 * 各版本固定的 PDF 建立與修改日期。範本是固定版本的文件，同一版每次產出的位元組必須相同。
 * pdf-lib 預設把這兩個日期寫成「現在」，日期文字被壓進物件串流，壓縮後長度會隨秒數差 1 byte。
 * 新增範本版本時，這裡必須補上該版的發佈日（型別會擋下漏補）。
 */
export const CONSENT_TEMPLATE_PDF_DATES: Record<ConsentTemplateVersion, Date> = {
  v1: new Date('2026-11-30T00:00:00Z'),
};

function drawTable(w: Writer, block: Extract<TemplateBlock, { kind: 'table' }>): void {
  const widths = block.columns.map((c) => c.width);
  const head = block.columns.map((c) => c.label);
  const blankRow = block.columns.map(() => '\n'.repeat(SIGN_ROW_BLANK_LINES));
  const header = () => w.tableRow(head, { head: true, widths });
  if (w.y - (w.rowHeight(head, BODY_SIZE, widths) + w.rowHeight(blankRow, BODY_SIZE, widths)) < MARGIN) w.addPage();
  header();
  for (let i = 0; i < block.rows; i++) {
    if (w.y - w.rowHeight(blankRow, BODY_SIZE, widths) < MARGIN) {
      w.addPage();
      header();
    }
    w.tableRow(blankRow, { widths });
  }
  w.y -= 8;
}

function drawBlock(w: Writer, block: TemplateBlock): void {
  switch (block.kind) {
    case 'title':
      w.center(block.text, TITLE_SIZE, 2);
      return;
    case 'banner':
      w.center(block.text, BANNER_SIZE, 8);
      return;
    case 'heading':
      // 標題與後面至少一行放在同一頁。
      w.ensure(HEADING_SIZE + BODY_SIZE + 40);
      w.y -= 6;
      w.text(block.text, HEADING_SIZE, { gapAfter: 4 });
      return;
    case 'paragraph':
      w.text(block.text, BODY_SIZE, { gapAfter: 3 });
      return;
    case 'field':
      w.text(`${block.label}：${block.style === 'date' ? DATE_BLANK : LINE_BLANK}`, BODY_SIZE, { gapAfter: 5 });
      return;
    case 'choice':
      w.text(`□　${block.text}`, BODY_SIZE, { gapAfter: 3 });
      return;
    case 'table':
      drawTable(w, block);
      return;
  }
}

/** 每一頁頁尾印「共有人同意書範本　版本 v1　第 N 頁，共 M 頁」。 */
function drawFooters(w: Writer, version: ConsentTemplateVersion): void {
  const pages = w.doc.getPages();
  pages.forEach((page, index) => {
    const text = `${CONSENT_TEMPLATE_TITLE}範本　版本 ${version}　第 ${index + 1} 頁，共 ${pages.length} 頁`;
    const width = w.font.widthOfTextAtSize(text, FOOTER_SIZE);
    page.drawText(text, { x: (PAGE_W - width) / 2, y: MARGIN / 2, size: FOOTER_SIZE, font: w.font, color: rgb(0.35, 0.35, 0.35) });
  });
}

/** 產出指定版本的同意書範本。 */
export async function generateConsentTemplatePdf(version: ConsentTemplateVersion): Promise<Uint8Array> {
  const w = await createPdfWriter();
  w.doc.setTitle(`${CONSENT_TEMPLATE_TITLE}範本 ${version}`);
  w.doc.setCreationDate(CONSENT_TEMPLATE_PDF_DATES[version]);
  w.doc.setModificationDate(CONSENT_TEMPLATE_PDF_DATES[version]);
  for (const block of consentTemplateBlocks(version)) drawBlock(w, block);
  drawFooters(w, version);
  return w.doc.save();
}
