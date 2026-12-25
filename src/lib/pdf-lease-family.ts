// 住宅包租契約書與住宅轉租契約書的 PDF（MIL-199、ADR-0030 決議 6、7）。
// 版面與租賃契約書共用 pdf.ts 的寫入器與簽署欄，頁序是：條文、簽署欄、現況確認附件（轉租合約）或附件一與附件三（包租合約範本 v4 起、轉租合約範本 v5 起）。
// 範本 v6（包租）與 v5（轉租）起，出租一部分時最後一頁是位置格局示意圖（#1317），所以簽名頁與附件頁的頁碼都不變。
// 附件排在簽署欄之後，所以附件多長都不影響簽名框落點。條文在 master-lease-clauses.ts 與 sublease-clauses.ts，是純函式。
// 文件上顯示法定稱謂，不印「甲方」「乙方」（ADR-0030 決議 7）。

import { blank, documentNameOfBound, documentUsesStatutoryTitles } from './contract-clauses';
import { PRACTITIONER_TITLE, partyLabels } from './labels';
import { contractDateLine, contractDatePrintOf } from './master-lease-annex/contract-date';
import { usesOperatorRepairAnnex } from './master-lease-annex/operator-repair';
import { usesSubleaseConditionAnnex } from './master-lease-annex/sublease';
import { drawSubleaseConditionAnnex } from './pdf-sublease-condition-annex';
import { buildMasterLeaseClauses, usesConditionAnnex } from './master-lease-clauses';
import { rocDate } from './official-forms';
import { BODY_SIZE, SIGNATURE_BLOCK_HEADING, type PdfPageMap } from './pdf-layout';
import { drawConditionAnnex } from './pdf-condition-annex';
import { drawOperatorRepairAnnex } from './pdf-operator-repair-annex';
import { drawRepairAnnex } from './pdf-repair-annex';
import { drawStatusAnnex } from './pdf-status-annex';
import { drawLayoutDiagramPage } from './pdf-layout-diagram';
import { layoutDiagramCaption, layoutDiagramPageRequired, type LayoutDiagramPrint } from './lease-premises/layout-diagram-page';
import { createPdfWriter, drawSignatureBlock, practitionerBlockLines } from './pdf';
import { printedPartyName } from './contract-types/signatory';
import { partySignLines } from './pdf-party-lines';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import { evaluateRouting, partyOnlySeats, printOrder, type SeatView } from './signature-routing';
import type { SigningMethod } from './signing-module/provider';
import type { StatusAnnex } from './status-annex';
import { buildSubleaseClauses } from './sublease-clauses';
import { boundTemplateOf, unreviewedNotice } from './template-registry';
import type { TypedFields } from './contract-types';
import type { MasterLeaseContractFields, SubleaseContractFields } from './types';

type LeaseFamilyPdfType = 'master_lease' | 'sublease';

/** `legacyTitle` 是範本 v1 的標題。v2 起標題用法定文件名（MIL-204），v1 的合約維持原文。 */
const TITLES: Record<LeaseFamilyPdfType, { legacyTitle: string; matter: string }> = {
  master_lease: { legacyTitle: '住宅包租契約書', matter: '住宅包租事宜' },
  sublease: { legacyTitle: '住宅轉租契約書', matter: '住宅轉租事宜' },
};

/** 規則列沒有指定附件頁簽章席位時（不該發生）用的席位，只提供稱謂文字。 */
const UNSPECIFIED_PRACTITIONER_SEAT: SeatView = {
  ruleId: '',
  role: 'practitioner',
  label: PRACTITIONER_TITLE,
  fullLabel: PRACTITIONER_TITLE,
  areaLabel: PRACTITIONER_TITLE,
};

/** 另存於合約欄位以外的內容。現況確認附件存在轉租合約的欄位，由呼叫端決定要不要印（statusAnnexOf）。 */
export interface LeaseFamilyPdfAttachments {
  statusAnnex?: StatusAnnex | null;
  /** 交付契約全文的日期（MIL-242）。轉租合約第一條印它。包租合約不看。 */
  reviewDeliveredOn?: string | null;
  /** 簽署方式。包租合約範本 v4 起線上與紙本的日期文字不同。沒有帶時是線上。 */
  signingMethod?: SigningMethod;
  /** 位置格局示意圖（#1317）。契約欄位決定要不要印這一頁，要印時必須帶圖；算頁數帶 'measure'（和租賃契約書相同，見 pdf.ts）。 */
  layoutDiagram?: LayoutDiagramPrint;
}

type LeaseFamilyFields = MasterLeaseContractFields | SubleaseContractFields;

/** 簽署序列的席位，印列順序。分流條件有問題時退回兩方席位。 */
function printedSeats(type: LeaseFamilyPdfType, fields: LeaseFamilyFields): SeatView[] {
  const evaluation = evaluateRouting(fields.routing, type);
  return printOrder(evaluation.ok ? evaluation.seats : partyOnlySeats(type));
}

/** 包租契約書簽署欄最後一行。範本 v4 印立約日；v5 起依簽署方式（#1315）。 */
function signatureClosing(fields: MasterLeaseContractFields, signingMethod: SigningMethod): string {
  const print = contractDatePrintOf(fields, signingMethod);
  return print ? contractDateLine(print) : `中華民國${rocDate(fields.contractDate)}`;
}

async function generate(
  type: LeaseFamilyPdfType,
  fields: LeaseFamilyFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>>,
  attachments: LeaseFamilyPdfAttachments,
): Promise<{ pdf: Uint8Array; pages: PdfPageMap }> {
  const labels = partyLabels(type);
  const signingMethod = attachments.signingMethod ?? 'online';
  const printsContractDate = type === 'master_lease' && usesConditionAnnex(fields);
  const clauses = type === 'master_lease' ? buildMasterLeaseClauses(fields, signingMethod) : buildSubleaseClauses(fields as SubleaseContractFields, attachments.reviewDeliveredOn);
  const w = await createPdfWriter();

  w.center(documentUsesStatutoryTitles(type, fields) ? documentNameOfBound(type, fields) : TITLES[type].legacyTitle, 20, 10);
  const typed = { contract_type: type, fields } as TypedFields;
  w.text(
    `${labels.partyA}：${blank(printedPartyName(typed, 'party_a'))}（以下簡稱${labels.partyA}）\n${labels.partyB}：${blank(
      printedPartyName(typed, 'party_b'),
    )}（以下簡稱${labels.partyB}）`,
    BODY_SIZE,
    { gapAfter: 6 },
  );
  w.text(`茲因${TITLES[type].matter}，雙方合意訂立本契約，約款如下：`, BODY_SIZE, { gapAfter: 10 });

  for (const clause of clauses) {
    w.text(clause.title, 12, { gapAfter: 2 });
    w.text(clause.body, BODY_SIZE, { indent: 14, gapAfter: 8 });
  }

  // 簽署欄：另起一頁，落點與租賃合約的簽署欄共用 signatureBlockLayout
  const seats = printedSeats(type, fields);
  drawSignatureBlock(w, seats, (seat) => {
    if (seat.role === 'party_a') return partySignLines(typed, 'party_a', labels.partyA);
    if (seat.role === 'party_b') return partySignLines(typed, 'party_b', labels.partyB);
    return practitionerBlockLines(seat, practitioners[seat.ruleId]);
  }, printsContractDate ? { heading: SIGNATURE_BLOCK_HEADING, closing: signatureClosing(fields as MasterLeaseContractFields, signingMethod) } : undefined);
  const signaturePage = w.doc.getPageCount() - 1;

  // 轉租合約範本 v4 起的附件一（#1318），三方簽署欄在最後一頁。v3 以下印現況確認附件
  let statusAnnexPage: number | null = null;
  let conditionAnnexPage: number | undefined;
  let repairAnnexPage: number | undefined;
  if (type === 'sublease' && usesSubleaseConditionAnnex(fields)) {
    drawSubleaseConditionAnnex(w, fields as SubleaseContractFields, seats, practitioners, signingMethod);
    conditionAnnexPage = w.doc.getPageCount() - 1;
    // 範本 v5 起的附件三，只有包租業簽章（#1319）
    if (usesOperatorRepairAnnex(fields)) repairAnnexPage = drawOperatorRepairAnnex(w, fields as SubleaseContractFields, signingMethod);
  } else if (type === 'sublease' && attachments.statusAnnex) {
    const signer = seats.find((seat) => seat.requiresStatusAnnex);
    drawStatusAnnex(
      w,
      attachments.statusAnnex,
      signer ? practitionerBlockLines(signer, practitioners[signer.ruleId]) : practitionerBlockLines(UNSPECIFIED_PRACTITIONER_SEAT, undefined),
      // 範本 v2 起附件的當事人用法定稱謂（包租業、承租人）；v1 維持「甲方」「乙方」
      documentUsesStatutoryTitles(type, fields) ? { partyA: labels.partyA, partyB: labels.partyB } : undefined,
    );
    statusAnnexPage = w.doc.getPageCount() - 1;
  }

  // 包租合約範本 v4 起的附件一與附件三，各有自己的簽署欄（ADR-0112 決議 5、#862）
  if (type === 'master_lease' && usesConditionAnnex(fields)) {
    drawConditionAnnex(w, fields, seats, practitioners, signingMethod);
    statusAnnexPage = w.doc.getPageCount() - 1;
    repairAnnexPage = drawRepairAnnex(w, fields, signingMethod);
  }

  if (layoutDiagramPageRequired(type, fields)) await drawLayoutDiagramPage(w, layoutDiagramCaption(fields), attachments.layoutDiagram);

  // 「未經法務審閱」印在每一頁的頁尾，所以排在所有頁之後。有附件一的版本（包租 v4、轉租 v4 起）才印
  if (type === 'master_lease' ? usesConditionAnnex(fields) : usesSubleaseConditionAnnex(fields)) {
    const notice = unreviewedNotice(boundTemplateOf(type, fields));
    if (notice) w.footer(notice);
  }

  const pdf = await w.doc.save();
  return {
    pdf,
    pages: {
      pageCount: w.doc.getPageCount(),
      signaturePage,
      statusAnnexPage,
      ...(repairAnnexPage === undefined ? {} : { repairAnnexPage }),
      ...(conditionAnnexPage === undefined ? {} : { conditionAnnexPage }),
    },
  };
}

export function generateMasterLeasePdfWithPages(
  fields: MasterLeaseContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>> = {},
  attachments: Pick<LeaseFamilyPdfAttachments, 'signingMethod' | 'layoutDiagram'> = {},
): Promise<{ pdf: Uint8Array; pages: PdfPageMap }> {
  return generate('master_lease', fields, practitioners, attachments);
}

export function generateSubleasePdfWithPages(
  fields: SubleaseContractFields,
  practitioners: Readonly<Record<string, PrintedPractitioner>> = {},
  attachments: LeaseFamilyPdfAttachments = {},
): Promise<{ pdf: Uint8Array; pages: PdfPageMap }> {
  return generate('sublease', fields, practitioners, attachments);
}
