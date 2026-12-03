// 共有人同意書範本的 PDF（MIL-269）。重用合約 PDF 的寫入器與字型（pdf.ts），內容取自 template.ts。
// 伺服器端專用（讀字型檔）。前端不得 import 這個檔。
// v2（#535）另有預填文件的產生函式 generatePrefilledConsentPdf。共有人全名只畫進文件，這個檔不寫日誌。
// 每一頁頁尾印範本版本與頁碼：只上傳其中一頁時，營運者仍看得到版本。

import { rgb } from 'pdf-lib';
import { createPdfWriter, type Writer } from '../pdf';
import { BODY_SIZE, LINE_GAP, MARGIN, PAGE_W, SIGN_STAMP_BLANK } from '../pdf-layout';
import { CONSENT_TEMPLATE_TITLE, consentTemplateBlocks, type ConsentPrefillValues, type TemplateBlock } from './template';
import { normalizePrefill, type PrefillConsentInput } from './template-prefill';
import type { ConsentTemplateVersion } from './review';

const TITLE_SIZE = 20;
const BANNER_SIZE = 12;
const HEADING_SIZE = 12;
const FOOTER_SIZE = 9;
/** 簽名列內的空行數。列高約 57 點，放得下簽名或蓋章。 */
const SIGN_ROW_BLANK_LINES = 2;
const DATE_BLANK = '民國＿＿＿年＿＿月＿＿日';
const LINE_BLANK = '＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿';
/** 簽章框的寬度。高度是 SIGN_STAMP_BLANK。 */
const SIGN_BOX_WIDTH = 260;

/** 簽章框在 PDF 的位置（PDF 座標，原點左下，page 是 0-based）。#543 建簽署任務時用它放簽署欄位。 */
export interface ConsentSignatureBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 各版本固定的 PDF 建立與修改日期。範本是固定版本的文件，同一版每次產出的位元組必須相同。
 * pdf-lib 預設把這兩個日期寫成「現在」，日期文字被壓進物件串流，壓縮後長度會隨秒數差 1 byte。
 * 新增範本版本時，這裡必須補上該版的發佈日（型別會擋下漏補）。
 */
export const CONSENT_TEMPLATE_PDF_DATES: Record<ConsentTemplateVersion, Date> = {
  v1: new Date('2026-11-30T00:00:00Z'),
  v2: new Date('2026-12-04T00:00:00Z'),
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

function drawBlock(w: Writer, block: TemplateBlock, onSignature: (box: ConsentSignatureBox) => void): void {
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
      w.text(`${block.label}：${block.value ?? (block.style === 'date' ? DATE_BLANK : LINE_BLANK)}`, BODY_SIZE, { gapAfter: 5 });
      return;
    case 'choice':
      w.text(`${block.checked ? '■' : '□'}　${block.text}`, BODY_SIZE, { gapAfter: 3 });
      return;
    case 'signature': {
      // 標籤與簽章框放在同一頁。
      w.ensure(BODY_SIZE + LINE_GAP + SIGN_STAMP_BLANK + 8);
      w.text(block.label, BODY_SIZE, { gapAfter: 2 });
      const y = w.y - SIGN_STAMP_BLANK;
      w.page.drawRectangle({ x: MARGIN, y, width: SIGN_BOX_WIDTH, height: SIGN_STAMP_BLANK, borderWidth: 0.5, borderColor: rgb(0.6, 0.6, 0.6) });
      onSignature({ page: w.doc.getPageCount() - 1, x: MARGIN, y, width: SIGN_BOX_WIDTH, height: SIGN_STAMP_BLANK });
      w.y = y - 8;
      return;
    }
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

async function render(version: ConsentTemplateVersion, values?: ConsentPrefillValues): Promise<{ pdf: Uint8Array; signature: ConsentSignatureBox | null }> {
  const w = await createPdfWriter();
  w.doc.setTitle(`${CONSENT_TEMPLATE_TITLE}範本 ${version}`);
  w.doc.setCreationDate(CONSENT_TEMPLATE_PDF_DATES[version]);
  w.doc.setModificationDate(CONSENT_TEMPLATE_PDF_DATES[version]);
  const boxes: ConsentSignatureBox[] = [];
  for (const block of consentTemplateBlocks(version, values)) drawBlock(w, block, (box) => boxes.push(box));
  drawFooters(w, version);
  return { pdf: await w.doc.save(), signature: boxes[0] ?? null };
}

/** 產出指定版本的同意書範本（空白）。 */
export async function generateConsentTemplatePdf(version: ConsentTemplateVersion): Promise<Uint8Array> {
  return (await render(version)).pdf;
}

/**
 * 產出預填的電子版同意書（範本 v2）。一份文件一位共有人，簽署欄只有一個。
 * 回傳 PDF 與簽章框的位置。輸入不合格時丟 ConsentPrefillError，錯誤只帶欄位名稱。
 * 同一輸入每次產出的位元組相同（建立與修改日期固定在 v2 的發佈日）。共有人全名只畫進 PDF，不寫日誌。
 */
export async function generatePrefilledConsentPdf(input: PrefillConsentInput): Promise<{ pdf: Uint8Array; signature: ConsentSignatureBox }> {
  const { pdf, signature } = await render('v2', normalizePrefill(input));
  if (!signature) throw new Error('v2 範本缺簽章欄');
  return { pdf, signature };
}
