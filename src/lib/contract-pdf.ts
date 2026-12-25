// 依合約類型產出 PDF（MIL-73）。PDF 版面用 pdf-lib 與字型檔，只有伺服器端引用，
// 所以與 client 端也能引用的 contract-types 分開放。
//
// 新增合約類型的 PDF 時，只在 RENDERERS 加一列。沒有 PDF 的類型回 null，預覽與送簽據此回應「尚未支援」。
// 能不能送簽另由類型定義的 sendSupported 決定（委託管理合約有 PDF 預覽，送簽屬 MIL-77）。

import type { ContractType } from './labels';
import type { ContractAttachments } from './contract-types';
import { generateLettingMandatePdf } from './letting-mandate/pdf';
import { PDF_PAGE_SIZE, generateContractPdfWithPages } from './pdf';
import type { PdfPageMap } from './pdf-layout';
import { generateMasterLeasePdfWithPages, generateSubleasePdfWithPages } from './pdf-lease-family';
import { generateManagementPdfWithPages } from './pdf-management';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import type {
  ContractFields,
  LeaseContractFields,
  LettingMandateContractFields,
  ManagementContractFields,
  MasterLeaseContractFields,
  SubleaseContractFields,
} from './types';

export interface ContractPdfRenderer<F extends ContractFields = ContractFields> {
  readonly pageSize: { readonly width: number; readonly height: number };
  /**
   * @param practitioners 已指派的執業人員，以席位 rule_id 為鍵。沒有的席位留底線。
   * @param attachments 另存於子表的內容。委託管理合約的附件頁需要委託標的清單，租賃合約不看。
   */
  render(
    fields: F,
    practitioners: Readonly<Record<string, PrintedPractitioner>>,
    attachments?: ContractAttachments,
  ): Promise<Uint8Array>;
  /**
   * 同 render，另回報頁面地圖：簽名頁與現況確認附件頁的頁碼（0-based）。
   * 送簽前檢查要知道附件頁在哪一頁，簽署區域的 `page` 就是這個頁碼。
   */
  renderWithPages(
    fields: F,
    practitioners: Readonly<Record<string, PrintedPractitioner>>,
    attachments?: ContractAttachments,
  ): Promise<{ pdf: Uint8Array; pages: PdfPageMap }>;
}

// 租賃合約範本 v7 起效力條依簽署方式（#1335），v6 以下不看簽署方式。
const leaseAttachments = (attachments: ContractAttachments | undefined) => ({
  statusAnnex: attachments?.statusAnnex,
  reviewDeliveredOn: attachments?.reviewDeliveredOn,
  signingMethod: attachments?.signingMethod,
  layoutDiagram: attachments?.layoutDiagram,
});

const leaseRenderer: ContractPdfRenderer<LeaseContractFields> = {
  pageSize: PDF_PAGE_SIZE,
  render: async (fields, practitioners, attachments) =>
    (await generateContractPdfWithPages(fields, practitioners, leaseAttachments(attachments))).pdf,
  renderWithPages: (fields, practitioners, attachments) => generateContractPdfWithPages(fields, practitioners, leaseAttachments(attachments)),
};

const managementRenderer: ContractPdfRenderer<ManagementContractFields> = {
  pageSize: PDF_PAGE_SIZE,
  render: async (fields, practitioners, attachments) =>
    (await generateManagementPdfWithPages(fields, practitioners, attachments?.mandateItems ?? [], attachments?.statusAnnex ?? null, attachments?.reviewDeliveredOn ?? null)).pdf,
  renderWithPages: (fields, practitioners, attachments) =>
    generateManagementPdfWithPages(fields, practitioners, attachments?.mandateItems ?? [], attachments?.statusAnnex ?? null, attachments?.reviewDeliveredOn ?? null),
};

// 包租合約的附件一存在欄位，是否印看範本版本（pdf-lease-family.ts），所以 attachments 只看簽署方式與位置格局示意圖（#1317）。
const masterLeaseAttachments = (attachments: ContractAttachments | undefined) => ({ signingMethod: attachments?.signingMethod, layoutDiagram: attachments?.layoutDiagram });

const masterLeaseRenderer: ContractPdfRenderer<MasterLeaseContractFields> = {
  pageSize: PDF_PAGE_SIZE,
  render: async (fields, practitioners, attachments) => (await generateMasterLeasePdfWithPages(fields, practitioners, masterLeaseAttachments(attachments))).pdf,
  renderWithPages: (fields, practitioners, attachments) => generateMasterLeasePdfWithPages(fields, practitioners, masterLeaseAttachments(attachments)),
};

// 現況確認附件跟著轉租合約，內容存在欄位，由呼叫端算好傳入（statusAnnexOf）。
// 範本 v4 起的附件一看範本版本（pdf-lease-family.ts），簽章日期依簽署方式（#1318）。
const subleaseAttachments = (attachments: ContractAttachments | undefined) => ({
  statusAnnex: attachments?.statusAnnex,
  reviewDeliveredOn: attachments?.reviewDeliveredOn,
  signingMethod: attachments?.signingMethod,
  layoutDiagram: attachments?.layoutDiagram,
});

const subleaseRenderer: ContractPdfRenderer<SubleaseContractFields> = {
  pageSize: PDF_PAGE_SIZE,
  render: async (fields, practitioners, attachments) => (await generateSubleasePdfWithPages(fields, practitioners, subleaseAttachments(attachments))).pdf,
  renderWithPages: (fields, practitioners, attachments) => generateSubleasePdfWithPages(fields, practitioners, subleaseAttachments(attachments)),
};

// 執業人員取自席位的指派，不取欄位裡的經紀人：欄位的經紀人由送簽前的平台資料帶入，兩者相同。
const lettingMandateRenderer: ContractPdfRenderer<LettingMandateContractFields> = {
  pageSize: PDF_PAGE_SIZE,
  render: async (fields, _practitioners, attachments) =>
    (await generateLettingMandatePdf(fields, { reviewDeliveredOn: attachments?.reviewDeliveredOn ?? null, signingMethod: attachments?.signingMethod ?? 'online' })).pdf,
  renderWithPages: (fields, _practitioners, attachments) =>
    generateLettingMandatePdf(fields, { reviewDeliveredOn: attachments?.reviewDeliveredOn ?? null, signingMethod: attachments?.signingMethod ?? 'online' }),
};

const RENDERERS: Readonly<Record<ContractType, ContractPdfRenderer | null>> = {
  lease: leaseRenderer,
  management: managementRenderer,
  master_lease: masterLeaseRenderer,
  sublease: subleaseRenderer,
  letting_mandate: lettingMandateRenderer,
};

export function contractPdfRenderer(contractType: ContractType): ContractPdfRenderer | null {
  return RENDERERS[contractType];
}
