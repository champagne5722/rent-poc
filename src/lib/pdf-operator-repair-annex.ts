// 住宅轉租契約書範本 v5 起的附件三「包租業負責修繕項目及範圍確認書」的畫法（#1319）。文字在 master-lease-annex/operator-repair.ts。
// 第一頁是本文與包租業的簽署欄（只有包租業簽章，照公告），之後是明細表與附註。版面和包租契約書的附件三（pdf-repair-annex.ts）相同。

import { partyLabels } from './labels';
import { renderOperatorRepairAnnex } from './master-lease-annex/operator-repair';
import type { Writer } from './pdf';
import { OPERATOR_REPAIR_COLUMN_WIDTHS } from './pdf-layout';
import { drawConfirmationLetter } from './pdf-confirmation-letter';
import { drawRepairSchedule } from './pdf-repair-annex';
import { printedPartyName } from './contract-types/signatory';
import type { SigningMethod } from './signing-module/provider';
import type { SubleaseContractFields } from './types';

/** 畫附件三。回傳包租業簽署欄所在的頁（0-based）。 */
export function drawOperatorRepairAnnex(w: Writer, fields: SubleaseContractFields, signingMethod: SigningMethod): number {
  const typed = { contract_type: 'sublease' as const, fields };
  const operatorName = printedPartyName(typed, 'party_a');
  const doc = renderOperatorRepairAnnex(fields.operatorRepairAnnex, { operatorName, lesseeName: printedPartyName(typed, 'party_b'), signingMethod });

  w.addPage();
  drawConfirmationLetter(w, { ...doc, signerTitle: partyLabels('sublease').partyA }, operatorName, signingMethod);
  const signaturePage = w.doc.getPageCount() - 1;
  drawRepairSchedule(w, doc, OPERATOR_REPAIR_COLUMN_WIDTHS);
  return signaturePage;
}
