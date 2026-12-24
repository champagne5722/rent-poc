// 住宅租賃契約書範本 v7 起的附件一「租賃標的現況確認書」與附件三「承租人負責修繕項目及範圍確認書」（#1338）的畫法。
// 附件一的表格和包租、轉租共用 drawConditionAnnexTable，文字照住宅租賃公告（master-lease-annex/lease.ts）；第 12 項由設備表產生。
// 附件三的文字在 lease-notice/repair-annex.ts。兩份附件的簽署欄都是出租人、承租人兩方，照公告的順序，
// 版面和契約書簽署欄相同，所以簽名框的落點由 signatureBlockLayout 推得（annex-signature-fields.ts）。

import { blank } from './contract-clauses';
import { contractEquipmentAnnex } from './equipment';
import { partyLabels } from './labels';
import { TENANT_REPAIR_ANNEX_NUMBER, renderTenantRepairAnnex } from './lease-notice/repair-annex';
import { CONDITION_ANNEX_NUMBER, CONDITION_ANNEX_TITLE, conditionAnnexSigningDateLine, leaseConditionAnnexOf } from './master-lease-annex';
import { drawSignatureBlock, type Writer } from './pdf';
import { drawConditionAnnexTable } from './pdf-condition-annex';
import { ANNEX_TITLE_GAP_AFTER, ANNEX_TITLE_SIZE, BODY_SIZE } from './pdf-layout';
import type { SeatView } from './signature-routing';
import type { SigningMethod } from './signing-module/provider';
import type { LeaseContractFields } from './types';

const LABELS = partyLabels('lease');

/** 附件三明細表的欄寬：租賃住宅範圍、設備或設施項目、數量、備註。合計和其他附件表格同寬。 */
const TENANT_REPAIR_COLUMN_WIDTHS = [100, 170, 60, 153.28] as const;
const TENANT_REPAIR_CELL_SIZE = 10;

/** 兩份附件簽署欄的席位：出租人、承租人，照公告的順序。annex-signature-fields.ts 依同一個順序放框。 */
export function leaseAnnexSigners(seats: readonly SeatView[]): SeatView[] {
  return (['party_a', 'party_b'] as const).flatMap((role) => seats.filter((seat) => seat.role === role));
}

function drawTwoPartySignatureBlock(w: Writer, fields: LeaseContractFields, seats: readonly SeatView[], heading: string, closing: string): void {
  drawSignatureBlock(
    w,
    leaseAnnexSigners(seats),
    (seat) =>
      seat.role === 'party_a'
        ? [`${LABELS.partyA}：${blank(fields.landlordName)}`, `Email：${blank(fields.landlordEmail)}`]
        : [`${LABELS.partyB}：${blank(fields.tenantName)}`, `Email：${blank(fields.tenantEmail)}`],
    { heading, closing },
  );
}

/** 畫附件一與附件三。回傳兩份附件簽署欄所在的頁（0-based）。 */
export function drawLeaseAnnexes(
  w: Writer,
  fields: LeaseContractFields,
  seats: readonly SeatView[],
  signingMethod: SigningMethod = 'online',
): { conditionAnnexPage: number; tenantRepairAnnexPage: number } {
  const equipment = contractEquipmentAnnex(fields);

  drawConditionAnnexTable(w, leaseConditionAnnexOf(fields.conditionAnnex, equipment), 'lease');
  drawTwoPartySignatureBlock(
    w,
    fields,
    seats,
    `${CONDITION_ANNEX_NUMBER}　${CONDITION_ANNEX_TITLE}　簽署欄`,
    conditionAnnexSigningDateLine(signingMethod, 'lease'),
  );
  const conditionAnnexPage = w.doc.getPageCount() - 1;

  const doc = renderTenantRepairAnnex(fields.tenantRepairAnnex, equipment, {
    lessorName: fields.landlordName,
    tenantName: fields.tenantName,
    signingMethod,
  });
  const table = { columns: doc.columns, widths: TENANT_REPAIR_COLUMN_WIDTHS, size: TENANT_REPAIR_CELL_SIZE };
  w.addPage();
  w.center(`${TENANT_REPAIR_ANNEX_NUMBER}　${doc.title}`, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(doc.letter, BODY_SIZE, { gapAfter: 12 });
  w.center(doc.scheduleTitle, 12, 8);
  w.text(doc.filledOnLine, BODY_SIZE, { gapAfter: 8 });
  w.tableRow(doc.columns, { head: true, widths: table.widths, size: table.size });
  for (const row of doc.rows) w.pagedTableRow(row, table);
  w.y -= 10;
  w.text('附註：', BODY_SIZE, { gapAfter: 2 });
  for (const note of doc.notes) w.text(note, BODY_SIZE, { gapAfter: 2 });
  drawTwoPartySignatureBlock(w, fields, seats, `${TENANT_REPAIR_ANNEX_NUMBER}　${doc.title}　簽署欄`, doc.signingDate);
  return { conditionAnnexPage, tenantRepairAnnexPage: w.doc.getPageCount() - 1 };
}
