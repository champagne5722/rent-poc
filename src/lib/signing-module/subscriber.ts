import type { OrgTx } from '../pg/with-tx';
import type { ProgressOutcome } from './progress';
import type { Signer, SignerVerifyMethod, SigningEvent, SigningMethod, SigningSubject, SigningSubjectType } from './provider';

// 模組拒絕操作。status 與 message 就是對外的回應碼與訊息。
export class SigningRefusal extends Error {
  override readonly name = 'SigningRefusal';
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** 同一個簽署標的有另一個送簽正在處理中，這次被擋下，沒有請服務商建立任務。呼叫端靠它知道原因，不必事後重查：那時另一個可能已經寫回結果（#1686）。 */
export class SendInProgressRefusal extends SigningRefusal {
  constructor() {
    super(409, '送簽處理中，請稍後再試');
  }
}

// 送簽時實際送給簽署服務商的驗證資訊：各簽署人驗證方式的聯集（服務商不送驗證時是空清單）與簽署人數量。
// 不含姓名、手機號碼與 email，能放進稽核事件的 payload。
export interface SentVerification {
  methods: SignerVerifyMethod[];
  signerCount: number;
}

// 送簽時，呼叫端交給訂閱者的業務資料。簽署模組不讀、不改，原樣傳給 onSent。
// 型別由訂閱者自己定義並檢查（例如合約的 ContractSendContext）。
export type SendContext = unknown;

// prepareOutcome 在交易外執行，沒有 tx。模組給一個函式，讓它開短的唯讀組織交易查本機資料。
export type ReadInOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>;

// 簽署事件進交易時，模組交給 onOutcome 的資料
export interface OutcomeContext {
  // 事件時間，ISO 8601。服務商沒有提供時用模組的現在時間。簽署當下的判定用它（ADR-0018 決議 11）。
  eventAt: string;
  // prepareOutcome 的回傳值，沒有實作 prepareOutcome 時是 undefined
  prepared?: unknown;
  // 處理當下的時間，ISO 8601。只有呼叫端注入時間時才有（模擬事件的 options.at，給種子與測試）：整串事件落在同一個過去的時間。
  // 真實的 webhook 沒有這個欄位，訂閱者用系統時鐘當處理時間。
  processedAt?: string;
}

// 模組交給 afterOutcome 的操作
export interface AfterOutcomeTools {
  voidTask(): Promise<void>;
  // 在這個事件所屬的組織開一個交易，給需要讀寫資料庫的訂閱者。afterOutcome 沒有 tx，組織只有模組知道。
  // 每次呼叫是獨立的交易，callback 內不得有外部 API 呼叫，也不得巢狀（withTx 的規則）。
  inOrg<R>(fn: (tx: OrgTx) => Promise<R>): Promise<R>;
}

// 簽署標的的訂閱者：簽署模組透過它通知業務實體，所以模組不依賴合約（ADR-0010 決議 7）。
// 新增一種簽署標的時，只提供一個訂閱者。
//
// 帶 tx 的方法在簽署模組開的組織交易內被呼叫，與簽署進度同一個交易（ADR-0010 決議 8，MIL-85）：
// 任一步丟例外，整個交易回滾，簽署進度與業務實體都不變，所以 webhook 重送可以重來。
// 這些方法不得呼叫外部 API，也不得自己開交易（withTx 不得巢狀）。
// 業務實體要用 tx 讀寫時，查詢靠 RLS 篩選，別的組織的簽署標的和不存在的沒有差別。
export interface SigningSubscriber {
  // 出現在對外訊息的名稱，例如「合約」
  readonly label: string;
  exists(tx: OrgTx, subject: SigningSubject): Promise<boolean>;
  // 業務實體目前的狀態。模擬簽署事件時回給呼叫端。
  currentStatus(tx: OrgTx, subject: SigningSubject): Promise<string>;
  // 業務實體是否已完成簽署。文件只在完成後存在，保存與下載前由這裡判定。
  isCompleted(tx: OrgTx, subject: SigningSubject): Promise<boolean>;

  // 送簽前的檢查，在呼叫服務商之前執行：業務實體現在不能送簽時拋 SigningRefusal，
  // 才不會在服務商多建一個用不到的任務。沒有這個檢查的訂閱者得不實作。
  // sendInfo.method 是這次送簽的方式（線上或紙本）。不依方式區分的檢查不必讀它。
  // sendInfo.at 是呼叫端指定的送簽時間（只給種子與測試用，網站的請求不帶）。沒給時用訂閱者自己的時鐘。
  beforeSend?(tx: OrgTx, subject: SigningSubject, sendInfo?: { method: SigningMethod; at?: Date }): Promise<void>;
  // 不帶服務商任務編號：訂閱者看不到它（ADR-0010）。
  // sent.context 是 signing.send 選項的 context，原樣傳入（MIL-70）
  // sent.signers 沒有手機號碼（只在記憶體）。sent.verification 是實際送出的驗證方式與簽署人數量，供稽核事件對帳（ADR-0098 決議 8）
  onSent(
    tx: OrgTx,
    subject: SigningSubject,
    sent: { signers: Signer[]; context?: SendContext; verification: SentVerification; at?: Date },
  ): Promise<void>;
  // outcomeContext 的 eventAt 是事件時間，prepared 是 prepareOutcome 的回傳值（MIL-70）
  onOutcome(
    tx: OrgTx,
    subject: SigningSubject,
    outcome: ProgressOutcome,
    outcomeContext: OutcomeContext
  ): Promise<void>;

  // 選填。簽署事件進交易之前呼叫，沒有 tx，可以呼叫外部來源（例如登錄資料）。
  // 回傳值放進 onOutcome 的 outcomeContext.prepared。拋例外時模組記 log 並當作沒有準備，不影響簽署進度。
  // read 開一個唯讀的組織交易，讀完就提交，供準備時查本機資料。外部來源的查詢放在 read 之外。
  prepareOutcome?(
    subject: SigningSubject,
    event: SigningEvent,
    eventAt: string,
    read: ReadInOrg
  ): Promise<unknown>;

  // 簽署標的沒有簽署任務時的撤回。不接受時拋 SigningRefusal。
  voidWithoutTask(tx: OrgTx, subject: SigningSubject, reason?: string): Promise<void>;

  // 交易提交後、模組保存文件之後呼叫，失敗不回滾狀態。需要寫資料庫時自己開交易。
  afterCompleted(subject: SigningSubject): Promise<void>;
  // 選填。每個被接受的簽署事件在交易提交後呼叫（全員完成時在 afterCompleted 之後），沒有 tx，能呼叫外部 API。
  // 需要寫資料庫時自己開交易，照 afterCompleted 的做法。
  // 拋例外時模組記 log，不影響 webhook 的回應碼，也不回滾已提交的狀態。
  // tools.voidTask 撤回這個簽署標的的簽署任務，與使用者手動撤回走同一條路徑。
  // 例如簽署當下不可簽章時自動撤回（MIL-75，ADR-0018 決議 11）。
  afterOutcome?(subject: SigningSubject, outcome: ProgressOutcome, tools: AfterOutcomeTools): Promise<void>;
}

// 簽署模組的訂閱者註冊：依 subject.type 分派。還沒有訂閱者的種類不註冊，模組對它回 404。
export type SigningSubscribers = Partial<Record<SigningSubjectType, SigningSubscriber>>;
