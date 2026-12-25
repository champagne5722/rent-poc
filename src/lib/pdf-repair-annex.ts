// 附件三「出租人負擔修繕費用之項目及範圍確認書」的畫法（#862）。
// 第一頁是本文與出租人的簽署欄，之後是明細表與附註，順序照官方範本。

import type { SigningMethod } from './signing-module/provider';
import { resolveLeaseFamilyTerms } from './lease-family-terms';
import { contractDatePrintOf } from './master-lease-annex/contract-date';
import { renderRepairAnnex, repairAnnexFromScopeNote } from './master-lease-annex/repair';
import type { Writer } from './pdf';
import { BODY_SIZE, REPAIR_ANNEX_CELL_SIZE, REPAIR_ANNEX_COLUMN_WIDTHS } from './pdf-layout';
import { drawConfirmationLetter } from './pdf-confirmation-letter';
import { printedPartyName } from './contract-types/signatory';
import type { MasterLeaseContractFields } from './types';

/** 畫附件三。回傳出租人簽署欄所在的頁（0-based）。 */
export function drawRepairAnnex(w: Writer, fields: MasterLeaseContractFields, signingMethod: SigningMethod = 'online'): number {
  const annex = fields.repairAnnex ?? repairAnnexFromScopeNote(resolveLeaseFamilyTerms(fields.terms).repairScopeNote);
  const doc = renderRepairAnnex(annex, {
    lessorName: fields.landlordName,
    operatorName: printedPartyName({ contract_type: 'master_lease', fields }, 'party_b'),
    contractDate: fields.contractDate ?? null,
    contractDatePrint: contractDatePrintOf(fields, signingMethod),
  });

  w.addPage();
  drawConfirmationLetter(w, doc, fields.landlordName, signingMethod);
  const signaturePage = w.doc.getPageCount() - 1;

  drawRepairSchedule(w, doc, REPAIR_ANNEX_COLUMN_WIDTHS);
  return signaturePage;
}

/** 明細表與附註，另起一頁，排不下時接到下一頁。包租與轉租的附件三共用（#1319），欄位與文字由呼叫端帶入。 */
export function drawRepairSchedule(
  w: Writer,
  doc: { scheduleTitle: string; columns: readonly string[]; rows: readonly (readonly string[])[]; notes: readonly string[] },
  widths: readonly number[],
): void {
  const table = { columns: doc.columns, widths, size: REPAIR_ANNEX_CELL_SIZE };
  w.addPage();
  w.center(doc.scheduleTitle, 12, 8);
  w.tableRow(doc.columns, { head: true, widths: table.widths, size: table.size });
  for (const row of doc.rows) w.pagedTableRow(row, table);
  w.y -= 10;
  w.text('附註：', BODY_SIZE, { gapAfter: 2 });
  for (const note of doc.notes) w.text(note, BODY_SIZE, { gapAfter: 2, strict: true });
}
