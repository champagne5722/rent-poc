// 委託管理契約書的 PDF（MIL-74、P0-11）。版面與租賃契約書共用 pdf.ts 的寫入器與簽署欄，
// 頁序是：條文、簽署欄、委託標的清單附件、現況確認書（範本 v3 起，MIL-238）。
// 附件排在簽署欄之後，所以附件多長都不影響簽名框落點。條文在 management-clauses.ts，是純函式。

import { blank, documentNameOfBound, documentUsesStatutoryTitles } from './contract-clauses';
import { BODY_SIZE, MANDATE_ANNEX_COLUMNS, MANDATE_ANNEX_COLUMN_WIDTHS, MANDATE_ANNEX_TITLE, ANNEX_TITLE_GAP_AFTER, ANNEX_TITLE_SIZE, MARGIN } from './pdf-layout';
import { PRACTITIONER_TITLE, partyLabels, signerRoleTitle } from './labels';
import { MANDATE_SCOPE_LIST_TEXT, mandateScopeText, type MandateItem } from './mandate-schedule';
import { buildManagementClauses, managementClauseTerms } from './management-clauses';
import { closesManagementBlanks, usesManagementNotice } from './management-notice';
import { Writer, createPdfWriter, drawSignatureBlock, practitionerBlockLines } from './pdf';
import { drawStatusAnnex } from './pdf-status-annex';
import { partySignLines } from './pdf-party-lines';
import { printedPartyName, signatoryNameOf } from './contract-types/signatory';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import { evaluateRouting, partyOnlySeats, printOrder, type SeatView } from './signature-routing';
import { managementStatusLabel, type StatusAnnex } from './status-annex';
import type { PdfPageMap } from './pdf-layout';
import type { ManagementContractFields } from './types';

const LABELS = partyLabels('management');

/** 本契約書的簽署席位，印列順序（甲方、乙方、執業人員）。分流條件有問題時退回兩方席位。 */
function printedSeats(fields: ManagementContractFields): SeatView[] {
  const evaluation = evaluateRouting(fields.routing, 'management');
  return printOrder(evaluation.ok ? evaluation.seats : partyOnlySeats('management'));
}

/**
 * 受託人的名稱：已指派執業人員時印執業主體的名稱（合約當事人是公司），
 * 尚未指派時退回乙方欄位的姓名。
 */
function mandataryName(fields: ManagementContractFields, practitioners: Readonly<Record<string, PrintedPractitioner>>): string {
  const entityName = Object.values(practitioners)[0]?.entityName;
  return entityName ?? printedPartyName({ contract_type: 'management', fields }, 'party_b');
}

/** 規則列沒有指定執業人員席位時（不該發生）用的席位，只提供稱謂文字。 */
const UNSPECIFIED_PRACTITIONER_SEAT: SeatView = {
  ruleId: '',
  role: 'practitioner',
  label: PRACTITIONER_TITLE,
  fullLabel: PRACTITIONER_TITLE,
  areaLabel: PRACTITIONER_TITLE,
};

/**
 * 委託標的清單附件頁：另起一頁，列數多到一頁放不下就續頁並重畫表頭。
 * 範本 v3 起委託管理項目在第五條，附件說明改指向第五條，不再列舉四項委託範圍。
 */
function drawMandateAnnex(w: Writer, items: readonly MandateItem[], terms: { a: string; b: string }, notice: boolean): void {
  const widths = MANDATE_ANNEX_COLUMN_WIDTHS;
  w.addPage();
  w.center(`附件　${MANDATE_ANNEX_TITLE}`, ANNEX_TITLE_SIZE, ANNEX_TITLE_GAP_AFTER);
  w.text(
    notice
      ? `本附件為本契約之一部分，列明${terms.a}委託${terms.b}管理之租賃單位及各租賃單位之委託範圍。委託管理項目依本契約第五條之約定。`
      : `本附件為本契約之一部分，列明${terms.a}委託${terms.b}管理之租賃單位及各租賃單位之委託範圍。委託範圍之項目包括${MANDATE_SCOPE_LIST_TEXT}。`,
    BODY_SIZE,
    { gapAfter: 8 },
  );
  w.tableRow(MANDATE_ANNEX_COLUMNS, { head: true, widths });
  for (const item of items) {
    const cells = [item.propertyName, item.propertyAddress, mandateScopeText(item.scopes)];
    if (w.y - w.rowHeight(cells, BODY_SIZE, widths) < MARGIN) {
      w.addPage();
      w.tableRow(MANDATE_ANNEX_COLUMNS, { head: true, widths });
    }
    w.tableRow(cells, { widths });
  }
}

/**
 * 產出委託管理契約書，同時回報頁面地圖。頁序：條文、簽署欄、委託標的清單附件。
 * @param practitioners 已指派的執業人員，以席位 rule_id 為鍵。沒有的席位留底線。
 * @param mandateItems 委託標的清單。沒有列時不產附件頁。
 * @param statusAnnex 現況確認書的內容。範本 v3 起由呼叫端用 `statusAnnexOf` 算好傳入，null 或沒傳不印。
 * @param reviewDeliveredOn 交付契約全文的日期（MIL-242）。第一條印它，沒有時留底線。
 */
export async function generateManagementPdfWithPages(
  fields: ManagementContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>>,
  mandateItems: readonly MandateItem[],
  statusAnnex: StatusAnnex | null = null,
  reviewDeliveredOn: string | null = null,
): Promise<{ pdf: Uint8Array; pages: PdfPageMap }> {
  const w = await createPdfWriter();

  // 範本 v2 起標題用法定文件名，當事人與條文用法定稱謂；v1 維持原文（MIL-204）
  const statutory = documentUsesStatutoryTitles('management', fields);
  const terms = managementClauseTerms(fields);
  w.center(statutory ? documentNameOfBound('management', fields) : '委託管理契約書', 20, 10);
  w.text(
    `${LABELS.partyA}：${blank(fields.mandatorName)}（以下簡稱${terms.a}）\n${LABELS.partyB}：${blank(
      mandataryName(fields, practitioners),
    )}（以下簡稱${terms.b}）`,
    BODY_SIZE,
    { gapAfter: 6 },
  );
  w.text('茲因委託管理租賃住宅事宜，雙方合意訂立本契約，約款如下：', BODY_SIZE, { gapAfter: 10 });

  for (const clause of buildManagementClauses(fields, mandateItems, reviewDeliveredOn)) {
    w.text(clause.title, 12, { gapAfter: 2 });
    w.text(clause.body, BODY_SIZE, { indent: 14, gapAfter: 8 });
  }

  // 簽署欄：另起一頁，落點與租賃合約的簽署欄共用 signatureBlockLayout
  drawSignatureBlock(w, printedSeats(fields), (seat) => {
    const partyTitle = (role: 'party_a' | 'party_b') => (statutory ? signerRoleTitle(role, 'management') : role === 'party_a' ? LABELS.partyAFull : LABELS.partyBFull);
    if (seat.role === 'party_a') return [`${partyTitle('party_a')}：${blank(fields.mandatorName)}`, `Email：${blank(fields.mandatorEmail)}`];
    if (seat.role === 'party_b') {
      // 當事人名稱是公司的登記名稱，簽署人姓名另印（#1287）。指派的執業主體名稱優先，與前言相同
      const typed = { contract_type: 'management', fields } as const;
      const [legacyLine, signerLine] = partySignLines(typed, 'party_b', partyTitle('party_b'));
      return [signatoryNameOf(typed, 'party_b') === undefined ? legacyLine : `${partyTitle('party_b')}：${blank(mandataryName(fields, practitioners))}`, signerLine];
    }
    return practitionerBlockLines(seat, practitioners[seat.ruleId]);
  });
  const signaturePage = w.doc.getPageCount() - 1;

  const notice = usesManagementNotice(fields);
  if (mandateItems.length > 0) drawMandateAnnex(w, mandateItems, terms, notice);

  // 委託管理標的現況確認書（公告應記載事項第八點第一項）：範本 v3 起附在最後
  let statusAnnexPage: number | null = null;
  if (notice && statusAnnex) {
    const signer = printedSeats(fields).find((seat) => seat.role === 'practitioner');
    drawStatusAnnex(
      w,
      statusAnnex,
      practitionerBlockLines(signer ?? UNSPECIFIED_PRACTITIONER_SEAT, signer ? practitioners[signer.ruleId] : undefined),
      { partyA: terms.a, partyB: terms.b },
      {
        intro: `本附件為本契約之一部分，即委託管理標的現況確認書，記載委託管理標的之現況，由${terms.a}填寫，經${terms.b}確認，並由租賃住宅管理人員簽章。`,
        statusText: (row) => managementStatusLabel(row.id, row.status),
        paginate: closesManagementBlanks(fields),
      },
    );
    statusAnnexPage = w.doc.getPageCount() - 1;
  }

  const pdf = await w.doc.save();
  return { pdf, pages: { pageCount: w.doc.getPageCount(), signaturePage, statusAnnexPage } };
}

export async function generateManagementPdf(
  fields: ManagementContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>>,
  mandateItems: readonly MandateItem[],
  statusAnnex: StatusAnnex | null = null,
  reviewDeliveredOn: string | null = null,
): Promise<Uint8Array> {
  return (await generateManagementPdfWithPages(fields, practitioners, mandateItems, statusAnnex, reviewDeliveredOn)).pdf;
}
