// 合約草稿的預覽 PDF：簽署區域編輯器看的那一份（GET /api/contracts/[id]/pdf）。
// 存簽名框時要知道這份 PDF 有幾頁（#1521 第 5 項），所以產出的做法放在這裡，預覽與存檔共用。
// 引用 PDF 產出函式（fs、pdf-lib），只有伺服器能引用。

import { PDFDocument } from 'pdf-lib';
import { contractPdfRenderer } from '../contract-pdf';
import type { MandateItem } from '../mandate-schedule';
import { usesConditionAnnex } from '../master-lease-clauses';
import { appendPdf } from '../pdf-append';
import type { PrintedPractitioner } from '../practitioner-assignment/seats';
import { statusAnnexOf } from '../status-annex';
import { subleaseConsentOfMasterLease } from '../sublease-consent';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import type { Contract } from '../types';
import { signingMethodOf } from './signing-method';

/** 產出預覽 PDF。這種合約沒有預覽時回 null。 */
export async function renderContractPreviewPdf(
  contract: Contract,
  printed: Readonly<Record<string, PrintedPractitioner>>,
  mandateItems: readonly MandateItem[],
): Promise<Uint8Array | null> {
  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer) return null;
  // 現況確認附件：草稿依分流條件印，送簽後只印凍結的內容（舊的包租合約沒有內容就不印）
  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  // 還沒選簽署方式的草稿也能預覽，先用線上的版面（#1137）。只影響預覽，不寫回草稿；送簽前一定要先選
  const signingMethod = signingMethodOf(contract) ?? 'online';
  let pdf = await renderer.render(contract.fields, printed, { mandateItems, statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod });
  // 紙本的包租契約書：附件二接在後面一起列印、一起簽（#855）。立約日還沒填時先不附
  const paperConsent = signingMethod === 'paper' && contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields) ? subleaseConsentOfMasterLease(contract.fields, 'paper') : null;
  if (paperConsent) pdf = await appendPdf(pdf, (await generateSubleaseConsentPdf(paperConsent, 'paper')).pdf);
  return pdf;
}

/**
 * 預覽 PDF 的頁數。這種合約沒有預覽時回 null。
 * 頁數不受執業人員姓名影響（同 status-annex/server.ts 的 statusAnnexPageMap），所以用空的指派產出，不必查執業人員。
 */
export async function contractPreviewPageCount(contract: Contract, mandateItems: readonly MandateItem[]): Promise<number | null> {
  const pdf = await renderContractPreviewPdf(contract, {}, mandateItems);
  return pdf ? (await PDFDocument.load(pdf)).getPageCount() : null;
}
