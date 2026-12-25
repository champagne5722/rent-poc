// 附件二的 PDF（#862）。第一頁是同意的本文與出租人的簽署欄，第二頁起是明細表與附註，順序照官方範本。
// 包租契約出租一部分時，最後一頁是位置格局示意圖，和契約書的那一頁相同（#1492）。
// 簽署欄固定在第一頁的頁底，戶數與事由多長都不影響簽名框的落點。只有伺服器端引用。

import { SUBLEASE_CONSENT_TEMPLATE, SUBLEASE_CONSENT_TEMPLATE_V1 } from '../clause-library';
import { createPdfWriter } from '../pdf';
import type { LayoutDiagramPrint } from '../lease-premises/layout-diagram-page';
import { BODY_SIZE, statusAnnexStampBaseline } from '../pdf-layout';
import { drawLayoutDiagramPage } from '../pdf-layout-diagram';
import { drawConfirmationLetter } from '../pdf-confirmation-letter';
import type { SigningMethod } from '../signing-module/provider';
import { unreviewedNotice } from '../template-registry';
import { renderSubleaseConsent, type SubleaseConsent } from './index';

/** 五欄寬度合計＝版心寬。 */
const COLUMN_WIDTHS = [135, 55, 105, 80, 108.28] as const;
const CELL_SIZE = 10;

export interface SubleaseConsentPages {
  pageCount: number;
  /** 出租人簽署欄所在的頁（0-based）。 */
  signaturePage: number;
  /** 「簽章：」的 baseline y（PDF 座標，原點左下）。 */
  stampBaseline: number;
}

/** `layoutDiagram`：`consent.layoutDiagram` 有值時必須帶圖的內容，沒帶時丟 LayoutDiagramMissingError。沒有值時帶了也不印。 */
export async function generateSubleaseConsentPdf(consent: SubleaseConsent, signingMethod: SigningMethod = 'online', layoutDiagram?: LayoutDiagramPrint): Promise<{ pdf: Uint8Array; pages: SubleaseConsentPages }> {
  const doc = renderSubleaseConsent(consent);
  const w = await createPdfWriter();

  drawConfirmationLetter(w, doc, consent.lessorName, signingMethod);
  const signaturePage = w.doc.getPageCount() - 1;

  w.addPage();
  w.center(doc.scheduleTitle, 12, 8);
  w.tableRow(doc.columns, { head: true, widths: COLUMN_WIDTHS, size: CELL_SIZE });
  for (const row of doc.rows) w.pagedTableRow(row, { columns: doc.columns, widths: COLUMN_WIDTHS, size: CELL_SIZE });
  w.y -= 10;
  w.text(doc.footnote, BODY_SIZE, { gapAfter: 6, strict: true });
  if (doc.terminationReasons) w.text(doc.terminationReasons, BODY_SIZE, { strict: true });

  if (consent.layoutDiagram) await drawLayoutDiagramPage(w, consent.layoutDiagram.caption, layoutDiagram);

  // 頁尾寫附件二綁的範本版本：v1 的附件二印 v1，內容與版面不變（ADR-0005、#1315）
  const notice = unreviewedNotice(consent.templateVersion === SUBLEASE_CONSENT_TEMPLATE_V1.version ? SUBLEASE_CONSENT_TEMPLATE_V1 : SUBLEASE_CONSENT_TEMPLATE);
  if (notice) w.footer(notice);
  const pdf = await w.doc.save();
  return { pdf, pages: { pageCount: w.doc.getPageCount(), signaturePage, stampBaseline: statusAnnexStampBaseline() } };
}
