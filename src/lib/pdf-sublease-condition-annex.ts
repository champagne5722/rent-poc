// 住宅轉租契約書範本 v4 起的附件一「租賃標的現況確認書」（#1318）。
// 表格與包租附件一共用 drawConditionAnnexTable，文字照轉租公告（master-lease-annex/sublease.ts）。
// 簽署欄照公告的三方與順序：包租業、租賃住宅管理人員、承租人。版面和契約書簽署欄相同，所以簽名框的落點由 signatureBlockLayout 推得。

import { blank } from './contract-clauses';
import { contractEquipmentAnnex } from './equipment';
import { partyLabels } from './labels';
import { CONDITION_ANNEX_NUMBER, CONDITION_ANNEX_TITLE, conditionAnnexSigningDateLine, subleaseConditionAnnexOf } from './master-lease-annex';
import { drawSignatureBlock, type Writer } from './pdf';
import { MANAGER_TITLE, UNASSIGNED_MANAGER_SEAT, drawConditionAnnexTable } from './pdf-condition-annex';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import type { SeatView } from './signature-routing';
import type { SigningMethod } from './signing-module/provider';
import type { SubleaseContractFields } from './types';

const LABELS = partyLabels('sublease');

/** 簽署欄印的順序，照公告：包租業、租賃住宅管理人員、承租人。annex-signature-fields.ts 依同一個順序放框。 */
export const SUBLEASE_CONDITION_ANNEX_PRINT_ORDER = ['party_a', 'practitioner', 'party_b'] as const;

/** 簽署欄的三個席位，照印的順序。沒有管理人員席位時（分流條件有問題）仍印三列。 */
export function subleaseConditionAnnexSigners(seats: readonly SeatView[]): SeatView[] {
  const manager = seats.find((seat) => seat.practitionerTitle === MANAGER_TITLE) ?? UNASSIGNED_MANAGER_SEAT;
  return SUBLEASE_CONDITION_ANNEX_PRINT_ORDER.flatMap((role) => (role === 'practitioner' ? [manager] : seats.filter((seat) => seat.role === role)));
}

export function drawSubleaseConditionAnnex(
  w: Writer,
  fields: SubleaseContractFields,
  seats: readonly SeatView[],
  practitioners: Readonly<Record<string, PrintedPractitioner>>,
  signingMethod: SigningMethod = 'online',
): void {
  drawConditionAnnexTable(w, fields.conditionAnnex ?? subleaseConditionAnnexOf(undefined, contractEquipmentAnnex(fields)), 'sublease');
  drawSignatureBlock(
    w,
    subleaseConditionAnnexSigners(seats),
    (seat) => {
      if (seat.role === 'party_a') return [`${LABELS.partyA}：${blank(fields.landlordName)}`, `Email：${blank(fields.landlordEmail)}`];
      if (seat.role === 'party_b') return [`${LABELS.partyB}：${blank(fields.tenantName)}`, `Email：${blank(fields.tenantEmail)}`];
      const person = practitioners[seat.ruleId];
      return [`${MANAGER_TITLE}：${blank(person?.name)}`, `執業主體：${blank(person?.entityName)}`];
    },
    // 轉租契約沒有立約日的規則（包租範本 v5 的 #1315 只管包租）：線上以電子簽署完成日為準，紙本印公告的空白日期
    { heading: `${CONDITION_ANNEX_NUMBER}　${CONDITION_ANNEX_TITLE}　簽署欄`, closing: conditionAnnexSigningDateLine(signingMethod) },
  );
}
