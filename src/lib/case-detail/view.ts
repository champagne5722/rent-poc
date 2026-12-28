import type { CaseEndSource } from '../case-end-source';
import type { NoticeHold } from '../termination-notices/advance';
import type { NoticeGiver, TerminationBasis, TerminationCause } from '../termination-notices/rules';
import type { CaseKind, CaseState, DocumentStatus, SpineStep } from '../case-model';
import type { MyTodoBasis } from '../my-todo/row';
import type { StatusTone } from '../status-presentation';
import type { DocActionKey } from '../contract-doc/actions';
import type { DraftSendPlan } from '../contract-doc/send-plan';
import type { AbandonView } from '../case-abandon-view';
import type { CoOwnerGap } from './co-owner-consent';
import type { CaseDetailMandateEnd } from './mandate-end';
import type { DocumentTone } from './words';

// 新版案件詳情的資料形狀（#874，規格 docs/ui/daily-tasks.md 的 T7、docs/ui/linear-patterns.md 的 L9 到 L12）。
// 畫面吃這個形狀，資料目前來自示範資料，之後來自資料庫。步驟、前提、文件項目與進度由 case-model 推導，頁面不自己判斷。

/** 文件項目：像議題的子議題，一項一列，寫出狀態與下一步。 */
export interface CaseDetailItem {
  requirementKey: string;
  title: string;
  required: boolean;
  status: DocumentStatus;
  statusLabel: string;
  /** 下一步；已完成的項目沒有。 */
  next: string | null;
  tone: DocumentTone;
  /** 這一項有文件頁時，文件頁網址上的代號；還沒有文件頁的項目是 null（#875）。 */
  documentId: string | null;
}

/**
 * 前提案件。前提屬於別家業者時只有生效與否（ADR-0106 決議 3），沒有狀態、主辦與連結；
 * 屬於同一家業者時才多寫案件狀態，並在看得到時附連結。
 */
export type CaseDetailPrerequisite =
  | { own: false; caseName: string; effective: boolean }
  /** ended：前提案件曾經生效，現在已經結束（#1675）。其他情況不帶。 */
  | { own: true; caseName: string; effective: boolean; ended?: boolean; stateLabel: string; caseId: string | null };

/** 目前待辦的期限與依據（#900）。文字與推導沿用「我的待辦」（lib/my-todo），這裡只放形狀。 */
export interface CaseDetailDeadline {
  /** 可簽日是最早可以簽的日子，不是截止日，所以和期限分開稱呼。 */
  dueLabel: '期限' | '可簽日';
  dueDate: string | null;
  dueText: string | null;
  basis: MyTodoBasis;
}

/** 案件成員的一列（#966）：這件案件的當事人與他們在案件裡的關係。 */
export interface CaseDetailMember {
  id: string;
  /** 關係的名稱，例如出租人、承租人、共同承租人。 */
  relationLabel: string;
  name: string;
  /** 只給主辦組織；別的組織的成員只看到關係與姓名。 */
  email: string | null;
  /** 這位成員的 party 編號，現場確認指定承租人用（#1040）。只給主辦組織；別的組織的成員是 null。 */
  partyId?: string | null;
  /** 是承租人或共同承租人（點交要他確認的人）。 */
  tenant?: boolean;
  /** 加入的日期（台北日期）。 */
  joinedOn: string;
  /** 關係還有效。已結束的成員仍列出，標已結束。 */
  active: boolean;
}

/** 案件成員可打開的合約文件（#952）：只列非草稿的合約，連到縮減檢視。 */
export interface CaseDetailMemberDocument {
  contractId: string;
  /** 法定文件名。 */
  title: string;
  statusLabel: string;
}

/**
 * 案件詳情的主要動作（#945）：下一步那一項合約文件的送簽、複製為新草稿與撤回。
 * 操作由文件頁同一份判斷（lib/contract-doc/actions）給出，只含案件詳情放的三種。
 * 主辦組織裡有寫入權限或撤回權限的人才帶，只有撤回權限時只放撤回（#1668）；案件成員、viewer 與示範資料不帶，畫面不顯示任何動作。
 */
export interface CaseMainAction {
  contractId: string;
  /** 法定文件名，確認視窗的標題用。 */
  documentName: string;
  /** 依畫面順序：主要動作在前，撤回在後。可能是空陣列（草稿還不能送簽，只列缺項）。 */
  keys: DocActionKey[];
  /** 主要按鈕，至多一個；沒有時是 null。 */
  primary: DocActionKey | null;
  /** 委託已經結束，撤回之後不能複製為新草稿（#1675）。撤回的確認視窗與回饋不提複製。 */
  copyClosed?: boolean;
  /** 草稿的送簽前判斷：缺項與簽署順序。不是草稿是 null 或不帶。 */
  sendPlan?: DraftSendPlan | null;
}

/** 委託租賃案件底下，一件仲介成交的租約（#1048）。經紀業者只看得到租約的狀態與自己做的兩件事，看不到承租人。 */
export interface CaseDetailBrokeringTask {
  leaseCaseId: string;
  /** 租約案件編號的短碼，畫面用來區分多件租約。 */
  label: string;
  /** 租約還是草稿，才能指派與上傳。 */
  draft: boolean;
  brokerEmploymentId: string | null;
  brokerName: string | null;
  disclosureStatus: 'draft' | 'signing' | 'completed' | 'declined' | 'voided' | null;
  disclosureFileName: string | null;
}

/**
 * 經紀業者的委託租賃案件頁（#1048）：指派經紀人與上傳不動產說明書。只給主辦的經紀業者；
 * canEdit 是登入者有沒有 `mandate.broker_lease` 權限，沒有時只看狀態，沒有按鈕。
 */
export interface CaseDetailBrokering {
  tasks: CaseDetailBrokeringTask[];
  candidates: { employmentId: string; name: string }[];
  canEdit: boolean;
}

/**
 * 文件項目列上的操作（#1047、#1084）：附件二單獨重送、不動產說明書送簽、已簽檔下載、簽署中的撤回。
 * send 是 null 時不畫按鈕；enabled 是 false 時按鈕停用，旁邊寫 disabledReason。
 * 確認視窗用 documentName 與 recipients（依簽署順序）。
 */
export interface CaseDetailDocumentAction {
  type: 'sublease_consent' | 'property_disclosure';
  send: { label: string; enabled: boolean; disabledReason: string | null; recipients: { role: string; name: string }[]; documentName: string } | null;
  download: { documentId: string; label: string } | null;
  /** 簽署中的撤回（#1084）。notified 是已收到簽署通知的對象：已簽的與輪到的那一位，還沒輪到的不列。null 時不畫按鈕。 */
  withdraw: { label: string; documentId: string; documentName: string; notified: { role: string; name: string; signed: boolean }[] } | null;
}

/**
 * 概況最後的「放棄案件」入口（#1049）：樣子由 lib/case-abandon-view 決定。
 * abandon 是能直接放棄（draft 標示案件還是草稿）；withdraw_first 是還有文件在簽，只說明先撤回送簽；
 * abandon_completed 是契約已簽完，要確認雙方已同意終止契約並填原因。
 */
export type CaseDetailAbandon = NonNullable<AbandonView>;

/** 轉租案件「通知出租人」的狀態（#1050）。寄送中是已排入、等寄出結果。 */
export type CaseDetailLessorNoticeKind = 'not_sent' | 'sending' | 'sent' | 'failed' | 'recorded';

/**
 * 轉租案件生效後的「通知出租人」區（#1050，ADR-0112 決議 7）。只有主辦組織的轉租案件、轉租合約已簽完才帶。
 * 判斷在 lib/case-detail/lessor-notice；寄送結果與收件人來自 getSubleaseOwnerNoticeStatus（#1086）。
 */
export interface CaseDetailLessorNotice {
  kind: CaseDetailLessorNoticeKind;
  /** 已過通知期限而且還沒通知。 */
  overdue: boolean;
  completedOn: string | null;
  dueOn: string | null;
  /** 寄送失敗時的整理過的原因（固定句子，不含收件人與錯誤原文）。 */
  failureReason: string | null;
  /** 最近一封寄送失敗。狀態是寄送失敗，或先前已寄出、最近一封重寄失敗（狀態仍是已寄出）。 */
  latestFailed: boolean;
  /** 最近一次寄出的日期（台北）。 */
  lastSentOn: string | null;
  /** 重寄時信會寄到的地址（目前的出租人）。沒有能收 email 的出租人時是 null。 */
  recipient: string | null;
  canResend: boolean;
  canRecord: boolean;
  /** 已記錄的書面通知。憑證另走下載連結。 */
  record: { notifiedOn: string; methodLabel: string; note: string | null; hasEvidence: boolean; evidenceName: string | null; recordedOn: string } | null;
  /** 寄送紀錄，新的在前。 */
  history: { id: string; originLabel: string; delivery: 'sent' | 'sending' | 'failed'; on: string; recipient: string; failureReason: string | null }[];
}

/** 轉租同意確認書交給一位承租人或共同承租人的樣子（#1051）。文字與可用的操作由 lib/case-detail/consent-delivery 決定。 */
export interface CaseDetailConsentRecipient {
  /** 重寄與取得連結時指定收件人用，取自交付狀態。null 是合約上沒有 Email 的承租人。 */
  partyId: string | null;
  name: string;
  relationLabel: string;
  /** 可寄的 Email。沒有時是 null。 */
  email: string | null;
  /** 交付信排隊中。取得連結時排隊中的信不會再寄，確認視窗要寫明。 */
  queued: boolean;
  /** 先前真的寄出過信，或業者取得過連結。更正 Email 時才有「先前的連結會失效」可寫。 */
  hadLink: boolean;
  statusLabel: string;
  tone: 'done' | 'current' | 'error';
  /** 狀態的原因與業者的下一步。 */
  help: string;
  canResend: boolean;
  canIssueLink: boolean;
}

/**
 * 轉租案件的「轉租同意確認書的交付」區（#1051，#1053 的交付狀態）。只有主辦組織的轉租案件、而且讀得到交付狀態才帶。
 * applicable 是 false 時（被拒簽、撤回或案件放棄）沒有收件人，只寫連結已失效。
 */
export interface CaseDetailConsentDelivery {
  applicable: boolean;
  /** 更正 Email 後系統會自動對新收件人交付：有電子檔，而且平台寄信。 */
  autoRedelivery: boolean;
  recipients: CaseDetailConsentRecipient[];
  /** 不適用時寫明原因與連結已失效。適用時是 null。 */
  note: string | null;
  /** 先前的交付（更正 Email 前、被拒簽或撤回的合約）連結已失效。沒有先前的交付是 null。 */
  formerNote: string | null;
  /** 還有人沒交付時的提醒。提醒，不擋簽署。 */
  reminder: string | null;
}

/**
 * 案件詳情的共有人同意區（#1052）。三種樣子，資料形狀就決定了誰看得到什麼：
 * manage：屋主主辦的案件。畫面自己讀 /api/contracts/[id]/co-owner-consents，顯示票數與每位共有人一列，草稿時能上傳與撤下。
 * status：業者主辦的案件。只有完成了沒有與原因，這個形狀沒有票數、共有人姓名與列號的欄位（#957 的個資限制）。
 * owner_member：屋主在業者主辦的案件。看到完成了沒有與原因，補同意書到申請詳情。
 * met 是 registry.case_co_owner_consent_met 的答案，和案件列表同一個讀取（case-store/gate-facts）。
 */
export type CaseDetailCoOwnerConsent =
  | { mode: 'manage'; met: boolean | null; gap: CoOwnerGap | null; contractId: string; propertyId: string; draft: boolean }
  | { mode: 'status'; met: boolean | null; gap: CoOwnerGap | null }
  | { mode: 'owner_member'; met: boolean | null; gap: CoOwnerGap | null; requestId: string | null };

export interface CaseDetailView {
  id: string;
  /** 資產名稱：物件地址，一個租賃單位時寫到單位。 */
  title: string;
  kind: CaseKind;
  caseName: string;
  state: CaseState;
  stateLabel: string;
  stateTone: StatusTone;
  step: SpineStep;
  /** 第幾步，共六步。 */
  stepNumber: number;
  host: string;
  /**
   * 標題下一行：現在卡在哪裡。owner 是負責的人，沒有時不寫。
   * linkCaseId：下一步在另一件案件處理時，那件案件的編號（#1475：來源案件指向進行中的續約案件）。沒有時不帶。
   */
  nextStep: { headline: string; owner: string | null; tone: StatusTone; linkCaseId?: string | null };
  prerequisites: CaseDetailPrerequisite[];
  /** 到簽約的進度 n/m（ADR-0113 決議 6）。 */
  progress: { done: number; total: number };
  /** 生效前必須完成的文件項目，進度 n/m 只算這一組。 */
  signingItems: CaseDetailItem[];
  /** 選填的項目與生效後才做的項目。 */
  otherItems: CaseDetailItem[];
  /** 目前待辦的期限依據；沒有期限的案件是空陣列，畫面不顯示這一段。 */
  deadlines: CaseDetailDeadline[];
  /** 右側屬性欄。 */
  facts: { label: string; value: string }[];
  /**
   * 資料範圍。host 是主辦組織，有文件項目與前提；member 是別的組織的案件成員，只有概況（讀不到推導文件項目的事實）。
   * 示範資料沒有這個欄位，視為 host。
   */
  scope?: 'host' | 'member';
  /** 租賃案件的業務類型（自管或代管）。點交用它判斷有沒有點交證明（#1040）。其他案件是 null，示範資料不帶。 */
  businessType?: string | null;
  /** 案件成員（#966）。示範資料沒有這一段。 */
  members?: CaseDetailMember[];
  /** 案件成員（屋主、委託人）的文件區（#952）。只有 scope 是 member 而且得讀縮減檢視的身分有值，其餘是空陣列或不帶。 */
  memberDocuments?: CaseDetailMemberDocument[];
  /** 能加入共同承租人：主辦組織的管理員與業務人員，租賃案件，案件還沒結束（`case_member.manage`）。 */
  canAddCoLessee?: boolean;
  /** 文件項目列上的操作（#1047），鍵是文件項目的 requirementKey。只有主辦組織的案件帶。 */
  documentActions?: Record<string, CaseDetailDocumentAction>;
  /** 主要動作（#945）。沒有時不帶。 */
  mainAction?: CaseMainAction;
  /** 放棄案件的入口（#1049）。只有主辦組織的管理員與業務人員、案件在草稿或簽署中才帶。 */
  abandon?: CaseDetailAbandon;
  /** 委託管理與委託租賃的到期與終止（#1044）。只有主辦組織的這兩種案件，在生效中、已到期、已終止時帶。 */
  mandateEnd?: CaseDetailMandateEnd;
  /** 轉租案件的「通知出租人」區（#1050）。沒有時不帶。 */
  lessorNotice?: CaseDetailLessorNotice;
  /** 轉租案件的「轉租同意確認書的交付」區（#1051）。沒有時不帶。 */
  consentDelivery?: CaseDetailConsentDelivery;
  /** 能更正承租人與共同承租人的 Email（`case_member.manage`，#1051）：條件和 canAddCoLessee 相同。 */
  canCorrectMemberEmail?: boolean;
  /** 共有人同意區（#1052）。單獨所有、轉租案件與不適用的案件不帶。 */
  coOwnerConsent?: CaseDetailCoOwnerConsent;
  /** 仲介成交的租約要做的事（#1048）。只有主辦的委託租賃案件，而且已有成交的租約時才帶。 */
  brokering?: CaseDetailBrokering;
  /** 續約（#1475）。只有主辦組織讀得到；別的組織的成員、承租人與示範資料不帶。 */
  renewal?: CaseDetailRenewal;
  /** 結案後結束的來源（#1556）：expiry 到期、early_termination 提前終止、renewal 續約、before_start_cancellation 起租前解除。只有主辦組織讀得到；還沒結案或沒有紀錄是 null。 */
  endSource?: CaseEndSource | null;
  /** 有效的終止通知（#1603）。只有主辦組織讀得到，沒有通知時是 null。退租中與結案後都還在，用來分出提前終止的依據。 */
  terminationNotice?: CaseDetailTerminationNotice | null;
}

/** 案件詳情的終止通知：終止日、依據，與案件為什麼還留在生效中。 */
export interface CaseDetailTerminationNotice {
  id: string;
  givenBy: NoticeGiver;
  basis: TerminationBasis;
  cause: TerminationCause | null;
  servedOn: string;
  terminationDate: string;
  /** 還留在生效中的原因。已進退租中之後是 null。 */
  hold: NoticeHold | null;
}

/**
 * 案件詳情的續約資料（#1475，規格 #1471）。同一個形狀描述兩邊：這件案件當作來源案件（能不能續約），與這件案件是續約案件（續約自哪一件）。
 */
export interface CaseDetailRenewal {
  /** 這件案件現在能續約：生效中的租賃自管案件、目前的契約已簽完、沒有進行中的續約案件。 */
  canRenew: boolean;
  /**
   * 不能續約的原因碼。能續約時是 null。
   * not_self_managed_lease：不是租賃自管的案件。case_not_in_force：不是生效中或沒有已簽完的租賃契約。renewal_exists：已有進行中的續約案件。
   */
  blockCode: 'not_self_managed_lease' | 'case_not_in_force' | 'renewal_exists' | null;
  /** 快到期：生效中的租賃自管案件，租期迄日前 60 日內（含迄日當天）或已屆滿。60 日取自「我的待辦」的租約將到期。其他狀態是 false。 */
  expiringSoon: boolean;
  /** 進行中的續約案件（狀態不是已放棄，也不是已結案）與它的起租日（案件的租期起日；還沒送簽時取契約草稿的起日，沒填是 null）。沒有時是 null。 */
  renewalCase: { caseId: string; state: CaseState; startDate: string | null } | null;
  /** 這件案件是續約案件時，續約自哪一件：來源案件的編號、標題、租期迄日。不是續約案件時是 null。 */
  renewedFrom: { caseId: string; title: string; termEnd: string | null } | null;
  /** 續約案件生效後：awaiting_start 是已簽約，等起租（今天早於起租日）；in_term 是新租期中。還沒生效或不是續約案件時是 null。 */
  phase: 'awaiting_start' | 'in_term' | null;
  /**
   * 來源契約照舊條件延續到哪一天（新契約起日的前一日，民法第 451 條）。兩邊都讀得到：續約案件那一側用自己的起日，
   * 來源案件那一側用進行中續約案件的起日。起日還沒填、沒有續約時是 null。
   */
  sourceContinuesUntil: string | null;
  /** 續約案件在簽署中而起租日已經過了（起租日當天不算）。只提醒，不擋簽署，系統不自動撤回。 */
  startPassedWhileSigning: boolean;
  /**
   * 續約案件要登錄押金（#1557）：上一件案件已因續約結束，沒有押金轉入，契約約定了押金，而這件案件還沒有登錄過押金。
   * 屋主已經收過的押金要在這件案件登錄。登錄之後是 false。
   */
  depositToRecord: boolean;
  /** 續約案件的起租日：案件的租期起日，還沒送簽時取契約草稿的起日。不是續約案件或還沒填時是 null。 */
  startDate: string | null;
}
