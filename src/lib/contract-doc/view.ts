import type { CaseKind } from '../case-model';
import type { StatusTone } from '../status-presentation';
import type { DocActionKey } from './actions';
import type { DraftSendPlan } from './send-plan';

// 新版文件頁的資料形狀（#875，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md 的 4.6）。
// 合約是案件底下的文件，沒有自己的列表。畫面吃這個形狀；資料庫的資料由 derive.ts 換成這個形狀（#914、#986）。

export type SignStatus = 'signed' | 'current' | 'waiting' | 'declined';

export interface ContractDocParty {
  /** 這一方和案件的關係（case_members.relation），稱謂由關係推導，不看組織種類。 */
  relation: string;
  /** 法定稱謂，取自業務定義的席位，例如出租人、承租人、委託人。 */
  title: string;
  names: string[];
  /** 簽署人與當事人不同時的說明，例如法人由代表人簽署。 */
  note: string | null;
}

export interface ContractDocSigner {
  order: number;
  role: string;
  name: string;
  note: string | null;
  status: SignStatus;
  statusLabel: string;
  /** 已簽的日期；還沒簽是 null。 */
  signedOn: string | null;
}

export interface ContractDocView {
  /** 網址上的代號：合約的 ID（org.contracts.id）。 */
  id: string;
  caseId: string;
  /** 麵包屑的案件名稱：資產名稱。 */
  caseTitle: string;
  caseKind: CaseKind;
  caseName: string;
  /** 法定文件名，當標題。 */
  documentName: string;
  statusLabel: string;
  host: string;
  nextStep: { headline: string; owner: string | null; tone: StatusTone };
  parties: ContractDocParty[];
  signing: ContractDocSigner[];
  /** 簽署人與當事人的對照之外，合約條件與紀錄放在右側屬性欄。 */
  facts: { label: string; value: string }[];
  /**
   * 設備附件：每一列指到一件動產（data-model 2.2：movableId 與 provider）。
   * provider 是 host（主辦組織）或 owner（產權擁有方）；只顯示在畫面，不印在文件上。沒有附件的合約是 null。
   */
  equipment: { movableId: string; kind: string; name: string; provider: 'host' | 'owner'; providerLabel: string }[] | null;
  /**
   * 隨契約書附上的附件頁（#862）：包租契約書範本 v4 以上有附件一與附件三，連到 /contracts/[id]/attachments/[kind]。
   * 沒有附件頁的合約是 null 或不帶。
   */
  attachments?: { kind: 'condition' | 'repair'; label: string }[] | null;
  /** 範本還沒經法務審閱時，畫面要寫的標示，和 PDF 每頁印的是同一句。已審閱的範本是 null（#1195）。 */
  legalNotice?: string | null;
  /** 委託標的清單：每個租賃單位的委託範圍。 */
  targets: { unit: string; scope: string[] }[] | null;
  conditionReport: string | null;
  /** 連到的刊登的說明，例如「刊登中」。示範資料的刊登沒有對應的頁面，只有文字。 */
  listing: string | null;
  /** 連到的刊登的 ID（org.listings.id）。有值時畫面連到前台的刊登頁；示範資料是 null。 */
  listingId: string | null;
  /** 連到的刊登正在刊登中。前台只讀刊登中的，不是刊登中就不連過去。 */
  listingPublished: boolean;
  derivedFrom: string | null;
  /**
   * 衍生鏈的連結（#943，ADR-0006）。derivedFromId：這份草稿衍生自哪份合約（只有撤回後複製才有，拒簽後複製沒有）。
   * derivedContracts：從這份已撤回的合約複製出來的新草稿們。示範資料不帶。
   */
  derivedFromId?: string | null;
  derivedContracts?: { id: string; statusLabel: string }[];
  linkedDocuments: { title: string; statusLabel: string }[];
  /** time 是台北時間的時分；actor 是行為者的稱謂；note 是備註（撤回原因、拒簽原因）。示範資料只有 on 與 label。 */
  history: { on: string; label: string; time?: string; actor?: string; note?: string | null }[];
  signingRecord: { downloadable: boolean; label: string };
  /** 紙本簽署已送出（簽署方式是紙本、合約不是草稿）。文件頁據此顯示紙本簽署區塊，並把已簽 PDF 稱作掃描檔（#1085）。沒給時視為線上。 */
  paper?: boolean;
  /**
   * 操作區要顯示的操作（#941）：合約狀態與登入者權限的對照結果，只含已接上的。
   * 示範資料是空陣列；沒有寫入權限的人只拿到讀取操作（預覽、下載）。
   */
  actions: DocActionKey[];
  /** 委託已經結束，撤回之後不能複製為新草稿（#1675）。沒給時視為能複製。 */
  copyClosed?: boolean;
  /**
   * 草稿的送簽前判斷（#945）：還差的項目，與送簽確認視窗要列的簽署順序。
   * 只有草稿而且有寫入權限的人才帶；其餘是 null 或不帶（沒有寫入權限的人不拿到簽署人姓名與缺項）。示範資料不帶。
   */
  sendPlan?: DraftSendPlan | null;
  /**
   * 目前簽署人（#944）：重寄簽署通知的確認視窗要顯示姓名與 email，取得簽署連結的按鈕要寫姓名。
   * 只在兩個操作會出現時帶（簽署中、線上簽署、有寫入權限）；沒有寫入權限的人不帶，email 不離開伺服器。
   */
  currentSigner: { name: string; email: string } | null;
  /**
   * 包租契約書簽完之後的實際簽約日（#1315，台北日期 YYYY-MM-DD）。線上簽署是租賃雙方都完成電子簽署的那一天，
   * 紙本與範本 v4 是契約書印的立約日。還沒簽完、讀不到簽署日或其他合約類型是 null。有值時也列在屬性欄。
   */
  contractDate: string | null;
}
