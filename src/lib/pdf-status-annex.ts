// 現況確認附件頁的畫法（MIL-71）。版面常數在 pdf-layout.ts。
// 另起一頁：標題、說明、三欄表格（項目、狀態、備註），頁底固定一個執業人員簽署欄。
// 簽署欄的位置不隨表格長短移動，所以簽署區編輯器能用固定的預設落點（signature-layout.ts）。

import { TERMS } from './labels';
import {
  ANNEX_TITLE_GAP_AFTER,
  ANNEX_TITLE_SIZE,
  BODY_SIZE,
  SIGN_ROW_GAP_AFTER,
  STATUS_ANNEX_COLUMNS,
  STATUS_ANNEX_COLUMN_WIDTHS,
  STATUS_ANNEX_PAGE_TITLE,
  statusAnnexSignTop,
} from './pdf-layout';
import type { Writer } from './pdf';
import { STATUS_ANNEX_STATUS_LABELS, STATUS_ANNEX_UNFILLED_LABEL, STATUS_ANNEX_LEGAL_NAME, type StatusAnnex } from './status-annex';

/**
 * 附件頁的畫法選項。租賃與轉租合約不傳，維持原本的版面與文字。
 * 委託管理合約（MIL-238）傳自己的說明文字與狀態用字：公告附件的項目有「有無違建」這類，狀態不能都印「正常」「有瑕疵」。
 */
export interface StatusAnnexDrawOptions {
  /** 說明文字。沒傳用租賃的說明。 */
  intro?: string;
  /** 一列的狀態文字。沒傳用共用的狀態用字。 */
  statusText?: (row: StatusAnnex['rows'][number]) => string;
  /**
   * 表格排不下時接到下一頁、每頁重畫表頭（#1313，委託管理範本 v5 的長備註）。簽章欄仍固定在最後一頁的頁底，每一頁的表格都停在簽章欄上方。
   * 沒傳或 false：全部排在同一頁，備註字數上限讓它一定放得下（租賃、轉租與委託管理 v4 以下的版面不變）。
   */
  paginate?: boolean;
}

/**
 * @param signerLines 頁底簽署欄「簽章：」之前的兩行資料：執業人員的姓名與法定稱謂、執業主體。
 * @param parties 說明文字裡填寫與同意的當事人稱呼。範本新版傳法定稱謂，沒傳是「甲方」「乙方」（MIL-204）。
 */
export function drawStatusAnnex(
  w: Writer,
  annex: StatusAnnex,
  signerLines: readonly [string, string],
  parties: { partyA: string; partyB: string } = { partyA: TERMS.partyA, partyB: TERMS.partyB },
  options: StatusAnnexDrawOptions = {},
): void {
  const widths = STATUS_ANNEX_COLUMN_WIDTHS;
  w.addPage();
  w.center(`附件　${STATUS_ANNEX_PAGE_TITLE}`, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(
    options.intro ??
      `本附件為本契約之一部分，即${STATUS_ANNEX_LEGAL_NAME}，記載租賃住宅交屋時之現況，由${parties.partyA}填寫，經${parties.partyB}同意，並由執業人員簽章。`,
    BODY_SIZE,
    { gapAfter: 8 },
  );
  w.tableRow(STATUS_ANNEX_COLUMNS, { head: true, widths });
  for (const row of annex.rows) {
    const status = options.statusText
      ? options.statusText(row)
      : row.status === null
        ? STATUS_ANNEX_UNFILLED_LABEL
        : STATUS_ANNEX_STATUS_LABELS[row.status];
    const cells = [row.label, status, row.note.trim() || '—'];
    if (options.paginate && w.y - w.rowHeight(cells, BODY_SIZE, widths) < statusAnnexSignTop()) {
      w.addPage();
      w.tableRow(STATUS_ANNEX_COLUMNS, { head: true, widths });
    }
    w.tableRow(cells, { widths });
  }

  // 頁底固定的執業人員簽署欄
  w.y = statusAnnexSignTop();
  for (const line of signerLines) w.text(line, BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
  w.text('簽章：', BODY_SIZE);
}
