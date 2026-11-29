import { blank } from '../contract-clauses';
import { MARGIN, BODY_SIZE, SIGN_BLOCK_TOP_GAP, SIGN_HEADING_GAP_AFTER, SIGN_HEADING_SIZE, SIGN_ROW_GAP_AFTER, SIGN_STAMP_BLANK, SIGNATURE_PRINT_ORDER } from '../pdf-layout';
import { defaultFieldRect } from '../signature-layout';
import { formatTaiwanTime } from '../signature-records/view';
import { createPdfWriter, PDF_PAGE_SIZE, type Writer } from '../pdf';
import type { SignatureField } from '../types';
import { REPAIR_RESPONSIBILITY_LABELS } from '../types';
import type { CertificateContent } from './types';

// 點交證明的 PDF（MIL-138 段二決定 9）。版面共用合約 PDF 的寫入器、字型與簽署欄的版面常數，
// 簽署欄一律另起一頁排在最後，所以內容多長都不影響簽名框的落點。
// 文件上用法定稱謂（出租人、承租人、包租業、執業人員），不印「甲方」「乙方」。

export const CERTIFICATE_TITLE = '點交證明';
/** 條例第 32 條第 1 項第 4 款的文件名稱。 */
export const CERTIFICATE_STATUTORY_NAME = '屋況與附屬設備點交證明文件';
/** 簽署欄的標題。證明不是契約，不用「立契約書人」。 */
export const CERTIFICATE_SIGNATURE_HEADING = '簽章人';

export const INSPECTION_KIND_TEXT = { move_in: '入住點交', move_out: '退租點交' } as const;

const METER_COLUMNS = ['項目', '度數'] as const;
const METER_WIDTHS = [160, 323.28] as const;
const ROW_COLUMNS = ['序號', '項目', '數量', '修繕責任', '點交時的狀態', '備註'] as const;
const ROW_WIDTHS = [36, 118, 36, 62, 100, 131.28] as const;
// 照片兩列一組：第一列序號、對應設備、說明與檔名，第二列整列寬放雜湊值。
// 為什麼：字型的排版在「只有拉丁字母與數字」的片段，pdf 抽出文字時數字會變成別的字。雜湊與檔名是證據，必須能搜尋與複製，
// 所以每個片段前面都放中文標示，而且雜湊要在一行內放完（斷行後的後半段沒有中文，會抽錯）。
// 8 號字的 64 位十六進位加標示約 330 點，版心寬 483 點，放得下。
const PHOTO_COLUMNS = ['序號', '對應設備', '說明與檔名'] as const;
const PHOTO_WIDTHS = [32, 100, 351.28] as const;
const PHOTO_HASH_WIDTHS = [483.28] as const;
const PHOTO_SIZE = 8;

/** 簽署欄的一個席位。`slot` 是規則列的 rule_id，同一個角色有多位時（多位承租人）後面的加序號。 */
export interface CertificatePdfSeat {
  slot: string;
  role: 'party_a' | 'party_b' | 'practitioner';
  /** 當事人的姓名，頁首的當事人列用。專任管理人員沒有。 */
  name?: string;
  /** 「簽章：」之前的兩行資料：稱謂加姓名，以及 Email 或執業主體。 */
  lines: readonly [string, string];
}

export interface CertificatePdfInput {
  content: CertificateContent;
  /** 頁首的當事人列，例如「出租人：林屋主」。沒有姓名時由呼叫端放底線。 */
  partyLines: readonly string[];
  /** 簽署序列，依簽署順序排列。 */
  seats: readonly CertificatePdfSeat[];
}

export interface CertificatePdfPages {
  pageCount: number;
  /** 簽署欄所在的頁碼（0-based），一定是最後一頁。 */
  signaturePage: number;
}

function drawTable(
  w: Writer,
  columns: readonly string[],
  widths: readonly number[],
  rows: readonly (readonly string[])[],
  size = BODY_SIZE,
): void {
  const head = () => w.tableRow(columns, { head: true, widths, size });
  if (w.y - w.rowHeight(columns, size, widths) * 2 < MARGIN) w.addPage();
  head();
  for (const cells of rows) {
    if (w.y - w.rowHeight(cells, size, widths) < MARGIN) {
      w.addPage();
      head();
    }
    w.tableRow(cells, { widths, size });
  }
}

const meterText = (value: number | null) => (value === null ? '未記錄' : String(value));
const sideText = { lessor_side: '出租人', lessee_side: '承租人' } as const;

function drawBody(w: Writer, input: CertificatePdfInput): void {
  const { content } = input;
  const kindText = INSPECTION_KIND_TEXT[content.inspection.kind];
  w.center(CERTIFICATE_TITLE, 20, 4);
  w.center(`${CERTIFICATE_STATUTORY_NAME}（${kindText}）`, 12, 10);
  w.text(`物件：${blank(content.caseTitle)}`, BODY_SIZE, { gapAfter: 2 });
  for (const line of input.partyLines) w.text(line, BODY_SIZE, { gapAfter: 2 });
  w.text(`點交日期：${blank(content.inspection.inspectedOn)}`, BODY_SIZE, { gapAfter: 2 });
  if (content.inspection.submittedAt) {
    w.text(`出租人送出時間：${formatTaiwanTime(content.inspection.submittedAt)}`, BODY_SIZE, { gapAfter: 2 });
  }
  if (content.inspection.confirmedAt) {
    w.text(`承租人確認完成時間：${formatTaiwanTime(content.inspection.confirmedAt)}`, BODY_SIZE, { gapAfter: 2 });
  }
  if (content.inspection.deemedCompletedAt) {
    w.text(
      `出租人標記視為完成點交的時間：${formatTaiwanTime(content.inspection.deemedCompletedAt)}（依催告，平台只記錄，不判定法律效果）`,
      BODY_SIZE,
      { gapAfter: 2 },
    );
  }
  w.text(`本證明依上列${kindText}紀錄產出。紀錄內容在產出當時固定，之後新增的補充紀錄不在本證明內。`, BODY_SIZE, { gapAfter: 10 });

  w.text('一、水電瓦斯表度數', 12, { gapAfter: 4 });
  drawTable(w, METER_COLUMNS, METER_WIDTHS, [
    ['電表', meterText(content.meters.electricity)],
    ['瓦斯表', meterText(content.meters.gas)],
    ['水表', meterText(content.meters.water)],
  ]);
  w.y -= 10;

  w.text('二、附屬設備逐列狀態', 12, { gapAfter: 4 });
  if (content.rows.length === 0) {
    w.text('本次點交沒有附屬設備。', BODY_SIZE, { gapAfter: 10 });
  } else {
    drawTable(
      w,
      ROW_COLUMNS,
      ROW_WIDTHS,
      content.rows.map((r) => [
        String(r.rowNo + 1),
        r.name,
        String(r.quantity),
        REPAIR_RESPONSIBILITY_LABELS[r.repair],
        r.condition || '—',
        r.note || '—',
      ]),
    );
    w.y -= 10;
  }

  w.text('三、照片與檔案雜湊', 12, { gapAfter: 4 });
  if (content.photos.length === 0) {
    w.text('本次點交沒有照片。', BODY_SIZE, { gapAfter: 10 });
  } else {
    const rowName = (rowNo: number | null) => {
      if (rowNo === null) return '—';
      const row = content.rows.find((r) => r.rowNo === rowNo);
      return row ? `${rowNo + 1}　${row.name}` : String(rowNo + 1);
    };
    w.tableRow(PHOTO_COLUMNS, { head: true, widths: PHOTO_WIDTHS });
    content.photos.forEach((p, i) => {
      const cells = [
        String(i + 1),
        rowName(p.rowNo),
        [p.supplementId ? '（補充紀錄）' : '', p.caption, `檔名：${p.fileName}`].filter(Boolean).join(' '),
      ];
      const hash = [`雜湊值：${p.sha256}`];
      // 一組兩列不拆開：放不下就換頁，並重畫表頭
      if (w.y - w.rowHeight(cells, BODY_SIZE, PHOTO_WIDTHS) - w.rowHeight(hash, PHOTO_SIZE, PHOTO_HASH_WIDTHS) < MARGIN) {
        w.addPage();
        w.tableRow(PHOTO_COLUMNS, { head: true, widths: PHOTO_WIDTHS });
      }
      w.tableRow(cells, { widths: PHOTO_WIDTHS });
      w.tableRow(hash, { widths: PHOTO_HASH_WIDTHS, size: PHOTO_SIZE });
    });
    w.y -= 10;
  }

  w.text('四、點交紀錄說明與補充紀錄', 12, { gapAfter: 4 });
  w.text(`點交紀錄說明：${content.inspection.note.trim() || '無'}`, BODY_SIZE, { gapAfter: 4 });
  if (content.supplements.length === 0) {
    w.text('產出時沒有補充紀錄。', BODY_SIZE, { gapAfter: 8 });
  } else {
    content.supplements.forEach((s, i) => {
      const stance = s.stance === 'disagree' ? '，承租人表示不同意點交內容' : '';
      w.text(`補充 ${i + 1}（${sideText[s.authorSide]}，${formatTaiwanTime(s.createdAt)}${stance}）：${s.body}`, BODY_SIZE, { indent: 14, gapAfter: 4 });
    });
    w.y -= 4;
  }
}

/** 簽署欄的印列順序（甲方、乙方、執業人員），同角色保留簽署順序。排版順序與 pdf-layout.ts 的 signatureBlockLayout 一致。 */
function printedOrder(seats: readonly CertificatePdfSeat[]): CertificatePdfSeat[] {
  return SIGNATURE_PRINT_ORDER.flatMap((role) => seats.filter((s) => s.role === role));
}

function drawSignatureBlock(w: Writer, seats: readonly CertificatePdfSeat[]): void {
  w.addPage();
  w.y -= SIGN_BLOCK_TOP_GAP;
  w.text(CERTIFICATE_SIGNATURE_HEADING, SIGN_HEADING_SIZE, { gapAfter: SIGN_HEADING_GAP_AFTER });
  for (const seat of printedOrder(seats)) {
    for (const line of seat.lines) w.text(line, BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
    w.text('簽章：', BODY_SIZE, { gapAfter: SIGN_STAMP_BLANK });
  }
  w.text('簽署日期以電子簽署完成日為準', BODY_SIZE);
}

/** 簽署欄能放的席位上限：一頁放得下的列數。超過時簽署欄會溢出本頁，簽名框落點不再準確。 */
export const MAX_SIGNATURE_SEATS = 6;

export async function generateCertificatePdf(
  input: CertificatePdfInput,
): Promise<{ pdf: Uint8Array; pages: CertificatePdfPages }> {
  if (input.seats.length > MAX_SIGNATURE_SEATS) {
    throw new RangeError(`點交證明的簽署欄最多 ${MAX_SIGNATURE_SEATS} 個席位，收到 ${input.seats.length} 個`);
  }
  const w = await createPdfWriter();
  drawBody(w, input);
  drawSignatureBlock(w, input.seats);
  const pdf = await w.doc.save();
  const pageCount = w.doc.getPageCount();
  return { pdf, pages: { pageCount, signaturePage: pageCount - 1 } };
}

/**
 * 每個席位的簽名框：落在簽署欄「簽章：」旁。座標是頁面比例（0..1），與合約的簽署區域同一個形狀。
 * `slot` 是席位的 rule_id，多位承租人的後幾位帶序號。簽署模組依 `signer` 角色把框交給對應的簽署人。
 */
export function certificateSignatureFields(
  seats: readonly CertificatePdfSeat[],
  signaturePage: number,
): SignatureField[] {
  const blockSeats = seats.map((s) => ({ role: s.role, slot: s.slot }));
  return seats.map((seat) => {
    const rect = defaultFieldRect({
      signer: seat.role,
      slot: seat.slot,
      seats: blockSeats,
      page: signaturePage,
      signaturePage,
      existing: [],
    });
    return { id: seat.slot, signer: seat.role, slot: seat.slot, page: signaturePage, ...rect };
  });
}

export const CERTIFICATE_PAGE_SIZE = PDF_PAGE_SIZE;
