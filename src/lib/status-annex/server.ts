// 現況確認附件在伺服器端的接點（MIL-71）。引用 PDF 產出函式（fs、pdf-lib），所以只有伺服器能引用，
// 與 client 也能引用的 index.ts 分開放。

import { contractPdfRenderer } from '../contract-pdf';
import { contractPreviewPageMap } from '../contracts/preview-pdf';
import type { PdfPageMap } from '../pdf-layout';
import { checkStatusAnnexSignatureFields, type SendBlockReason } from '../send-preconditions';
import { routingFactsOf } from '../signature-routing';
import type { MandateItem } from '../mandate-schedule';
import type { Contract } from '../types';
import { statusAnnexRequired } from './index';

/**
 * 這份合約要不要檢查現況確認附件頁的簽署區域。
 * 現況確認附件有租賃合約（舊資料的轉租案件）、轉租合約（ADR-0030 決議 6）與委託管理合約範本 v3 起（MIL-238、MIL-212）。
 */
export function needsStatusAnnexPages(contract: Contract): boolean {
  const type = contract.contract_type;
  return (type === 'management' || type === 'lease' || type === 'sublease') && statusAnnexRequired(contract.fields.routing, type, contract.fields) && contractPdfRenderer(type) !== null;
}

/**
 * 這份合約的 PDF 頁面地圖。簽署區域的 `page` 是 PDF 的頁碼，所以附件頁在哪一頁要由實際產出的 PDF 回報。
 * 不必附現況確認附件的合約回傳 undefined：沒有附件頁要檢查，也不必為此多產一次 PDF。
 * 產出的做法和預覽、送簽前檢查同一份（contractPreviewPageMap）。
 */
export async function statusAnnexPageMap(contract: Contract, mandateItems?: readonly MandateItem[]): Promise<PdfPageMap | undefined> {
  if (!needsStatusAnnexPages(contract)) return undefined;
  return (await contractPreviewPageMap(contract, mandateItems ?? [])) ?? undefined;
}

/** 附件頁缺少簽署區域的送簽前原因。不必附附件的合約、分流條件有問題的合約回空陣列（那些原因另有檢查列出）。 */
export async function statusAnnexSendReasons(contract: Contract, mandateItems?: readonly MandateItem[]): Promise<SendBlockReason[]> {
  const pages = await statusAnnexPageMap(contract, mandateItems);
  if (!pages) return [];
  const routing = routingFactsOf(contract.contract_type, contract.fields.routing);
  if (!routing.ok) return [];
  return checkStatusAnnexSignatureFields(routing.facts, contract.signature_fields, pages);
}
