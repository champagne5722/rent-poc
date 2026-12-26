import { PDFContext, PDFDocument, PDFFont, PDFName, PDFPage, PDFRawStream, rgb, type PDFRef } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import fs from 'fs';
import path from 'path';
import type { EquipmentAnnexRow, LeaseContractFields } from './types';
import { REPAIR_RESPONSIBILITY_LABELS } from './types';
import { PRACTITIONER_TITLE, TERMS, partyLabels, signerRoleTitle } from './labels';

// 條款全文與條號集中在 contract-clauses.ts：wizard 也要顯示同一組條號與勾選條款。
import { blank, buildContractClauses, documentNameOfBound, documentUsesStatutoryTitles, leaseClauseTerms, usesEquipmentAnnex, usesLeaseNotice } from './contract-clauses';
import { contractEquipmentAnnex } from './equipment';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import type { SigningMethod } from './signing-module/provider';
import { PARTY_ONLY_SEATS, evaluateRouting, printOrder, type SeatView } from './signature-routing';
import { drawLeaseAnnexes } from './pdf-lease-annexes';
import { drawStatusAnnex } from './pdf-status-annex';
import { drawLayoutDiagramPage } from './pdf-layout-diagram';
import { layoutDiagramCaption, layoutDiagramPageRequired, type LayoutDiagramPrint } from './lease-premises/layout-diagram-page';
import type { StatusAnnex } from './status-annex';
// 版面常數集中在 pdf-layout.ts：簽署區編輯器要用同一組數字推簽名欄的預設落點。
import {
  ANNEX_CELL_PAD_X,
  ANNEX_CELL_PAD_Y,
  ANNEX_COLUMNS,
  ANNEX_COLUMN_WIDTHS,
  ANNEX_TITLE,
  ANNEX_TITLE_GAP_AFTER,
  ANNEX_TITLE_SIZE,
  BODY_SIZE,
  FOOTER_SIZE,
  FOOTER_Y,
  LINE_GAP,
  MARGIN,
  PAGE_H,
  PAGE_W,
  SIGN_BLOCK_TOP_GAP,
  SIGN_HEADING_GAP_AFTER,
  SIGN_HEADING_SIZE,
  SIGN_ROW_GAP_AFTER,
  SIGN_STAMP_BLANK,
  SIGNATURE_BLOCK_HEADING,
  type PdfPageMap,
} from './pdf-layout';

// 兩方租賃合約的稱謂從標籤對照表取（MIL-122）。
const LEASE = partyLabels('lease');

let fontBytesCache: Buffer | null = null;
export function loadFontBytes(): Buffer {
  if (!fontBytesCache) {
    // 用 TTF 而非 OTF：pdf-lib 對 CFF（OTF）做 subset 會缺字（踩坑記錄見整合筆記）
    fontBytesCache = fs.readFileSync(path.join(process.cwd(), 'assets/fonts/NotoSansTC-Regular.ttf'));
  }
  return fontBytesCache;
}

/** `strictWrap` 不放在行首的字：英數字與半形符號、收尾標點、底線。 */
const NOT_AT_LINE_START = /[\x20-\x7e，。、；：？）」＿]/;

const textWidthCache = new Map<string, number>();
const TEXT_WIDTH_CACHE_MAX = 200_000;

export class Writer {
  doc: PDFDocument;
  font: PDFFont;
  page!: PDFPage;
  y = 0;

  constructor(doc: PDFDocument, font: PDFFont) {
    this.doc = doc;
    this.font = font;
    this.addPage();
  }

  addPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN;
  }

  ensure(height: number) {
    if (this.y - height < MARGIN) this.addPage();
  }

  /**
   * 文字寬度。同一個字型檔量同一段文字、同一字級，結果永遠相同，所以整個程序共用（#845）。
   * 斷行每多一個字就重排整行，條款全文每份文件都一樣，快取後第二份起幾乎不必再排版。
   */
  textWidth(text: string, size: number): number {
    const key = `${size}|${text}`;
    let width = textWidthCache.get(key);
    if (width === undefined) {
      width = this.font.widthOfTextAtSize(text, size);
      if (textWidthCache.size >= TEXT_WIDTH_CACHE_MAX) textWidthCache.clear();
      textWidthCache.set(key, width);
    }
    return width;
  }

  // 以逐字量測斷行（中文為主的內文，逐字換行即可）
  wrap(text: string, size: number, maxWidth: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const ch of text) {
      if (ch === '\n') {
        lines.push(line);
        line = '';
        continue;
      }
      const test = line + ch;
      if (this.textWidth(test, size) > maxWidth && line !== '') {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    lines.push(line);
    return lines;
  }

  /**
   * 避頭點的斷行：英數字、收尾標點與底線不排在行首，往前找可以斷的字。整行都不能斷時才硬斷。
   * 英數字排在行首時，這個字型的字距會變寬，文字會超出表格。既有文件用 `wrap`，版面不變。
   */
  strictWrap(text: string, size: number, maxWidth: number): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split('\n')) {
      let chars = [...paragraph];
      for (;;) {
        let end = 0;
        let line = '';
        while (end < chars.length && (end === 0 || this.textWidth(line + chars[end], size) <= maxWidth)) line += chars[end++];
        if (end === chars.length) break;
        let at = end;
        while (at > 0 && NOT_AT_LINE_START.test(chars[at])) at--;
        if (at === 0) at = end;
        lines.push(chars.slice(0, at).join(''));
        chars = chars.slice(at);
      }
      lines.push(chars.join(''));
    }
    return lines;
  }

  text(text: string, size = BODY_SIZE, opts: { indent?: number; gapAfter?: number; strict?: boolean } = {}) {
    const indent = opts.indent ?? 0;
    const maxWidth = PAGE_W - MARGIN * 2 - indent;
    for (const line of opts.strict ? this.strictWrap(text, size, maxWidth) : this.wrap(text, size, maxWidth)) {
      this.ensure(size + LINE_GAP);
      this.page.drawText(line, {
        x: MARGIN + indent,
        y: this.y - size,
        size,
        font: this.font,
        color: rgb(0.1, 0.1, 0.1),
      });
      this.y -= size + LINE_GAP;
    }
    this.y -= opts.gapAfter ?? 0;
  }

  /** 表格一列的高度：每格逐字斷行後取最高的一格。欄寬預設是設備附件的四欄。 */
  rowHeight(cells: readonly string[], size = BODY_SIZE, widths: readonly number[] = ANNEX_COLUMN_WIDTHS): number {
    const maxLines = Math.max(
      ...cells.map((cell, i) => this.wrap(cell, size, widths[i] - ANNEX_CELL_PAD_X * 2).length)
    );
    return maxLines * (size + LINE_GAP) - LINE_GAP + ANNEX_CELL_PAD_Y * 2;
  }

  /** 畫一列表格（含格線），列高由內容決定；呼叫端負責換頁。 */
  tableRow(cells: readonly string[], opts: { head?: boolean; size?: number; widths?: readonly number[] } = {}) {
    const size = opts.size ?? BODY_SIZE;
    const widths = opts.widths ?? ANNEX_COLUMN_WIDTHS;
    const height = this.rowHeight(cells, size, widths);
    const bottom = this.y - height;
    let x = MARGIN;
    cells.forEach((cell, i) => {
      const width = widths[i];
      this.page.drawRectangle({
        x,
        y: bottom,
        width,
        height,
        borderWidth: 0.5,
        borderColor: rgb(0.6, 0.6, 0.6),
        color: opts.head ? rgb(0.94, 0.94, 0.94) : undefined,
      });
      let textY = this.y - ANNEX_CELL_PAD_Y - size;
      for (const line of this.wrap(cell, size, width - ANNEX_CELL_PAD_X * 2)) {
        this.page.drawText(line, {
          x: x + ANNEX_CELL_PAD_X,
          y: textY,
          size,
          font: this.font,
          color: rgb(0.1, 0.1, 0.1),
        });
        textY -= size + LINE_GAP;
      }
      x += width;
    });
    this.y = bottom;
  }

  /**
   * 畫一列內容可能很長的表格列：本頁放不下就換頁並重畫表頭，一頁也放不下就把這一列切成幾段接續，文字不會畫到頁外。
   */
  pagedTableRow(cells: readonly string[], opts: { columns: readonly string[]; widths: readonly number[]; size?: number }) {
    const { columns, widths, size = BODY_SIZE } = opts;
    const newPage = () => {
      this.addPage();
      this.tableRow(columns, { head: true, widths, size });
    };
    let rest = cells.map((cell, i) => this.strictWrap(cell, size, widths[i] - ANNEX_CELL_PAD_X * 2));
    if (this.y - this.rowHeight(rest.map((lines) => lines.join('\n')), size, widths) < MARGIN) newPage();
    while (rest.some((lines) => lines.length > 0)) {
      const fits = Math.max(1, Math.floor((this.y - MARGIN - ANNEX_CELL_PAD_Y * 2 + LINE_GAP) / (size + LINE_GAP)));
      this.tableRow(rest.map((lines) => lines.slice(0, fits).join('\n')), { widths, size });
      rest = rest.map((lines) => lines.slice(fits));
      if (rest.some((lines) => lines.length > 0)) newPage();
    }
  }

  /** 在每一頁的頁尾印同一行字。全部內容畫完之後呼叫。 */
  footer(text: string) {
    const width = this.textWidth(text, FOOTER_SIZE);
    for (const page of this.doc.getPages()) {
      page.drawText(text, { x: (PAGE_W - width) / 2, y: FOOTER_Y, size: FOOTER_SIZE, font: this.font, color: rgb(0.1, 0.1, 0.1) });
    }
  }

  center(text: string, size: number, gapAfter = 0) {
    this.ensure(size + LINE_GAP);
    const w = this.textWidth(text, size);
    this.page.drawText(text, {
      x: (PAGE_W - w) / 2,
      y: this.y - size,
      size,
      font: this.font,
      color: rgb(0.1, 0.1, 0.1),
    });
    this.y -= size + LINE_GAP + gapAfter;
  }
}

let fontStreamCache: Uint8Array | null = null;
/**
 * 內嵌字型壓縮後的位元組，整個程序只算一次（#845）。
 * 字型整個內嵌（subset: false，原因見 docs/dottedsign-integration.md），約 7 MB。pdf-lib 每份 PDF 存檔時都重新壓縮它，
 * 本機約 340 毫秒、CI 約 1 秒以上，佔一份 PDF 產生時間的九成。位元組不會變，所以共用壓縮結果。
 */
function compressedFontBytes(): Uint8Array {
  if (!fontStreamCache) fontStreamCache = PDFContext.create().flateStream(loadFontBytes()).getContents();
  return fontStreamCache;
}

/** 讓這份文件的字型資料流直接用共用的壓縮結果，不再讓 pdf-lib 存檔時重壓。輸出的 PDF 與原本逐位元相同。 */
function shareCompressedFontStream(font: PDFFont): void {
  const embedder = (font as unknown as { embedder: { embedFontStream: (context: PDFContext) => Promise<PDFRef> } }).embedder;
  embedder.embedFontStream = async (context) =>
    context.register(PDFRawStream.of(context.obj({ Filter: PDFName.of('FlateDecode') }), compressedFontBytes()));
}

/** 建一份空白 PDF 與寫入器（內嵌 Noto Sans TC）。寫入器建好時已有第一頁。 */
export async function createPdfWriter(): Promise<Writer> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(loadFontBytes(), { subset: false });
  shareCompressedFontStream(font);
  return new Writer(doc, font);
}

/**
 * 設備附件頁（ADR-0008）：另起一頁，表格欄位＝項目／數量／修繕責任／備註。
 * 列數多到一頁放不下就續頁並重畫表頭。
 */
function drawEquipmentAnnex(w: Writer, rows: EquipmentAnnexRow[], terms: { a: string; b: string }): void {
  w.addPage();
  w.center(`附件　${ANNEX_TITLE}`, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(`本附件為本契約之一部分，所列設備由${terms.a}於交屋時點交予${terms.b}使用。`, BODY_SIZE, { gapAfter: 8 });
  w.tableRow(ANNEX_COLUMNS, { head: true });
  for (const row of rows) {
    const cells = [row.name, String(row.quantity), REPAIR_RESPONSIBILITY_LABELS[row.repair], row.note || '—'];
    if (w.y - w.rowHeight(cells) < MARGIN) {
      w.addPage();
      w.tableRow(ANNEX_COLUMNS, { head: true });
    }
    w.tableRow(cells);
  }
}

/** 規則列沒有指定附件頁簽章席位時（不該發生）用的席位，只提供稱謂文字。 */
const UNSPECIFIED_PRACTITIONER_SEAT: SeatView = {
  ruleId: '',
  role: 'practitioner',
  label: PRACTITIONER_TITLE,
  fullLabel: PRACTITIONER_TITLE,
  areaLabel: PRACTITIONER_TITLE,
};

/** 依簽署序列取要印的席位，順序是印列順序（甲方、乙方、執業人員），與簽署順序無關。 */
function printedSeats(fields: LeaseContractFields): SeatView[] {
  const evaluation = evaluateRouting(fields.routing);
  return printOrder(evaluation.ok ? evaluation.seats : PARTY_ONLY_SEATS);
}

/**
 * 執業人員簽署欄「簽章：」之前的兩行資料：姓名與法定稱謂、執業主體，不印證號（ADR-0018 決議 14）。
 * 尚未指派時姓名與執業主體留底線。已指派時印登錄的姓名、法定稱謂與執業主體（MIL-69）。
 */
export function practitionerBlockLines(seat: SeatView, practitioner: PrintedPractitioner | undefined): [string, string] {
  const titleText = practitioner?.title ?? seat.practitionerTitle;
  const title = titleText ? `（${titleText}）` : '';
  return [
    `${PRACTITIONER_TITLE}：${blank(practitioner?.name)}${title}`,
    `執業主體：${blank(practitioner?.entityName)}`,
  ];
}

/**
 * 畫簽署欄（「立契約書人」以下）：另起一頁，依印列順序每個席位三行（兩行資料、一行簽章）。
 * 排版順序被 pdf-layout.ts 的 signatureBlockLayout() 重走一遍以推出預設落點，改這裡要一起改。
 * 各種合約共用，差別只在當事人兩行的內容（`linesOf` 回傳）。附件的簽署欄另傳標題與結尾文字（`texts`）。
 */
export function drawSignatureBlock(
  w: Writer,
  seats: readonly SeatView[],
  linesOf: (seat: SeatView) => [string, string],
  texts: { heading: string; closing: string } = {
    heading: SIGNATURE_BLOCK_HEADING,
    closing: '中華民國　簽約日期以電子簽署完成日為準',
  },
): void {
  w.addPage();
  w.y -= SIGN_BLOCK_TOP_GAP;
  w.text(texts.heading, SIGN_HEADING_SIZE, { gapAfter: SIGN_HEADING_GAP_AFTER });
  for (const seat of seats) {
    for (const line of linesOf(seat)) {
      w.text(line, BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
    }
    w.text('簽章：', BODY_SIZE, { gapAfter: SIGN_STAMP_BLANK });
  }
  w.text(texts.closing, BODY_SIZE);
}

/**
 * 一個簽署欄「簽章：」之前的兩行資料。
 * 當事人印稱謂、姓名與 Email。執業人員印姓名與法定稱謂、執業主體，不印證號（ADR-0018 決議 14）。
 * 執業人員尚未指派時姓名與執業主體留底線。已指派時印登錄的姓名、法定稱謂與執業主體（MIL-69）。
 */
function signatureBlockLines(
  seat: SeatView,
  fields: LeaseContractFields,
  practitioner: PrintedPractitioner | undefined
): [string, string] {
  // 範本 v3 起印法定稱謂；v2 以下維持「甲方（出租人）」（MIL-204）。舊版寫法不讀席位的稱謂，席位已改成法定稱謂（MIL-232）
  const legacyLabels = partyLabels('lease');
  const legacyPartyTitle = (role: 'party_a' | 'party_b') => (role === 'party_a' ? legacyLabels.partyAFull : legacyLabels.partyBFull);
  const statutory = documentUsesStatutoryTitles('lease', fields);
  const partyTitle = (role: 'party_a' | 'party_b') => (statutory ? signerRoleTitle(role, 'lease') : legacyPartyTitle(role));
  if (seat.role === 'party_a') {
    return [`${partyTitle('party_a')}：${blank(fields.landlordName)}`, `Email：${blank(fields.landlordEmail)}`];
  }
  if (seat.role === 'party_b') {
    return [`${partyTitle('party_b')}：${blank(fields.tenantName)}`, `Email：${blank(fields.tenantEmail)}`];
  }
  return practitionerBlockLines(seat, practitioner);
}

/** 另存於合約欄位以外的內容。現況確認附件存在合約欄位，由呼叫端決定要不要印（statusAnnexOf）。 */
export interface LeasePdfAttachments {
  /** 要印的現況確認附件。null 或沒有帶代表不印附件頁。 */
  statusAnnex?: StatusAnnex | null;
  /** 交付契約全文的日期（MIL-242）。範本 v5 起的審閱期條文印它。 */
  reviewDeliveredOn?: string | null;
  /** 簽署方式。範本 v7 起效力條依它寫作成方式（#1335），沒有帶時是線上。v6 以下不看。 */
  signingMethod?: SigningMethod;
  /**
   * 位置格局示意圖（#1337）。契約欄位決定要不要印這一頁（layoutDiagramPageRequired）：要印時必須帶圖，沒有帶就丟 LayoutDiagramMissingError，
   * 不印出空白框。算頁數與頁面地圖帶 'measure'（有這一頁、不畫圖）。不必印這一頁時帶了也不印。
   */
  layoutDiagram?: LayoutDiagramPrint;
}

/**
 * 產出租賃契約書，同時回報頁面地圖（簽名頁與現況確認附件頁的頁碼）。
 * 頁序：本文、簽署欄、設備附件（範本 v7 起是附件一與附件三）、現況確認附件、位置格局示意圖（#1337，出租一部分時）。附件都排在簽署欄之後，所以不影響簽署欄落點；
 * 位置格局示意圖在最後，所以簽名頁與附件頁的頁碼都不變。
 *
 * @param practitioners 已指派的執業人員，以席位 rule_id 為鍵。沒有的席位留底線。兩方合約不需要。
 */
export async function generateContractPdfWithPages(
  fields: LeaseContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>> = {},
  attachments: LeasePdfAttachments = {}
): Promise<{ pdf: Uint8Array; pages: PdfPageMap }> {
  const w = await createPdfWriter();

  // 範本 v3 起標題用法定文件名，當事人與條文用法定稱謂；v2 以下維持原文（MIL-204）
  const statutory = documentUsesStatutoryTitles('lease', fields);
  const shortA = statutory ? LEASE.partyA : TERMS.partyA;
  const shortB = statutory ? LEASE.partyB : TERMS.partyB;
  w.center(statutory ? documentNameOfBound('lease', fields) : '房屋租賃契約書', 20, 10);
  w.text(
    `${LEASE.partyA}：${blank(fields.landlordName)}（以下簡稱${shortA}）\n${LEASE.partyB}：${blank(
      fields.tenantName
    )}（以下簡稱${shortB}）`,
    BODY_SIZE,
    { gapAfter: 6 }
  );
  w.text('茲因房屋租賃事宜，雙方合意訂立本契約，約款如下：', BODY_SIZE, { gapAfter: 10 });

  // 條款區：範本條款＋建約時勾選的選用條款快照，條號連號（見 contract-clauses.ts）
  for (const clause of buildContractClauses(fields, attachments.reviewDeliveredOn, attachments.signingMethod)) {
    w.text(clause.title, 12, { gapAfter: 2 });
    w.text(clause.body, BODY_SIZE, { indent: 14, gapAfter: 8 });
  }

  // 簽署欄：依簽署序列的席位印 N 列（ADR-0018 決議 14），只印身分資料與簽章提示文字；
  // 實際簽名位置由房東在簽署區域編輯器拖放決定（見 docs/adr/0004）。
  // 這段的排版順序被 pdf-layout.ts 的 signatureBlockLayout() 重走一遍以推出預設落點，改這裡要一起改。
  // 一律另起一頁：選用條款勾幾條會改變條款區長度，簽署欄若跟著浮動，預設落點就對不上了。
  const seats = printedSeats(fields);
  drawSignatureBlock(w, seats, (seat) => signatureBlockLines(seat, fields, practitioners[seat.ruleId]));
  const signaturePage = w.doc.getPageCount() - 1;

  // 設備附件頁排在簽署欄之後（內政部慣例：附件在本文與簽章之後），所以附件多長都不影響簽名框落點；
  // 沒有設備附件列就不產這一頁（主約條文同步寫「本房屋無附屬設備」）。
  // 範本 v1 的合約仍把設備列在本文，沒有附件頁。
  // 範本 v7 起不再另印附屬設備清單：設備印在附件一第 12 項，承租人修的設備列在附件三（#1338），兩份附件各有出租人、承租人的簽署欄
  const leaseAnnexes = usesLeaseNotice(fields) ? drawLeaseAnnexes(w, fields, seats, attachments.signingMethod ?? 'online') : null;
  const annex = !leaseAnnexes && usesEquipmentAnnex(fields) ? contractEquipmentAnnex(fields) : [];
  if (annex.length > 0) drawEquipmentAnnex(w, annex, leaseClauseTerms(fields));

  // 現況確認附件（MIL-71）排在設備附件之後，獨立一頁。頁底的簽署欄是規則列要求在附件頁簽章的席位。
  let statusAnnexPage: number | null = null;
  if (attachments.statusAnnex) {
    const signer = seats.find((seat) => seat.requiresStatusAnnex);
    drawStatusAnnex(
      w,
      attachments.statusAnnex,
      signer ? practitionerBlockLines(signer, practitioners[signer.ruleId]) : practitionerBlockLines(UNSPECIFIED_PRACTITIONER_SEAT, undefined),
      statutory ? { partyA: LEASE.partyA, partyB: LEASE.partyB } : undefined
    );
    statusAnnexPage = w.doc.getPageCount() - 1;
  }

  // 位置格局示意圖（#1337）：出租一部分時印在整份 PDF 的最後一頁，頁碼地圖不必記，簽名頁與附件頁的頁碼都在它前面
  if (layoutDiagramPageRequired('lease', fields)) await drawLayoutDiagramPage(w, layoutDiagramCaption(fields), attachments.layoutDiagram);

  const pdf = await w.doc.save();
  return { pdf, pages: { pageCount: w.doc.getPageCount(), signaturePage, statusAnnexPage, ...(leaseAnnexes ?? {}) } };
}

/** 不含頁面地圖的簡寫，租賃契約書的既有呼叫端用。 */
export async function generateContractPdf(
  fields: LeaseContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>> = {},
  attachments: LeasePdfAttachments = {}
): Promise<Uint8Array> {
  return (await generateContractPdfWithPages(fields, practitioners, attachments)).pdf;
}

export const PDF_PAGE_SIZE = { width: PAGE_W, height: PAGE_H };
