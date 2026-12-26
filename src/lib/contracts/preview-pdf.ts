// 合約草稿的預覽 PDF：簽署區域編輯器看的那一份（GET /api/contracts/[id]/pdf）。
// 存簽名框時要知道這份 PDF 有幾頁（#1521 第 5 項），所以產出的做法放在這裡，預覽與存檔共用。
// 引用 PDF 產出函式（fs、pdf-lib），只有伺服器能引用。

import { PDFDocument } from 'pdf-lib';
import { contractPdfRenderer } from '../contract-pdf';
import type { LayoutDiagramPrint } from '../lease-premises/layout-diagram-page';
import type { MandateItem } from '../mandate-schedule';
import { usesConditionAnnex } from '../master-lease-clauses';
import { appendPdf } from '../pdf-append';
import type { PdfPageMap } from '../pdf-layout';
import type { PrintedPractitioner } from '../practitioner-assignment/seats';
import { statusAnnexOf } from '../status-annex';
import { subleaseConsentOfMasterLease } from '../sublease-consent';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import type { Contract } from '../types';
import { signingMethodOf } from './signing-method';

/**
 * 預覽 PDF 從合約讀的欄位，也就是會影響頁數的欄位。產出預覽的函式只收這幾個，
 * 要多讀一個欄位時型別檢查會擋下，先加進這裡，下面的 previewLayoutKey 才會跟著比對它。
 */
const PREVIEW_KEYS = ['contract_type', 'status', 'fields', 'signing_method', 'review_delivered_on'] as const;
type PickPreview<C> = C extends Contract ? Pick<C, (typeof PREVIEW_KEYS)[number]> : never;
export type PreviewContract = PickPreview<Contract>;

/** 預覽用的簽署方式。還沒選簽署方式的草稿也能預覽，先用線上的版面（#1137）。只影響預覽，不寫回草稿；送簽前一定要先選。 */
const previewMethodOf = (contract: PreviewContract) => signingMethodOf(contract) ?? 'online';

/**
 * 排版內容的比對值（#1536）：兩次的值相同，預覽 PDF 的頁數就相同。
 * 只含 PREVIEW_KEYS 與委託標的。不含 updated_at、signature_fields 這類不影響頁數的欄位：
 * 同一頁的簽名框存檔與欄位存檔會同時進行，把它們算進來會誤判成合約被別人改過。
 */
export function previewLayoutKey(contract: PreviewContract, mandateItems: readonly MandateItem[]): string {
  return JSON.stringify([PREVIEW_KEYS.map((key) => (key === 'signing_method' ? previewMethodOf(contract) : contract[key])), mandateItems]);
}

/** 產出預覽 PDF 與頁面地圖。這種合約沒有預覽時回 null。 */
async function renderPreview(
  contract: PreviewContract,
  printed: Readonly<Record<string, PrintedPractitioner>>,
  mandateItems: readonly MandateItem[],
  layoutDiagram: LayoutDiagramPrint | undefined,
): Promise<{ pdf: Uint8Array; pages: PdfPageMap } | null> {
  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer) return null;
  // 現況確認附件：草稿依分流條件印，送簽後只印凍結的內容（舊的包租合約沒有內容就不印）
  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  return renderer.renderWithPages(contract.fields, printed, { mandateItems, statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod: previewMethodOf(contract), ...(layoutDiagram ? { layoutDiagram } : {}) });
}

/**
 * 產出預覽 PDF（也是列印用的那一份）。這種合約沒有預覽時回 null。
 * `layoutDiagram`（#1337）：出租一部分而且有圖的契約（住宅租賃、包租、轉租）必須帶圖的內容（呼叫端讀檔並核對 SHA-256，見 lease-premises/layout-diagram.ts），
 * 沒帶時丟 LayoutDiagramMissingError，不印出空白框。不印這一頁的合約帶了也不印。
 */
export async function renderContractPreviewPdf(
  contract: PreviewContract,
  printed: Readonly<Record<string, PrintedPractitioner>>,
  mandateItems: readonly MandateItem[],
  layoutDiagram?: LayoutDiagramPrint,
): Promise<Uint8Array | null> {
  const preview = await renderPreview(contract, printed, mandateItems, layoutDiagram);
  if (!preview) return null;
  // 紙本的包租契約書：附件二接在後面一起列印、一起簽（#855）。立約日還沒填時先不附
  const paperConsent = previewMethodOf(contract) === 'paper' && contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields) ? subleaseConsentOfMasterLease(contract.fields, 'paper') : null;
  return paperConsent ? appendPdf(preview.pdf, (await generateSubleaseConsentPdf(paperConsent, 'paper', layoutDiagram)).pdf) : preview.pdf;
}

/**
 * 預覽 PDF 的頁數。這種合約沒有預覽時回 null。
 * 頁數不受執業人員姓名影響，所以用空的指派產出，不必查執業人員。有沒有位置格局示意圖那一頁由契約欄位決定，所以不必讀圖（帶 'measure'）。
 */
export async function contractPreviewPageCount(contract: PreviewContract, mandateItems: readonly MandateItem[]): Promise<number | null> {
  const pdf = await renderContractPreviewPdf(contract, {}, mandateItems, 'measure');
  return pdf ? (await PDFDocument.load(pdf)).getPageCount() : null;
}

/**
 * 契約書本身的頁面地圖：頁數、簽名頁與附件頁在哪一頁（#1536）。送簽前檢查要頁數也要附件頁的位置，用它就只產一份 PDF。
 * 不含紙本包租接在後面的附件二。這種合約沒有預覽時回 null。同樣用空的指派產出。
 */
export async function contractPreviewPageMap(contract: PreviewContract, mandateItems: readonly MandateItem[]): Promise<PdfPageMap | null> {
  return (await renderPreview(contract, {}, mandateItems, 'measure'))?.pages ?? null;
}
