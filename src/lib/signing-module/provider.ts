import type { ContractFileKind, SignatureField, SignerRole } from '../types';
import type { TaskQuota } from './task-quota';
import type { CreateTaskOptions, SignerVerifyMethod } from './verification';

export type { CreateTaskOptions, SignerVerifyMethod, VerifyOccasion } from './verification';

// 簽署模組與簽署服務商之間的 seam（ADR-0010）。adapter 只翻譯服務商 API，不含領域邏輯。

// 簽署標的的種類（ADR-0010 決議 2、ADR-0051 決議 1）。每種對到一個訂閱者，模組不依種類分支。
// 中間三種是 E 線的文件，識別字與簽章分流規則表的文件類型相同（signature-routing 的 DOCUMENT_TYPES）。
// 新增一種標的：加進這裡、提供訂閱者、在 index.ts 註冊。
export const SIGNING_SUBJECT_TYPES = [
  'contract',
  'handover_certificate',
  'deposit_settlement',
  'deposit_refund_certificate',
  // 共有人同意書的簽署要求（#536）。簽署人角色是 co_owner，每個任務一位簽署人。
  'co_owner_consent',
  // 包租契約的附件二與不動產說明書（#855，ADR-0112 決議 5、6）。存在 org.documents
  'sublease_consent',
  'property_disclosure',
] as const;
export type SigningSubjectType = (typeof SIGNING_SUBJECT_TYPES)[number];

// 簽署標的：送簽文件所屬的業務實體。
export interface SigningSubject {
  type: SigningSubjectType;
  // 業務實體的 ULID。簽署任務表的 subject_id 是文字，有 ULID 格式的 CHECK
  id: string;
}

export type SigningEventType = 'signed' | 'completed' | 'declined' | 'voided';

// 簽署事件：服務商回報、轉成平台標準形式的事件
export interface SigningEvent {
  type: SigningEventType;
  email?: string;
  reason?: string;
  // 事件時間，ISO 8601。服務商沒有提供時不帶。
  occurredAt?: string;
}

// 文件只傳資料。座標轉換與檔名清洗在 adapter。
export interface SignableDocument {
  fileName: string;
  pdf: Uint8Array;
  pageSize: { width: number; height: number };
}

// 簽署序列的一位簽署人。陣列順序就是簽署順序。
export interface Signer {
  // 主要角色
  role: SignerRole;
  name: string;
  email: string;
  // 同一人兼任時的其他角色（ADR-0018 決議 9）。記在 signers 表，查簽署進度時回傳。
  // 兼任角色的簽署區域放在 signatureFields，該區域的 signer 欄位是對應的角色。
  concurrentRoles?: SignerRole[];
  // 這位簽署人的驗證方式覆寫，規則表的席位填入。第一版沒有任何席位覆寫。
  // 不填時用簽署人驗證設定（verification.ts，ADR-0098）。只在服務商會送驗證時才會送出，不會存進 signers 表。
  verifyMethods?: SignerVerifyMethod[];
  // 手機號碼，驗證方式含 sms 時必填。只在記憶體傳遞：不得寫入簽署人表、outbox、簽署事件、稽核事件與日誌。
  // 電話與身分證字號不得寫入 signers 表（ADR-0098 決議 4）。twca_mid 第一版不支援。
  phone?: string;
  signatureFields: SignatureField[];
}

// 當前簽署人：簽署模組回給呼叫端的簽署人資訊
export type CurrentSigner = Pick<Signer, 'role' | 'name' | 'email'>;

// 解析 webhook 的四種結果
export type ParsedWebhook =
  | { kind: 'ping' }
  | { kind: 'ignored' }
  | { kind: 'invalid'; status: 400 | 401; reason: string }
  | { kind: 'event'; taskRef: string; event: SigningEvent };

export type WebhookHeaders = Pick<Headers, 'get'>;

// 簽署服務商的識別字，記在簽署任務上。paper 是紙本簽署：雙方在紙本簽章，對方在確認連結確認（MIL-207）。
export type SigningProviderId = 'dottedsign' | 'mock' | 'paper';

// 簽署方式，送簽時指定。線上用模組的預設服務商（點點簽或 mock），紙本用 paper。
export type SigningMethod = 'online' | 'paper';
export const SIGNING_METHODS: readonly SigningMethod[] = ['online', 'paper'];

export interface SigningProvider {
  readonly id: SigningProviderId;
  readonly mode: 'mock' | 'live';
  // 服務商不支援的操作與對外訊息。簽署模組會先看這裡，再做其他檢查。
  readonly unsupported: {
    signLink?: string;
    resend?: string;
    simulate?: string;
    // 服務商沒有的檔案種類。簽署模組不保存這些種類，下載時回這裡的訊息。
    files?: Partial<Record<ContractFileKind, string>>;
  };
  // 選填。不經 webhook、由平台自己的程式直接送進來的事件種類（紙本的對方確認或否認）。
  // 沒有這個欄位的服務商，模組不接受 ingestDirectEvent。
  // webhook 有驗簽，直接送入的事件沒有，所以必須逐種列出。
  readonly directEvents?: readonly SigningEventType[];
  // 這個服務商會不會把驗證方式送出去：點點簽要全域開關 DOTTEDSIGN_VERIFY_SIGNERS 已開，mock 一律會，紙本不會。
  // 會送驗證時，驗證方式含 sms 而簽署人沒有手機號碼，送簽必須失敗（ADR-0098 決議 6）。
  readonly sendsVerification: boolean;
  // 驗證方式含 sms 而簽署人沒有手機號碼時丟例外，不建立任務。服務商拒絕驗證設定時丟 SignerVerificationError。
  createTask(input: {
    subject: SigningSubject;
    document: SignableDocument;
    signers: Signer[];
    options?: CreateTaskOptions;
  }): Promise<{ taskRef: string }>;
  getSignLink(taskRef: string, email: string, redirectUrl?: string): Promise<string>;
  // 重寄通知信給指定的簽署人（當前待簽方）。服務商以任務編號加 email 定位收件人。
  resend(taskRef: string, email: string): Promise<void>;
  voidTask(taskRef: string): Promise<void>;
  // 下載任務的文件本體。失敗時拋出的訊息會記進保存失敗紀錄。
  downloadFile(taskRef: string, kind: ContractFileKind): Promise<Uint8Array>;
  parseWebhook(rawBody: string, headers: WebhookHeaders): ParsedWebhook;
  // 選填。主動向服務商查任務目前的狀態（webhook 遺失時的補償，#1126）。
  // 服務商回終局狀態（完成、拒簽、撤回）時回標準化的事件，其餘（進行中、過期等）回 null。
  // 沒有這個欄位的服務商（mock、紙本）不參與補償。
  fetchTerminalEvent?(taskRef: string): Promise<SigningEvent | null>;
  // 選填。往回 24 小時用了幾個任務（#1445）。點點簽沙盒才有數字，正式環境回不適用；沒有這個欄位的服務商（mock、紙本）由模組回不適用。
  // 建立任務時額度用完，服務商丟 TaskQuotaExceeded。
  taskQuota?(): Promise<TaskQuota>;
}
