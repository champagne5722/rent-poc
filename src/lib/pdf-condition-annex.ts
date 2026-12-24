// 附件一「租賃標的現況確認書」的畫法（#862、ADR-0112 決議 5）。
// 另起一頁畫 12 項的表格，最後一頁是簽署欄：出租人、包租業、租賃住宅管理人員（條例第 32 條第 1 項第 3 款）。
// 簽署欄用契約簽署欄同一個版面，所以簽名框的落點由 pdf-layout.ts 的 signatureBlockLayout 推得。

import type { SigningMethod } from './signing-module/provider';
import { blank } from './contract-clauses';
import { contractEquipmentAnnex } from './equipment';
import { partyLabels, practitionerTitle } from './labels';
import {
  CONDITION_ANNEX_NUMBER,
  CONDITION_ANNEX_TITLE,
  conditionAnnexDateLine,
  conditionAnnexSigningDateLine,
  conditionAnnexFromEquipment,
  renderConditionAnnex,
  type ConditionAnnex,
  type ConditionAnnexVariant,
} from './master-lease-annex';
import { conditionAnnexSigningLine, contractDatePrintOf } from './master-lease-annex/contract-date';
import { drawSignatureBlock, type Writer } from './pdf';
import { partySignLines } from './pdf-party-lines';
import {
  ANNEX_TITLE_GAP_AFTER,
  ANNEX_TITLE_SIZE,
  BODY_SIZE,
  CONDITION_ANNEX_CELL_SIZE,
  CONDITION_ANNEX_COLUMNS,
  CONDITION_ANNEX_COLUMN_WIDTHS,
} from './pdf-layout';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import type { SeatView } from './signature-routing';
import type { MasterLeaseContractFields } from './types';

const LABELS = partyLabels('master_lease');
export const MANAGER_TITLE = practitionerTitle('rental_housing_manager');

/** 分流條件有問題而沒有管理人員席位時用的席位，簽署欄仍然印三列。 */
export const UNASSIGNED_MANAGER_SEAT: SeatView = {
  ruleId: '',
  role: 'practitioner',
  label: MANAGER_TITLE,
  fullLabel: MANAGER_TITLE,
  areaLabel: MANAGER_TITLE,
  practitionerTitle: MANAGER_TITLE,
};

/** 附件一簽署欄的日期句。範本 v4 線上以電子簽署完成日為準、紙本印空白；v5 起和契約書同一個簽約日（#1315）。 */
export function conditionAnnexClosing(fields: MasterLeaseContractFields, signingMethod: SigningMethod): string {
  const print = contractDatePrintOf(fields, signingMethod);
  return print ? conditionAnnexSigningLine(print) : conditionAnnexSigningDateLine(signingMethod);
}

export function drawConditionAnnex(
  w: Writer,
  fields: MasterLeaseContractFields,
  seats: readonly SeatView[],
  practitioners: Readonly<Record<string, PrintedPractitioner>>,
  signingMethod: SigningMethod = 'online',
): void {
  drawConditionAnnexTable(w, fields.conditionAnnex ?? conditionAnnexFromEquipment(contractEquipmentAnnex(fields)));

  const manager = seats.find((seat) => seat.practitionerTitle === MANAGER_TITLE) ?? UNASSIGNED_MANAGER_SEAT;
  const signers = [...seats.filter((seat) => seat.role !== 'practitioner'), manager];
  drawSignatureBlock(
    w,
    signers,
    (seat) => {
      if (seat.role === 'party_a') return partySignLines({ contract_type: 'master_lease', fields }, 'party_a', LABELS.partyA);
      if (seat.role === 'party_b') return partySignLines({ contract_type: 'master_lease', fields }, 'party_b', LABELS.partyB);
      const person = practitioners[seat.ruleId];
      return [`${MANAGER_TITLE}：${blank(person?.name)}`, `執業主體：${blank(person?.entityName)}`];
    },
    { heading: `${CONDITION_ANNEX_NUMBER}　${CONDITION_ANNEX_TITLE}　簽署欄`, closing: conditionAnnexClosing(fields, signingMethod) },
  );
}

/**
 * 附件一的標題、填表日期與 12 項的表格，另起一頁，排不下時接到下一頁。包租與轉租共用（#1318），文字依公告的變體。
 * 簽署欄由呼叫端畫：兩份公告的簽章人不同。
 */
export function drawConditionAnnexTable(w: Writer, annex: ConditionAnnex, variant: ConditionAnnexVariant = 'master_lease'): void {
  const table = { columns: CONDITION_ANNEX_COLUMNS, widths: CONDITION_ANNEX_COLUMN_WIDTHS, size: CONDITION_ANNEX_CELL_SIZE };
  w.addPage();
  w.center(`${CONDITION_ANNEX_NUMBER}　${CONDITION_ANNEX_TITLE}`, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(conditionAnnexDateLine(annex, variant), BODY_SIZE, { gapAfter: 8 });
  w.tableRow(table.columns, { head: true, widths: table.widths, size: table.size });
  for (const row of renderConditionAnnex(annex, variant)) w.pagedTableRow([String(row.no), row.content, row.remark], table);
}
