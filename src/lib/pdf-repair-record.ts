// 轉租的修繕紀錄 PDF 的畫法（#1036，ADR-0100 決議 5）。業者匯出後寄給承租人。
// 內容是承租人看得到的版本：沒有內部備註，費用與付款方只在付款方或墊付人是承租人時出現（呼叫端先用 withholdCostForLessee 濾過）。
// 平台只記錄，不判斷期限是否相當，也不判斷費用該由誰負擔，文件上不寫這類判斷的說法。

import { REPAIR_PAYER_LABELS, REPAIR_STATE_LABELS } from './labels/repair-labels';
import { createPdfWriter } from './pdf';
import { BODY_SIZE, MARGIN, PAGE_W } from './pdf-layout';
import type { RepairRecord } from './repairs/types';

export const REPAIR_RECORD_PDF_TITLE = '修繕紀錄';
export const REPAIR_RECORD_COLUMNS = ['報修日', '部位', '內容', '狀態', '處理結果'] as const;
/** 五欄寬度合計＝版心寬（PAGE_W - MARGIN * 2）。 */
export const REPAIR_RECORD_COLUMN_WIDTHS = [64, 62, 150, 52, 155.28] as const;
const CELL_SIZE = 10;
export const REPAIR_RECORD_FOOTER_NOTE = '本文件由平台依修繕紀錄產出，平台只記錄，不判斷期限是否相當，也不判斷費用該由誰負擔。';

export interface RepairRecordPdfInput {
  caseTitle: string;
  operatorName: string;
  /** 匯出日，YYYY-MM-DD（台北日期）。 */
  exportedOn: string;
  /** 新的在前或舊的在前都可以，這裡照給的順序畫。 */
  records: readonly RepairRecord[];
}

/** 「處理結果」欄的文字。完成：完成日、費用、付款方。取消：原因。其他：空。 */
export function repairOutcomeText(record: RepairRecord): string {
  if (record.state === 'completed') {
    const parts = [`完成日 ${record.completedOn ?? '未填'}`];
    if (record.cost !== null) parts.push(`費用 ${record.cost} 元`);
    if (record.payer !== null) parts.push(`付款方 ${REPAIR_PAYER_LABELS[record.payer]}`);
    if (record.advancedBy !== null) parts.push(`墊付人 ${REPAIR_PAYER_LABELS[record.advancedBy]}`);
    return parts.join('；');
  }
  if (record.state === 'cancelled') return record.cancelReason.trim() === '' ? '已取消' : `取消原因：${record.cancelReason}`;
  return '—';
}

export function repairRecordRow(record: RepairRecord): string[] {
  return [
    record.reportedOn,
    record.location.trim() === '' ? '未填' : record.location,
    record.description,
    REPAIR_STATE_LABELS[record.state],
    repairOutcomeText(record),
  ];
}

export async function renderRepairRecordPdf(input: RepairRecordPdfInput): Promise<Uint8Array> {
  const w = await createPdfWriter();
  // 同一天、同樣內容的 PDF 位元組相同（SHA-256 相同）：防重複寄送靠它比對。pdf-lib 預設把建立與修改時間寫成現在
  const stamp = new Date(`${input.exportedOn}T00:00:00+08:00`);
  w.doc.setCreationDate(stamp);
  w.doc.setModificationDate(stamp);
  w.center(REPAIR_RECORD_PDF_TITLE, 16, 8);
  w.text(`租賃標的：${input.caseTitle}`, BODY_SIZE, { gapAfter: 2, strict: true });
  w.text(`出租人：${input.operatorName}`, BODY_SIZE, { gapAfter: 2, strict: true });
  w.text(`匯出日：${input.exportedOn}　共 ${input.records.length} 筆`, BODY_SIZE, { gapAfter: 8 });
  const table = { columns: REPAIR_RECORD_COLUMNS, widths: REPAIR_RECORD_COLUMN_WIDTHS, size: CELL_SIZE };
  w.tableRow(REPAIR_RECORD_COLUMNS, { head: true, widths: table.widths, size: table.size });
  for (const record of input.records) w.pagedTableRow(repairRecordRow(record), table);
  w.y -= 10;
  w.text(REPAIR_RECORD_FOOTER_NOTE, 9, { strict: true });
  w.footer(`${REPAIR_RECORD_PDF_TITLE}　${input.caseTitle}`.slice(0, Math.floor((PAGE_W - MARGIN * 2) / 9)));
  return w.doc.save();
}
