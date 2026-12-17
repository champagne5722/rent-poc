// 附件二的 PDF（#862）。第一頁是同意的本文與出租人的簽署欄，第二頁起是明細表與附註，順序照官方範本。
// 簽署欄固定在第一頁的頁底，戶數與事由多長都不影響簽名框的落點。只有伺服器端引用。

import { SUBLEASE_CONSENT_TEMPLATE } from '../clause-library';
import { blank } from '../contract-clauses';
import { TERMS } from '../labels';
import { createPdfWriter } from '../pdf';
import { ANNEX_TITLE_SIZE, BODY_SIZE, SIGN_ROW_GAP_AFTER, statusAnnexSignTop, statusAnnexStampBaseline } from '../pdf-layout';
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

export async function generateSubleaseConsentPdf(consent: SubleaseConsent): Promise<{ pdf: Uint8Array; pages: SubleaseConsentPages }> {
  const doc = renderSubleaseConsent(consent);
  const w = await createPdfWriter();

  w.text(doc.number, BODY_SIZE, { gapAfter: 6 });
  w.center(doc.title, ANNEX_TITLE_SIZE, 16);
  w.text(doc.body, 12, { gapAfter: 14, strict: true });
  w.text(doc.addressee[0], 12, { indent: 48, gapAfter: 6 });
  w.text(doc.addressee[1], 12);

  const signaturePage = w.doc.getPageCount() - 1;
  w.y = statusAnnexSignTop();
  w.text(`${TERMS.lessor}：${blank(consent.lessorName)}`, BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
  w.text('中華民國　簽署日期以電子簽署完成日為準', BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
  w.text('簽章：', BODY_SIZE);

  w.addPage();
  w.center(doc.scheduleTitle, 12, 8);
  w.tableRow(doc.columns, { head: true, widths: COLUMN_WIDTHS, size: CELL_SIZE });
  for (const row of doc.rows) w.pagedTableRow(row, { columns: doc.columns, widths: COLUMN_WIDTHS, size: CELL_SIZE });
  w.y -= 10;
  w.text(doc.footnote, BODY_SIZE, { gapAfter: 6, strict: true });
  if (doc.terminationReasons) w.text(doc.terminationReasons, BODY_SIZE, { strict: true });

  const notice = unreviewedNotice(SUBLEASE_CONSENT_TEMPLATE);
  if (notice) w.footer(notice);
  const pdf = await w.doc.save();
  return { pdf, pages: { pageCount: w.doc.getPageCount(), signaturePage, stampBaseline: statusAnnexStampBaseline() } };
}
