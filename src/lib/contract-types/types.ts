// 合約類型定義的介面（MIL-73、ADR-0021 決議 2）。
// 欄位、範本與檢核由合約類型決定，共用流程（建約 wizard、送簽、清單）只經這個介面取用，
// 不直接判斷「是租賃合約還是委託管理合約」。只有純資料與純函式，沒有 fs，client 端也能引用。

import type { ContractType, PartyLabels } from '../labels';
import type { LayoutDiagramPrint } from '../lease-premises/layout-diagram-page';
import type { MandateItem } from '../mandate-schedule';
import type { SigningMethod } from '../signing-module/provider';
import type { StatusAnnex } from '../status-annex';
import type {
  ContractFields,
  ContractPartyRole,
  ContractRoutingConditions,
  ContractTemplate,
  LeaseContractFields,
  ManagementContractFields,
  OptionalClause,
  Property,
  EquipmentAnnexRow,
} from '../types';

/** 一位當事人的姓名與 email。 */
export interface PartyIdentity {
  name: string;
  email: string;
}

/** 取當事人只需要的欄位。傳入完整的合約欄位或這幾個欄位都可以。 */
export type LeasePartyFields = Pick<LeaseContractFields, 'landlordName' | 'landlordEmail' | 'tenantName' | 'tenantEmail'>;
export type ManagementPartyFields = Pick<
  ManagementContractFields,
  'mandatorName' | 'mandatorEmail' | 'mandataryName' | 'mandataryEmail'
>;
export type PartyFields = LeasePartyFields | ManagementPartyFields;

/** 合約清單一列需要的摘要。沒有單一物件或租期的合約類型回 null。 */
export interface ContractListSummary {
  propertyName: string | null;
  /** 月租金。沒有租金的合約類型（委託管理合約）為 null。 */
  rent: number | null;
  /** 乙方：租賃合約是承租人，委託管理合約是受託人。欄名依類型從標籤對照表取。 */
  partyB: PartyIdentity;
  /** 租期或委託期間的起迄（YYYY-MM-DD）。起迄沒填完或沒有期間時為 null。 */
  period: readonly [string, string] | null;
}

/**
 * 欄位以外、另存於子表的合約內容。委託管理合約的委託標的清單存在 contract_mandate_items（MIL-74），
 * 檢核必填時要一起看。沒有帶（undefined）代表呼叫端沒有載入，這一項就不檢查。
 */
export interface ContractAttachments {
  mandateItems?: readonly MandateItem[];
  /**
   * 要印進 PDF 的現況確認附件（MIL-71）。內容存在租賃合約的欄位，不在子表，
   * 但要不要印取決於合約狀態與分流條件（statusAnnexOf），所以由呼叫端算好傳入。null 代表不印。
   */
  statusAnnex?: StatusAnnex | null;
  /**
   * 交付契約全文的日期（MIL-242，YYYY-MM-DD，台北日期）。存在合約的 review_delivered_on 欄位，不在 `fields`，
   * 所以由呼叫端傳入。審閱期條文印它，沒有時委託管理的條文留底線，租賃與轉租不印那一句。
   */
  reviewDeliveredOn?: string | null;
  /**
   * 簽署方式。委託租賃契約書線上印電子文件的條文，紙本印範本原文，沒有帶時是線上。
   * 包租契約書範本 v5 起的送簽檢核：沒有帶是還沒選，不要求立約日（#1315、#1137）。
   */
  signingMethod?: SigningMethod;
  /**
   * 位置格局示意圖的內容（#1337，住宅租賃契約書範本 v7 起，出租一部分時印在最後一頁）。契約欄位只存編號，圖的內容在檔案儲存，
   * 由呼叫端讀出、核對 SHA-256 後傳入。有沒有這一頁由契約欄位決定；要印卻沒有帶時 PDF 產出函式丟例外。
   * 算頁數與頁面地圖帶 'measure'，不必讀檔。
   */
  layoutDiagram?: LayoutDiagramPrint;
}

export interface InitialFieldsInput {
  /** 租賃合約從物件建立草稿，必須帶。委託管理合約的租賃單位在委託標的清單，不帶。 */
  property?: Property;
  /** 設備附件的列，由租賃單位裡使用中的動產帶入（`annexMovables`）。委託管理合約沒有設備附件，不帶。 */
  equipmentAnnex?: EquipmentAnnexRow[];
  routing?: ContractRoutingConditions;
  /** 指定草稿綁的範本。沒帶時是 currentTemplate。只有租賃、包租與轉租看它：開發與測試環境指定還沒開放的版本（contracts/unopened-template.ts）。 */
  template?: ContractTemplate;
}

/**
 * 一種合約類型的定義。`F` 是這個類型的欄位形狀。
 * 用方法簽名（不是函式屬性）宣告，登錄表才能把各類型的定義放進同一個型別。
 */
export interface ContractTypeDefinition<F extends ContractFields = ContractFields> {
  readonly type: ContractType;
  /** 法定文件名（MIL-204），用在畫面顯示、送簽的檔名前綴與 PDF 標題，例如「住宅租賃契約書」。從 `src/lib/labels` 的 `documentNameOf` 取。 */
  readonly documentName: string;
  /** 甲乙方稱謂，從標籤對照表（src/lib/labels）取。 */
  readonly labels: PartyLabels;
  /** 這個類型的範本與選用條款庫，版本與審閱旗標見 template-registry。 */
  readonly templates: readonly ContractTemplate[];
  readonly optionalClauses: readonly OptionalClause[];
  /** 甲方或乙方在欄位裡對應的姓名與 email。 */
  party(fields: F, role: ContractPartyRole): PartyIdentity;
  /** 把當事人寫進欄位，回傳新物件。選定當事人簽署人時用。 */
  withParty(fields: F, role: ContractPartyRole, person: PartyIdentity): F;
  /** 當事人姓名與 email 欄位的標籤。執業主體是這一方時，這兩個欄位由簽署人帶入。 */
  partyFieldLabels(role: ContractPartyRole): readonly [string, string];
  /** 建約 wizard 第②步的必填欄位檢核，回傳缺漏欄位的標籤。 */
  missingFields(fields: F, attachments?: ContractAttachments): string[];
  /**
   * 同 `missingFields`，每一項多標明填這個欄位的精靈步驟（#261）。只有欄位拆成兩步的合約類型（委託管理）提供。
   * 標籤與順序必須與 `missingFields` 相同。
   */
  missingFieldsByStep?(fields: F, attachments?: ContractAttachments): Array<{ label: string; step: 'parties' | 'content' }>;
  /** 送簽前伺服器端的必填欄位檢核，回傳缺漏欄位的標籤。 */
  missingFieldsForSend(fields: F, attachments?: ContractAttachments): string[];
  /**
   * 這個類型能不能送簽。委託管理合約的送簽屬 MIL-77，在那之前只做到草稿與 PDF 預覽。
   * 送簽 route 與 wizard 第④步都看它，不判斷具體類型。
   */
  readonly sendSupported: boolean;
  /** 建立草稿時要不要選物件。租賃合約從物件建立，委託管理合約的租賃單位在委託標的清單。 */
  readonly requiresProperty: boolean;
  /** 建立草稿時的欄位快照。 */
  initialFields(input: InitialFieldsInput): F;
  listSummary(fields: F): ContractListSummary;
}
