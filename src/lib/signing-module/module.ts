import { createHash } from 'node:crypto';
import { appendAudit } from '../audit';
import { termOverlapRefusalOf } from '../case-term-overlap';
import { buildObjectKey, parseObjectKey, sha256Hex, type FileStore } from '../file-store';
import { jsonError } from '../http';
import { settledWork, systemWork, type OrgContext, type OrgTx } from '../pg/with-tx';
import { OrgContextRequired, Unauthenticated } from '../request-context';
import { CONTRACT_FILE_KINDS, CONTRACT_FILE_LABELS } from '../types';
import type { ContractFileKind } from '../types';
import { defaultSigningDb, type SigningDb } from './db';
import {
  claimInbox,
  failInbox,
  finishInbox,
  insertInbox,
  listPendingInbox,
  recoverStaleInbox,
  type InboxStatus,
} from './inbox';
import {
  claimOutbox,
  completeOutbox,
  enqueueOutbox,
  enqueueSignTaskCreation,
  failOutbox,
  findOpenOutbox,
  lockOutbox,
  recordUnrecordedTask,
  listDueOutbox,
  SIGN_TASK_ACTIONS,
  recoverStaleOutbox,
  retargetOutbox,
  type OutboxRow,
  type OutboxStatus,
} from './outbox';
import { explainResendError, isMailFailed, isRateLimited } from './resend-errors';
import { assertClock, dbNow } from '../pg/clock';
import { newUlid } from '../pg/ulid';
import { advanceProgress, normalizeEmail, type ProgressOutcome } from './progress';
import type {
  CurrentSigner,
  SignableDocument,
  Signer,
  SigningEvent,
  SigningEventType,
  SigningMethod,
  SigningProvider,
  SigningProviderId,
  SigningSubject,
  WebhookHeaders,
} from './provider';
import { SIGNING_METHODS } from './provider';
import {
  effectiveVerifyMethods,
  findPhoneProblems,
  phoneProblemMessage,
  SignerVerificationError,
  withoutPhone,
  type CreateTaskOptions,
  type SignerVerifyMethod,
} from './verification';
import { getSignTaskFile, listSignTaskFiles, upsertSignTaskFile, type SignTaskFile } from './sign-task-files';
import { TaskQuotaExceeded, type TaskQuota } from './task-quota';
import {
  currentSignerOf,
  findSignTask,
  findSignTaskByRef,
  findSignTaskRoute,
  insertSignTaskReclaim,
  signTaskReclaimExists,
  listStalledTasks,
  recordSignedAt,
  findSignTasks,
  insertSignTask,
  saveProgress,
  signTaskRouteExists,
  toSigningProgress,
  type SignTaskRecord,
  type SigningProgress,
} from './sign-task-store';
import {
  SendInProgressRefusal,
  SigningRefusal,
  type AfterOutcomeTools,
  type OutcomeContext,
  type ReadInOrg,
  type SendContext,
  type SigningSubscriber,
  type SigningSubscribers,
} from './subscriber';

// 簽署模組（ADR-0010）：route handler 只呼叫這裡，服務商細節都在 adapter，
// 業務實體的細節都在訂閱者。介面一律回傳 Promise，呼叫端看不到服務商任務編號。
//
// 資料在 PostgreSQL（MIL-85）。每個操作拆成「交易、外部呼叫、交易」，交易內沒有外部 API 呼叫（ADR-0012 決議 10）：
// - 簽署進度、業務實體狀態與歷程在同一個交易寫入，任一步失敗整筆回滾（ADR-0010 決議 8）。
// - 對外呼叫（建立、撤回、重寄）先在交易內寫 outbox 列，提交後在同一請求內派送一次（ADR-0020 決議 5）。
//   建立簽署任務失敗不自動重試，撤回與重寄失敗留待排程重試（drain-outbox 屬 MIL-86）。

export { SigningRefusal } from './subscriber';

// 平台的簽署任務
export interface SignTask {
  subject: SigningSubject;
  mode: SigningProvider['mode'];
}

// webhook 的回應碼與回應內容
export interface WebhookAck {
  status: number;
  body: { ok: true; ping?: true; ignored?: true; queued?: true } | { error: string };
}

// mock advance 可模擬的簽署事件。撤回有自己的操作。
const SIMULATABLE_EVENTS: readonly SigningEventType[] = ['signed', 'completed', 'declined'];

export interface SigningModuleDeps {
  // 線上簽署的服務商（點點簽或 mock）。送簽沒指定方式時用它，webhook 也只由它解析。
  provider: SigningProvider;
  // 其他啟用的服務商，例如紙本。簽署任務記著自己的服務商，撤回、補抓、下載依任務的服務商分派。
  // 服務商的 id 不得重複。送簽選了沒有啟用的方式時，模組回 409。
  otherProviders?: readonly SigningProvider[];
  // 以 subject.type 為鍵
  subscribers: SigningSubscribers;
  // 文件本體的儲存（signed-document 用途）。文件紀錄只記物件 key 與 SHA-256（MIL-87）。
  files: FileStore;
  // 模擬簽署事件（mock advance）的事件時間來源，只有測試傳。沒傳時，沒有指定時間的寫入（送簽時間、沒有事件時間的事件）
  // 由資料庫在寫入當下取（control.clock_now()），不用應用伺服器的時鐘（#856，ADR-0115 補充 1）。真實 webhook 的事件時間由服務商提供。
  now?: () => Date;
  // 取得資料庫交易的方式。預設用目前請求的組織脈絡與 withTx，測試可以換成固定組織。
  db?: SigningDb;
  // 簽署人驗證設定（ADR-0098）：同意書與四種合約的線上簽署共用的驗證方式清單。預設是空清單，不驗證。
  // 席位有覆寫時用覆寫（Signer.verifyMethods）。驗證方式只有這一個來源，adapter 沒有退回 email 的行為。
  signerVerification?: readonly SignerVerifyMethod[];
  // 簽署服務商回 403068（驗證額度用完）時呼叫。送簽照常失敗，這個函式只負責通知平台營運者。
  // 它拋例外時模組只記 log。沒給時只記 log。既有的通知機制沒有給平台營運者的站內通道，所以這裡只是接點（#533）。
  onVerifyQuotaExhausted?: () => Promise<void>;
}

// 保存一種文件的結果
export interface SaveFileResult {
  kind: ContractFileKind;
  ok: boolean;
  error?: string;
}

// 保存文件的選項。一律處理服務商有的全部種類。
export interface SaveFilesOptions {
  /** 已保存的也重抓。沒帶時只補抓沒保存好的。 */
  force?: boolean;
}

// 送簽的選項
/** 撤回的選項。reason 是使用者填的撤回原因，寫進撤回事件（目前只有合約的歷程用它）。 */
export interface VoidOptions {
  reason?: string;
}

export interface SendOptions {
  // 簽署方式。沒給時是線上（模組的預設服務商）。紙本要模組有啟用 paper 服務商。
  method?: SigningMethod;
  // 業務資料，原樣交給訂閱者的 onSent，在送簽交易內使用（MIL-70）。例如簽章紀錄的送簽資料。
  // 模組不讀、不改。丟例外時整個送簽回滾。
  context?: SendContext;
  // 建立簽署任務的選項：關閉服務商的邀請信與提醒、轉交、驗證時機。沒給的欄位維持服務商的預設（現行行為）。
  taskOptions?: CreateTaskOptions;
  // 與建立簽署任務同一個交易執行（簽署進度、合約狀態與歷程已寫入後）。
  // 丟例外時整個送簽回滾。交易內不得有外部 API 呼叫。
  alsoInTx?: (tx: OrgTx) => Promise<void>;
  // 確認要簽的文件和業務資料現在的內容相同（#1589）。不同時丟 SigningRefusal，這次送簽不成立。
  // 呼叫兩次：第一個交易寫 outbox 之前（不建立任務），第二個交易寫回結果之前（已建立的任務會撤回）。
  // 它必須鎖住業務資料，鎖在交易結束才放開。交易內不得有外部 API 呼叫。
  verifyInTx?: (tx: OrgTx) => Promise<void>;
  // 送簽時間，由呼叫端注入。沒給時用模組的時鐘（now）。簽署任務的建立時間、合約的送簽歷程與案件的送簽時間都用它。
  // 只有種子與測試傳這個值。route 不傳，也不得從請求內容取值：送簽時間有法律效果（#856）。
  at?: Date;
}

// 模擬簽署事件的選項
export interface SimulateOptions {
  // 事件發生的時間，由呼叫端注入，沒給時用模組的時鐘。同一個簽署任務的事件時間必須不早於送簽時間，順序由呼叫端負責。
  // 只有種子與測試傳這個值。mock advance 的 route 不傳，也不得從請求內容取值（#856）。
  at?: Date;
}

// 簽署事件的交易前準備結果（prepareEvent）：事件時間與訂閱者 prepareOutcome 的回傳值
interface PreparedEvent {
  eventAt: string;
  prepared?: unknown;
}

// 下載端點回給使用者的文件
export interface DownloadedFile {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}

// 處理一列 inbox 的結果。webhook 請求內的第一次處理與排程（drain-inbox）共用。
export type InboxResult =
  | { kind: 'done' }
  | { kind: 'ignored'; reason: string }
  | { kind: 'deferred'; reason: string; status: InboxStatus }
  | { kind: 'failed'; error: string; status: InboxStatus }
  | { kind: 'not_claimed' };

// 派送一列 outbox 的結果。排程（MIL-86）與請求內派送共用。
export type DispatchResult =
  // files 只有請求內的補抓才有：這次處理的每種文件的結果。整個工作中途丟例外時沒有
  | { kind: 'done'; files?: SaveFileResult[] }
  | { kind: 'skipped'; reason: string }
  | { kind: 'failed'; error: string; status: OutboxStatus; files?: SaveFileResult[] }
  | { kind: 'not_claimed' };

// 主動查詢補償的結果（#1126）。waiting：服務商還沒到終局狀態，什麼都沒改。
export type ReconcileResult =
  | { kind: 'waiting' }
  | { kind: 'applied'; event: SigningEventType; result: InboxResult }
  | { kind: 'failed'; error: string };

/** 全員已簽、系統最近一次處理到它之後超過這段時間還沒完成，才向服務商查（建議值 10 分鐘）。 */
export const RECONCILE_MIN_AGE_MS = 10 * 60 * 1000;
/** 系統最近一次處理到它之後超過這段時間就不再查，避免永遠卡住的任務每次排程都占名額。 */
export const RECONCILE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

// 物件 key：org/<org_id>/sign-tasks/<簽署任務 id>/<檔名>。org_id 在最前面，不同組織的檔案不會撞名。
const FILES_AREA = 'sign-tasks';
// 重寄的重試發現當前簽署人已不是按重寄時的那位（#1026）
const RESEND_SIGNER_CHANGED = '待簽方已輪到其他簽署人，不重寄給原收件人';
const FILE_SUFFIX: Record<ContractFileKind, string> = { signed_pdf: 'signed', audit_trail: 'audit-trail' };

export function createSigningModule({
  provider,
  otherProviders = [],
  subscribers,
  files,
  now: nowOverride,
  db = defaultSigningDb,
  signerVerification = [],
  onVerifyQuotaExhausted,
}: SigningModuleDeps) {
  // 啟用的服務商。provider 是線上的預設服務商，其餘依 id 分派。
  const registry = new Map<SigningProviderId, SigningProvider>([[provider.id, provider]]);
  for (const other of otherProviders) {
    if (registry.has(other.id)) throw new Error(`簽署服務商 ${other.id} 重複啟用`);
    registry.set(other.id, other);
  }
  const providerIds = [...registry.keys()];

  // 送簽的方式對到服務商。線上一律是預設服務商，紙本一定是 paper。
  function providerForMethod(method: SigningMethod): SigningProvider {
    const chosen = method === 'online' ? provider : registry.get('paper');
    if (!chosen) throw new SigningRefusal(409, '尚未啟用紙本簽署');
    return chosen;
  }

  // 簽署任務的服務商，呼叫服務商時用。任務的服務商沒有啟用就拒絕，不會把任務編號交給別的服務商。
  function providerOfTask(task: Pick<SignTaskRecord, 'provider'>): SigningProvider {
    const found = registry.get(task.provider);
    if (!found) throw new SigningRefusal(409, '這個簽署任務的簽署服務商目前未啟用');
    return found;
  }

  // 只讀「不支援」宣告時用。任務的服務商沒有啟用時退回預設服務商的宣告，真正呼叫服務商前還是會被 providerOfTask 擋下。
  function capabilityOf(task: Pick<SignTaskRecord, 'provider'> | null): SigningProvider {
    return (task && registry.get(task.provider)) ?? provider;
  }

  /**
   * 系統工作（派送、簽署回報）查到標的之後，後面的交易都帶著它：案件換過手時，稽核與通知記在現在的經手方（#1593）。
   * 使用者的請求原樣回傳。
   */
  const forSubject = (ctx: OrgContext, subject: SigningSubject): OrgContext => (ctx.system ? systemWork(ctx.orgId, { kind: 'subject', id: subject.id }) : ctx);

  /**
   * 動作已經成立：發起的交易確認過成員資格並提交，那一次提交就是成立點（議題 #1789）。之後的交易只是認領已排入的工作、
   * 把服務商的結果記回來、補償或收尾，由這個脈絡做完：發起的人這時被移出組織也不中斷，否則平台與服務商對不起來，或少一筆紀錄。
   * 稽核仍記發起的人。他的下一個新動作會在那個動作的第一個交易被拒絕。系統工作與沒有當事人的脈絡原樣回傳。
   */
  const settling = (ctx: OrgContext): OrgContext => (ctx.partyId === undefined ? ctx : settledWork({ orgId: ctx.orgId, partyId: ctx.partyId }));

  /** 沒有指定時間時的「現在」：測試傳了 now 用它，否則由資料庫取。 */
  const nowIn = (tx: OrgTx): Promise<Date> => (nowOverride ? Promise.resolve(nowOverride()) : dbNow(tx));

  async function requireSubscriber(tx: OrgTx, subject: SigningSubject): Promise<SigningSubscriber> {
    const subscriber = subscribers[subject.type];
    if (!subscriber) throw new SigningRefusal(404, '不支援的簽署標的');
    if (!(await subscriber.exists(tx, subject))) throw new SigningRefusal(404, `${subscriber.label}不存在`);
    return subscriber;
  }

  // 簽署事件進交易之前的準備（MIL-70）：定出事件時間，並讓訂閱者查外部來源（例如登錄資料）。
  // 必須在交易外呼叫，交易內不得有外部呼叫。準備失敗不擋下簽署進度，見 prepareOutcome。
  async function prepareEvent(
    ctx: OrgContext,
    subject: SigningSubject,
    subscriber: SigningSubscriber,
    event: SigningEvent
  ): Promise<PreparedEvent> {
    const read: ReadInOrg = (fn) => db.inOrg(ctx, fn);
    const eventAt = event.occurredAt ?? (await read(nowIn)).toISOString();
    return { eventAt, prepared: await prepareOutcome(subject, subscriber, event, eventAt, read) };
  }

  // webhook、撤回與 mock advance 共用這條路徑，確保模擬與真接行為一致。
  // 在呼叫端的交易內：鎖住簽署任務列、讀進度、推進、套用業務實體狀態與歷程、寫進度。任一步失敗整筆回滾。
  // 鎖讓同一個任務的兩個事件（webhook 重送）依序處理，後到的看得到先到的結果，不會雙重套用。
  // 不接受的事件回 null 並記 log，什麼都沒寫。
  // 保存文件與訂閱者的完成後處理是外部 IO，由呼叫端在提交後做（finishAfterCommit）。
  async function applyEventTx(
    tx: OrgTx,
    subject: SigningSubject,
    subscriber: SigningSubscriber,
    event: SigningEvent | ((task: SignTaskRecord) => SigningEvent),
    prep?: PreparedEvent,
    processedAt?: string
  ): Promise<ProgressOutcome | null> {
    const task = await findSignTask(tx, subject, { lock: true });
    if (!task) return logIgnored(subject, typeOfEvent(event), 'no_task');
    const resolved = typeof event === 'function' ? event(task) : event;
    const advance = advanceProgress(task, resolved);
    if (!advance.accepted) {
      const open = task.status === 'in_progress' || task.status === 'completed';
      if (open && resolved.type === 'signed' && resolved.email && resolved.occurredAt) await recordSignedAt(tx, task, resolved.email, resolved.occurredAt);
      return logIgnored(subject, resolved.type, advance.reason);
    }
    // 事件時間：服務商提供的優先，沒有時用現在時間。訂閱者的判定用它，不用系統收到事件的時間（MIL-70）。
    // prep 是交易前 prepareEvent 的結果，沒有時 eventAt 取現在，prepared 為空。
    const outcomeContext: OutcomeContext = {
      eventAt: prep?.eventAt ?? resolved.occurredAt ?? (await nowIn(tx)).toISOString(),
      prepared: prep?.prepared,
      ...(processedAt ? { processedAt } : {}),
    };
    await subscriber.onOutcome(tx, subject, advance.outcome, outcomeContext);
    await saveProgress(tx, task, advance, outcomeContext.eventAt);
    // 全員完成：保存文件的 outbox 列與完成狀態同交易寫入。提交後才派送，進程在這之間中斷也不會漏掉（MIL-87）
    if (advance.outcome.type === 'completed') await enqueueOutbox(tx, { action: 'save_sign_task_files', subject });
    return advance.outcome;
  }

  // 提交後的處理，保存文件與訂閱者的後處理都是外部 IO，失敗不回滾狀態：
  // - 全員完成：保存文件，再呼叫 afterCompleted。
  // - 每個被接受的事件：呼叫選填的 afterOutcome（全員完成時在 afterCompleted 之後），例如自動撤回（MIL-75）。
  async function finishAfterCommit(
    ctx: OrgContext,
    subject: SigningSubject,
    subscriber: SigningSubscriber,
    outcome: ProgressOutcome | null
  ): Promise<void> {
    if (!outcome) return;
    if (outcome.type === 'completed') {
      await saveFilesOnCompleted(ctx, subject, subscriber);
      await runAfterCompleted(subject, subscriber);
    }
    await runAfterOutcome(subject, subscriber, outcome, {
      voidTask: () => voidTaskIn(ctx, subject),
      inOrg: (fn) => db.inOrg(ctx, fn),
    });
  }

  // 撤回。呼叫服務商期間可能收到全員完成事件。applyEventTx 會在交易內重讀進度，
  // 所以這時撤回不接受並回 409，已完成的簽署標的不會被改成已撤回。
  // 使用者手動撤回與 afterOutcome 的 tools.voidTask 走同一條路徑。組織脈絡由呼叫端給：
  // 手動撤回是請求的脈絡，webhook 與排程裡的自動撤回是該事件所屬的組織。
  async function voidTaskIn(ctx: OrgContext, subject: SigningSubject, options: VoidOptions = {}): Promise<void> {
    const plan = await db.inOrg(ctx, async (tx) => {
      const subscriber = await requireSubscriber(tx, subject);
      const task = await findSignTask(tx, subject);
      if (!task) {
        // 沒有服務商任務，沒有外部呼叫，在同一個交易直接撤回
        await subscriber.voidWithoutTask(tx, subject, options.reason);
        return null;
      }
      if (task.status !== 'in_progress') throw new SigningRefusal(409, `僅簽署中的${subscriber.label}可撤回`);
      await recoverStaleOutbox(tx, subject);
      const entry = await enqueueOutbox(tx, { action: 'void_sign_task', subject });
      return { subscriber, outboxId: entry.row.id };
    });
    if (!plan) return;

    // 撤回已經排入並提交：認領、呼叫服務商與寫回都是已成立的工作
    const result = await dispatchOutbox(settling(ctx), plan.outboxId, { voidReason: options.reason });
    if (result.kind === 'not_claimed') throw new SigningRefusal(409, '撤回處理中，請稍後再試');
    if (result.kind === 'failed') throw dispatchFailure(plan.subscriber, '撤回', result);
    if (result.kind === 'skipped') throw new SigningRefusal(409, `僅簽署中的${plan.subscriber.label}可撤回`);
  }

  // 派送完成時寫入的那一列 outbox（applyEventTx）。第一次派送在這裡，同一請求內做；
  // 失敗的列留在 pending，由排程重試（MIL-86 的 drain-outbox），用完重試轉 dead 進人工處理清單。
  // 刻意不讓例外往外拋：webhook 回非 2xx 會被點點簽重試，
  // 單日累積 10 次投遞失敗會停掉整個 application 的 webhook。失敗的種類之後可補抓。
  async function saveFilesOnCompleted(
    ctx: OrgContext,
    subject: SigningSubject,
    subscriber: SigningSubscriber
  ): Promise<void> {
    try {
      const open = await db.inOrg(ctx, (tx) => findOpenOutbox(tx, subject, 'save_sign_task_files'));
      if (open) await dispatchOutbox(ctx, open.id);
    } catch (e) {
      console.error(`[signing] ${describeSubject(subject, subscriber)}完成時保存文件失敗：${errorMessage(e)}`);
    }
  }

  // 補抓的入口共用：手動補抓，以及下載時找不到已保存的檔案。排入的交易用請求的脈絡（確認成員資格），提交後就是已成立的工作：
  // 覆蓋檔案與寫回紀錄由它做完。沒做完的留在 pending，由排程重試（drain-outbox）。
  async function enqueueSaveFiles(tx: OrgTx, subject: SigningSubject): Promise<string> {
    await recoverStaleOutbox(tx, subject);
    return (await enqueueOutbox(tx, { action: 'save_sign_task_files', subject })).row.id;
  }

  async function dispatchRefetch(ctx: OrgContext, outboxId: string, subscriber: SigningSubscriber, options: SaveFilesOptions): Promise<SaveFileResult[]> {
    const result = await dispatchOutbox(settling(ctx), outboxId, { saveFiles: options });
    if (result.kind === 'not_claimed') throw new SigningRefusal(409, '文件正在補抓，請稍後再試');
    if (result.kind === 'failed' && !result.files) throw dispatchFailure(subscriber, '補抓', result);
    return result.kind === 'skipped' ? [] : (result.files ?? []);
  }

  // 服務商沒有的種類不保存。這由任務的服務商決定，紙本沒有 簽署紀錄檔
  const savableKinds = (task: Pick<SignTaskRecord, 'provider'> | null): ContractFileKind[] => {
    const unsupported = capabilityOf(task).unsupported.files;
    return CONTRACT_FILE_KINDS.filter((kind) => !unsupported?.[kind]);
  };

  // 沒帶 force 時，已保存而且檔案和紀錄相符的種類不重抓。檔案換過而紀錄沒寫回的不相符，重試會補好。
  // 下載與寫檔在交易外，文件紀錄各自一個小交易。
  async function saveTaskFiles(
    ctx: OrgContext,
    task: SignTaskRecord,
    subject: SigningSubject,
    subscriber: SigningSubscriber,
    options: SaveFilesOptions
  ): Promise<SaveFileResult[]> {
    const results: SaveFileResult[] = [];
    for (const kind of savableKinds(task)) {
      if (!options.force && (await readSavedFile(await db.inOrg(ctx, (tx) => getSignTaskFile(tx, task.id, kind))))) continue;
      const fileName = fileNameOf(subject, kind);
      try {
        const bytes = await providerOfTask(task).downloadFile(task.taskRef, kind);
        const key = buildObjectKey(ctx.orgId, FILES_AREA, task.id, fileName);
        const written = await files.write(key, bytes, { contentType: PDF });
        await db.inOrg(ctx, (tx) =>
          upsertSignTaskFile(tx, task.id, {
            kind,
            status: 'saved',
            file_name: fileName,
            object_key: key,
            sha256: written.sha256,
            byte_size: written.byteSize,
            content_type: PDF,
            error: null,
          })
        );
        results.push({ kind, ok: true });
      } catch (e) {
        const error = errorMessage(e);
        await db.inOrg(ctx, (tx) =>
          upsertSignTaskFile(tx, task.id, {
            kind,
            status: 'failed',
            file_name: fileName,
            object_key: null,
            sha256: null,
            byte_size: null,
            content_type: null,
            error,
          })
        );
        results.push(logFailure(subject, subscriber, kind, error));
      }
    }
    return results;
  }

  // 檔案不在 FileStore（被刪掉、舊版本機路徑）或內容的 SHA-256 與紀錄不符時，視為未保存，交給呼叫端補抓。
  // 讀取本身失敗（權限、網路）往外丟，下載回 502，不當成不存在而覆蓋紀錄。
  async function readSavedFile(file: SignTaskFile | null): Promise<DownloadedFile | null> {
    if (!file || file.status !== 'saved' || !file.object_key) return null;
    const bytes = await files.read(parseObjectKey(file.object_key));
    if (!bytes) return null;
    if (file.sha256 && sha256Hex(bytes) !== file.sha256) {
      console.error(`[signing] ${file.object_key} 的內容與紀錄的 SHA-256 不符，視為未保存並重新取得`);
      return null;
    }
    return { fileName: file.file_name, contentType: file.content_type ?? PDF, bytes };
  }

  // 派送一列撤回或重寄的 outbox。請求內的第一次派送與排程的重試共用。
  // 認領（pending 轉 sending）在第一個交易，服務商呼叫在交易外，結果在第二個交易寫回：
  // 撤回成功時，進度、合約狀態、歷程與 outbox 完成標記同一個交易。
  // options 只有請求內的第一次派送帶得到（outbox 沒有存它們的欄位）：排程重試的撤回沒有原因，重試的補抓只補沒保存好的。
  async function dispatchOutbox(
    orgCtx: OrgContext,
    outboxId: string,
    { voidReason, saveFiles }: { voidReason?: string; saveFiles?: SaveFilesOptions } = {}
  ): Promise<DispatchResult> {
    const claimed = await db.inOrg(orgCtx, async (tx) => {
      const row = await claimOutbox(tx, outboxId);
      if (!row) return null;
      if (row.action === 'create_sign_task') {
        // 建立簽署任務的文件只在記憶體，無從重送。不該排進來，保險起見直接轉失敗。
        // 帶任務編號的是沒有撤回成功的任務（#1589）：留在人工處理清單，編號與原因不得消失
        if (row.providerTaskRef) await recordUnrecordedTask(tx, row.id, { providerTaskRef: row.providerTaskRef, note: row.lastError ?? '建立簽署任務不重試', reclaimed: false });
        else await failOutbox(tx, row, '建立簽署任務不重試');
        return null;
      }
      return { row, task: await findSignTask(tx, row.subject) };
    });
    if (!claimed) return { kind: 'not_claimed' };
    const { row, task } = claimed;
    // 這一列在排入的交易提交時就成立，所以呼叫端給的是已成立的工作或系統工作的脈絡
    const ctx = forSubject(orgCtx, row.subject);
    const subscriber = subscribers[row.subject.type];

    if (row.action === 'save_sign_task_files') return dispatchSaveFiles(ctx, row, subscriber, task, saveFiles);

    if (!subscriber || !task || task.status !== 'in_progress') {
      const reason = '簽署任務已不在簽署中';
      await db.inOrg(ctx, (tx) => completeOutbox(tx, row.id, { status: 'skipped', note: reason }));
      return { kind: 'skipped', reason };
    }

    try {
      // 依任務自己的服務商分派。服務商沒有啟用時在這裡拒絕，列轉為失敗等重試
      const taskProvider = providerOfTask(task);
      if (row.action === 'void_sign_task') await taskProvider.voidTask(task.taskRef);
      else {
        // 重寄對準派送當下的當前簽署人。重試時輪到下一位，通知就寄給下一位
        const signer = currentSignerOf(task);
        // 重試前當前簽署人已換人（原簽署人已簽完）時不補寄：下一位已由點點簽自己通知，補寄會讓對方收到兩封。
        // 舊的列沒有記收件人，照當前簽署人處理。email 不分大小寫
        const changed = signer && row.targetEmail && signer.email.toLowerCase() !== row.targetEmail;
        if (!signer || changed) {
          const reason = signer ? RESEND_SIGNER_CHANGED : '簽署任務沒有待簽方';
          await db.inOrg(ctx, (tx) => completeOutbox(tx, row.id, { status: 'skipped', note: reason }));
          return { kind: 'skipped', reason };
        }
        await taskProvider.resend(task.taskRef, signer.email);
      }
    } catch (e) {
      const error = errorMessage(e);
      // 服務商限制寄信頻率，或回報寄信失敗（mail_failed）時不自動重試：重試只會再撞限制或再失敗，
      // 還會在使用者不知情時多寄一封。使用者看到說明後自己決定再按重寄（#1104）
      const retry = !(row.action === 'resend_sign_task' && (isRateLimited(error) || isMailFailed(error)));
      const status = await db.inOrg(ctx, (tx) => failOutbox(tx, row, error, retry));
      return { kind: 'failed', error, status };
    }

    // 撤回事件的準備在交易外做（MIL-70）。重寄不套用事件
    const voidedEvent: SigningEvent = { type: 'voided', ...(voidReason ? { reason: voidReason } : {}) };
    const prep = row.action === 'void_sign_task' ? await prepareEvent(ctx, row.subject, subscriber, voidedEvent) : undefined;
    const voided: { outcome: ProgressOutcome | null } = { outcome: null };
    let result: DispatchResult;
    try {
      result = await db.inOrg(ctx, async (tx): Promise<DispatchResult> => {
        if (row.action === 'void_sign_task') {
          const outcome = await applyEventTx(tx, row.subject, subscriber, voidedEvent, prep);
          voided.outcome = outcome;
          if (!outcome) {
            // 服務商的 voided webhook 比這裡先到：進度已是撤回，目的達成
            if ((await findSignTask(tx, row.subject))?.status === 'voided') {
              await completeOutbox(tx, row.id, { status: 'done', note: '撤回事件已先到' });
              return { kind: 'done' };
            }
            // 呼叫服務商期間收到全員完成事件：applyEventTx 在交易內重讀進度，已完成的不會被改成已撤回
            const reason = '呼叫服務商期間簽署任務已結束';
            await completeOutbox(tx, row.id, { status: 'skipped', note: reason });
            return { kind: 'skipped', reason };
          }
        }
        await completeOutbox(tx, row.id, { status: 'done' });
        return { kind: 'done' };
      });
    } catch (e) {
      // 服務商已回應成功，平台沒記下來。列轉回等待重試，不留在 sending 卡住同一個簽署標的
      const error = errorMessage(e);
      console.error(`[signing] ${describeSubject(row.subject, subscriber)}的${row.action}已送出，但寫回平台失敗：${error}`);
      await db.inOrg(ctx, (tx) => failOutbox(tx, row, error)).catch(() => undefined);
      throw e;
    }
    // 撤回事件提交後的處理（例如結清失效紀錄）。例外只記 log，不影響撤回的結果
    await finishAfterCommit(ctx, row.subject, subscriber, voided.outcome);
    return result;
  }

  // 保存文件：向服務商下載、寫入 FileStore、記文件紀錄。已保存的種類略過，所以重試只補沒成功的。
  // 每種文件的失敗都已記進文件紀錄（saveTaskFiles），這裡只決定 outbox 列的去向：全部成功算完成，
  // 有失敗就記一次失敗（回 pending 等重試，用完轉 dead）。狀態不回滾，這一列與完成狀態無關。
  async function dispatchSaveFiles(
    ctx: OrgContext,
    row: OutboxRow,
    subscriber: SigningSubscriber | undefined,
    task: SignTaskRecord | null,
    options: SaveFilesOptions | undefined
  ): Promise<DispatchResult> {
    if (!subscriber || !task) {
      const reason = '沒有對應的簽署任務';
      await db.inOrg(ctx, (tx) => completeOutbox(tx, row.id, { status: 'skipped', note: reason }));
      return { kind: 'skipped', reason };
    }
    let results: SaveFileResult[] | undefined;
    let failures: string[];
    try {
      results = await saveTaskFiles(ctx, task, row.subject, subscriber, options ?? {});
      failures = results.filter((r) => !r.ok).map((r) => `${CONTRACT_FILE_LABELS[r.kind]}：${r.error ?? '未知原因'}`);
    } catch (e) {
      failures = [errorMessage(e)];
    }
    const detail = options && results ? { files: results } : {};
    if (failures.length === 0) {
      await db.inOrg(ctx, (tx) => completeOutbox(tx, row.id, { status: 'done' }));
      return { kind: 'done', ...detail };
    }
    const error = failures.join('；');
    const status = await db.inOrg(ctx, (tx) => failOutbox(tx, row, error));
    return { kind: 'failed', error, status, ...detail };
  }

  // 派送失敗回給使用者的訊息：寫明已排入重試，或重試用完需人工處理
  function dispatchFailure(subscriber: SigningSubscriber, action: string, result: Extract<DispatchResult, { kind: 'failed' }>) {
    const tail = result.status === 'dead' ? '。重試次數已用完，需要人工處理' : result.status === 'failed' ? '' : '。已排入重試';
    // 重寄的錯誤轉成中文說明，不給業者看原始 JSON
    const error = action === '重寄' ? explainResendError(result.error) : result.error;
    return new SigningRefusal(502, `${action}${subscriber.label}失敗：${error}${tail}`);
  }

  /**
   * 重寄與取得連結的稽核事件（#1292）。payload 只放標的與簽署人角色，不放 Email、姓名與連結。
   * 例外：audit/append.ts 規定稽核與業務資料同一個交易，這裡另開交易。理由是外部動作（寄信、向服務商取連結）
   * 已經發生，沒有業務資料要一起提交，稽核只記成功的那一次。取得連結時稽核先寫、連結後回：稽核寫不進去就不把連結交出去。
   * 重寄時信已寄出，稽核失敗會讓請求回 5xx。背景重試的重寄不經這裡，不留紀錄（另案處理）。
   */
  async function auditSigning(ctx: OrgContext, action: 'signing.resend' | 'signing.link_issue', subject: SigningSubject, signerRole: string): Promise<void> {
    await db.inOrg(ctx, (tx) =>
      appendAudit(tx, {
        action,
        object: { type: subject.type, id: subject.id },
        payload: { subjectType: subject.type, subjectId: subject.id, signerRole },
      }),
    );
  }

  return {
    mode: async () => provider.mode,

    // 線上簽署服務商的任務額度（#1445）。只有數字與時間；模擬簽署與正式環境回不適用
    taskQuota: async (): Promise<TaskQuota> => (provider.taskQuota ? provider.taskQuota() : { applicable: false }),

    // 流程：交易一檢查並寫 outbox 列（sending），外部建立服務商任務，交易二寫簽署任務、簽署人、路由列、
    // 合約狀態與歷程並把 outbox 標完成。服務商建立失敗時合約維持草稿，outbox 轉 failed，不自動重試。
    // 交易二沒有提交時，立刻向服務商撤回剛建立的任務（reclaimUnrecordedTask，#1589）。
    // 同一個簽署標的的兩個送簽：第二個撞 outbox 的唯一索引，直接 409，不會在服務商多建任務。
    async send(
      subject: SigningSubject,
      document: SignableDocument,
      signers: Signer[],
      options: SendOptions = {}
    ): Promise<SignTask> {
      const ctx = await db.requestOrg();
      // 方式可能來自請求內容，先檢查再取服務商。沒給時是線上
      const method = options.method ?? 'online';
      if (!SIGNING_METHODS.includes(method)) throw new SigningRefusal(400, '不支援的簽署方式');
      const chosen = providerForMethod(method);
      // 簽署人驗證設定合進每位簽署人（席位覆寫優先）。手機號碼只在記憶體，建立任務之後就丟掉
      const verifying = signers.map((signer) => ({ ...signer, verifyMethods: effectiveVerifyMethods(signer, signerVerification) }));
      const { outboxId, subscriber } = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        refuseInvalidSequence(signers);
        // 失敗封閉（ADR-0098 決議 6）：會送驗證的服務商，驗證方式含 sms 而缺手機號碼時，送簽失敗。
        // 在寫 outbox 之前擋下，不建立任務，也不降級成不驗證
        if (chosen.sendsVerification) {
          const problems = findPhoneProblems(verifying);
          if (problems.length > 0) throw new SigningRefusal(400, phoneProblemMessage(problems));
        }
        // 先擋下來，才不會在服務商多建一個用不到的任務
        if (await findSignTask(tx, subject)) throw new SigningRefusal(409, '這個簽署標的已有簽署任務');
        await options.verifyInTx?.(tx);
        await subscriber.beforeSend?.(tx, subject, { method, ...(options.at ? { at: options.at } : {}) });
        await recoverStaleOutbox(tx, subject);
        const outboxId = await enqueueSignTaskCreation(tx, subject);
        if (outboxId === null) throw new SendInProgressRefusal();
        return { outboxId, subscriber };
      });
      const outbox = { id: outboxId, action: 'create_sign_task', attempts: 1 } as const;

      let taskRef: string;
      try {
        ({ taskRef } = await chosen.createTask({
          subject,
          document,
          signers: verifying,
          ...(options.taskOptions ? { options: options.taskOptions } : {}),
        }));
      } catch (e) {
        await markCreateFailed(settling(ctx), outbox, errorMessage(e));
        // 驗證額度用完：送簽失敗之外，通知平台營運者
        if (e instanceof SignerVerificationError && e.code === '403068') {
          await Promise.resolve(onVerifyQuotaExhausted?.()).catch((notifyError: unknown) =>
            console.error(`[signing] 驗證額度用完的通知失敗：${errorMessage(notifyError)}`),
          );
          console.error('[signing] 簽署服務商回報驗證額度用完（403068），送簽失敗');
        }
        throw e;
      }
      // 之後的寫入與訂閱者都看不到手機號碼
      const stored = signers.map(withoutPhone);
      const verification = {
        // 實際送出的驗證方式（各簽署人的聯集）。服務商不送驗證時是空清單
        methods: chosen.sendsVerification ? [...new Set(verifying.flatMap((s) => s.verifyMethods))] : [],
        signerCount: verifying.length,
      };

      try {
        // 送簽在第一個交易提交時成立，服務商的任務也已經建立：結果寫回不因為送簽的人被移出組織而改成撤回
        await db.inOrg(settling(ctx), async (tx) => {
          await options.verifyInTx?.(tx);
          // 送簽時間在這裡才取：服務商建立任務前後可能隔很久，寫入的時間不能是請求一開始的時間（#856）
          const at = options.at ?? (await nowIn(tx));
          const inserted = await insertSignTask(tx, { provider: chosen.id, taskRef, subject, signers: stored, createdAt: at.toISOString() });
          // 簽署標的或服務商任務編號已有簽署任務：丟例外讓交易回滾，合約維持草稿
          if (!inserted) throw new SigningRefusal(409, '簽署標的或服務商任務編號已有簽署任務');
          await subscriber.onSent(tx, subject, { signers: stored, context: options.context, verification, at });
          await options.alsoInTx?.(tx);
          await completeOutbox(tx, outbox.id, { status: 'done', providerTaskRef: taskRef });
        });
      } catch (e) {
        console.error(`[signing] ${describeSubject(subject, subscriber)}送簽：服務商任務已建立（${taskRef}），但寫入平台失敗：${errorMessage(e)}`);
        // 提交的回應沒收到、其實已經提交：這次送簽成立，不得撤回
        if (await reclaimUnrecordedTask(settling(ctx), outbox.id, chosen, taskRef, errorMessage(e))) return { subject, mode: chosen.mode };
        throw e;
      }
      return { subject, mode: chosen.mode };
    },

    async getProgress(subject: SigningSubject): Promise<SigningProgress | null> {
      const ctx = await db.requestOrg();
      const task = await db.inOrg(ctx, (tx) => findSignTask(tx, subject));
      return task ? toSigningProgress(task) : null;
    },

    // 批次取簽署進度，清單用（MIL-72）。回傳以 signingSubjectKey 為鍵的 Map，沒有簽署任務的簽署標的不在裡面。
    async getProgressBatch(subjects: readonly SigningSubject[]): Promise<Map<string, SigningProgress>> {
      const ctx = await db.requestOrg();
      const tasks = await db.inOrg(ctx, (tx) => findSignTasks(tx, subjects));
      return new Map([...tasks].map(([key, task]) => [key, toSigningProgress(task)]));
    },

    async getSignLink(subject: SigningSubject, redirectUrl?: string): Promise<{ signer: CurrentSigner; url: string }> {
      const ctx = await db.requestOrg();
      const { signer, task } = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        // 依任務的服務商判斷。紙本沒有簽署連結，回固定的訊息
        refuseIfUnsupported(capabilityOf(await findSignTask(tx, subject)).unsupported.signLink, 409);
        return requireCurrentSigner(tx, subject, subscriber);
      });
      const url = await providerOfTask(task).getSignLink(task.taskRef, signer.email, redirectUrl);
      // 連結能代簽，所以取得連結要留紀錄（#1292）。服務商沒給連結就沒有東西可留
      await auditSigning(ctx, 'signing.link_issue', subject, signer.role);
      return { signer, url };
    },

    async resend(subject: SigningSubject): Promise<{ signer: CurrentSigner }> {
      const ctx = await db.requestOrg();
      const { signer, subscriber, entry } = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        refuseIfUnsupported(capabilityOf(await findSignTask(tx, subject)).unsupported.resend, 409);
        const { signer } = await requireCurrentSigner(tx, subject, subscriber);
        await recoverStaleOutbox(tx, subject);
        const entry = await enqueueOutbox(tx, { action: 'resend_sign_task', subject, targetEmail: signer.email.toLowerCase() });
        // 已有一列在重試、收件人已不是現在的簽署人：改對準現在的簽署人，否則派送時會被當成換人而略過
        if (!entry.created && entry.row.targetEmail !== signer.email.toLowerCase()) {
          await retargetOutbox(tx, entry.row.id, signer.email.toLowerCase());
        }
        return { signer, subscriber, entry };
      });
      // 已有一列在重試中（pending）時，這次請求直接派送它，不另排一列。排入的交易已提交，之後是已成立的工作
      const result = await dispatchOutbox(settling(ctx), entry.row.id);
      if (result.kind === 'not_claimed') throw new SigningRefusal(409, '重寄處理中，請稍後再試');
      if (result.kind === 'failed') throw dispatchFailure(subscriber, '重寄', result);
      if (result.kind === 'skipped') throw new SigningRefusal(409, result.reason === RESEND_SIGNER_CHANGED ? `${RESEND_SIGNER_CHANGED}，請重新整理頁面` : `${subscriber.label}不在簽署中，沒有待簽方`);
      // 信已經寄出：紀錄一定要留下，這時被移出組織也一樣
      await auditSigning(settling(ctx), 'signing.resend', subject, signer.role);
      return { signer };
    },

    voidTask: async (subject: SigningSubject, options?: VoidOptions) => voidTaskIn(await db.requestOrg(), subject, options),

    // 排程（MIL-86 的 drain-outbox）與測試用：派送一列，或處理一個組織到期的列。
    // 這個模組不知道有哪些組織，組織清單由呼叫端從 control 取得（ADR-0020 決議 7）。
    dispatchOutbox: (orgId: string, outboxId: string) => dispatchOutbox(systemWork(orgId), outboxId),

    async drainOutbox(orgId: string, limit: number): Promise<DispatchResult[]> {
      const ctx = systemWork(orgId);
      const due = await db.inOrg(ctx, async (tx) => {
        await recoverStaleOutbox(tx);
        return listDueOutbox(tx, limit, SIGN_TASK_ACTIONS);
      });
      const results: DispatchResult[] = [];
      for (const row of due) {
        // 一列失敗不影響其他列
        try {
          results.push(await dispatchOutbox(ctx, row.id));
        } catch (e) {
          console.error(`[signing] 派送 outbox ${row.id} 失敗：${errorMessage(e)}`);
        }
      }
      return results;
    },

    // webhook 驗簽後先把標準化的事件寫進 inbox，同一個請求內處理一次（ADR-0020 決議 5）。
    // 寫入成功就回 2xx：處理失敗或路由列還沒寫入的事件留在 inbox，由 drain-inbox 重試。
    // 寫不進 inbox 才回非 2xx（例外往外拋），讓服務商重送。
    // 非 2xx 在服務商端會重試，單日累積 10 次投遞失敗會停掉整個 application 的 webhook，所以寫入之後一律 2xx。
    async ingestWebhook(rawBody: string, headers: WebhookHeaders): Promise<WebhookAck> {
      const parsed = provider.parseWebhook(rawBody, headers);
      const ignored: WebhookAck = { status: 200, body: { ok: true, ignored: true } };
      switch (parsed.kind) {
        case 'ping':
          return { status: 200, body: { ok: true, ping: true } };
        case 'ignored':
          return ignored;
        case 'invalid':
          return { status: parsed.status, body: { error: parsed.reason } };
        case 'event': {
          // 只存雜湊，不存原始 body
          const bodySha256 = createHash('sha256').update(rawBody).digest('hex');
          const stored = await db.inControl((tx) =>
            insertInbox(tx, { provider: provider.id, bodySha256, taskRef: parsed.taskRef, event: parsed.event }),
          );
          // 服務商重送的 body 一字不差：已收過就不再處理
          if (!stored.created) return ignored;
          const result = await processInboxSafely(stored.id);
          if (result.kind === 'done') return { status: 200, body: { ok: true } };
          if (result.kind === 'ignored') return ignored;
          return { status: 200, body: { ok: true, queued: true } };
        }
      }
    },

    // 排程（drain-inbox）用：重試還沒處理完的列，一次最多 limit 列。一列失敗不影響其他列。
    // inbox 在 control，沒有組織脈絡，所以不用逐組織。每列的組織由路由列查出。
    async drainInbox(limit: number): Promise<InboxResult[]> {
      const due = await db.inControl(async (tx) => {
        await recoverStaleInbox(tx);
        // 全部啟用的服務商（線上與紙本）的事件都在這裡處理
        return listPendingInbox(tx, providerIds, limit);
      });
      const results: InboxResult[] = [];
      for (const row of due) results.push(await processInboxSafely(row.id));
      return results;
    },

    // 排程（reconcile-signing）用：webhook 遺失時的補償（#1126）。對一個組織內「所有簽署人都已簽、超過 minAgeMs 還沒完成」的任務，
    // 向服務商查狀態。查到終局狀態就寫進 inbox，經 processInbox 套用，與 webhook 走同一份處理。
    // 去重鍵是服務商、任務編號與事件種類：重複查到同一個終局狀態只寫一列。任務已完成後不再是候選，webhook 後到時 advanceProgress 不接受。
    // 一次最多查 limit 個任務（每個任務一次服務商呼叫），一筆失敗不影響其他筆。
    async reconcileStalled(
      orgId: string,
      limit: number,
      options: { minAgeMs?: number; maxAgeMs?: number } = {},
    ): Promise<ReconcileResult[]> {
      const ctx = systemWork(orgId);
      const capable = providerIds.filter((id) => registry.get(id)?.fetchTerminalEvent);
      if (capable.length === 0 || limit <= 0) return [];
      const tasks = await db.inOrg(ctx, (tx) =>
        listStalledTasks(tx, capable, {
          minAgeMs: options.minAgeMs ?? RECONCILE_MIN_AGE_MS,
          maxAgeMs: options.maxAgeMs ?? RECONCILE_MAX_AGE_MS,
          limit,
        }),
      );
      const results: ReconcileResult[] = [];
      for (const task of tasks) {
        try {
          const event = await registry.get(task.provider)!.fetchTerminalEvent!(task.taskRef);
          if (!event) {
            results.push({ kind: 'waiting' });
            continue;
          }
          const bodySha256 = createHash('sha256').update(`reconcile:${task.provider}:${task.taskRef}:${event.type}`).digest('hex');
          const stored = await db.inControl((tx) => insertInbox(tx, { provider: task.provider, bodySha256, taskRef: task.taskRef, event }));
          // 已寫過同一個終局事件：留給 drain-inbox 處理，不重複寫
          if (!stored.created) {
            results.push({ kind: 'applied', event: event.type, result: { kind: 'ignored', reason: '事件已收過' } });
            continue;
          }
          results.push({ kind: 'applied', event: event.type, result: await processInboxSafely(stored.id) });
        } catch (e) {
          console.error(`[signing] 主動查詢簽署任務 ${task.id} 失敗：${errorMessage(e)}`);
          results.push({ kind: 'failed', error: errorMessage(e) });
        }
      }
      return results;
    },

    // 不經 webhook、由平台自己的程式直接送進來的事件（紙本的對方確認或否認，MIL-248）。
    // 呼叫端必須已經驗證這個事件：公開確認 API 在確認連結有效、對方確認後才呼叫。
    // 事件走與 webhook 相同的 inbox：先寫入、同一個請求內處理一次，失敗留給 drain-inbox 重試。
    // 只收服務商在 directEvents 宣告的事件種類。沒有宣告的服務商（點點簽、mock）一律拒絕，
    // 這條路沒有 webhook 的驗簽，不能拿來偽造線上簽署的事件。
    // dedupKey 是呼叫端的去重鍵，同一個鍵只處理一次，例如「確認紀錄的編號加動作」。
    async ingestDirectEvent(input: {
      provider: SigningProviderId;
      taskRef: string;
      event: SigningEvent;
      dedupKey: string;
    }): Promise<InboxResult> {
      const target = registry.get(input.provider);
      if (!target?.directEvents?.includes(input.event.type)) {
        throw new SigningRefusal(400, '這個服務商不接受直接送入的事件');
      }
      if (input.dedupKey === '' || input.taskRef === '') throw new SigningRefusal(400, '事件缺少任務編號或去重鍵');
      // 只存雜湊。加上前綴、服務商與任務編號：不會與 webhook 原始 body 的雜湊相撞，不同任務的去重鍵也互不影響
      const bodySha256 = createHash('sha256')
        .update(`direct-event:${input.provider}:${input.taskRef}:${input.dedupKey}`)
        .digest('hex');
      const stored = await db.inControl((tx) =>
        insertInbox(tx, { provider: input.provider, bodySha256, taskRef: input.taskRef, event: input.event }),
      );
      if (!stored.created) return { kind: 'ignored', reason: '事件已收過' };
      return processInboxSafely(stored.id);
    },

    // 不經 webhook 模擬簽署事件。event 與 reason 來自未驗證的請求 body，這裡才檢查。
    // 模擬的簽署人已簽一律是當前簽署人。模擬事件沒有服務商，事件時間取 options.at，沒給時取現在。
    async simulateEvent(subject: SigningSubject, event: unknown, reason?: unknown, options: SimulateOptions = {}): Promise<{ status: string }> {
      refuseIfUnsupported(provider.unsupported.simulate, 403);
      const ctx = await db.requestOrg();
      // 交易一：檢查並定出模擬事件。事件的 email 是當前簽署人
      const simulated = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        // 注入的時間要過資料庫的時間規則：網站不能傳過去或未來的簽署時間（#856）
        if (options.at) await assertClock(tx, 'signing.simulate', options.at);
        if (!SIMULATABLE_EVENTS.includes(event as SigningEventType)) {
          throw new SigningRefusal(400, '不支援的事件');
        }
        const task = await findSignTask(tx, subject);
        // 依任務的服務商判斷：mock 模式下也不能模擬紙本任務，否則不經對方確認就能讓紙本契約生效。
        // 任務的服務商沒有啟用時一律拒絕，不退回預設服務商的宣告。
        refuseIfUnsupported((task ? providerOfTask(task) : provider).unsupported.simulate, 403);
        const simulatedEvent: SigningEvent = {
          type: event as SigningEventType,
          email: task ? currentSignerOf(task)?.email : undefined,
          reason: typeof reason === 'string' ? reason : undefined,
          occurredAt: (options.at ?? (await nowIn(tx))).toISOString(),
        };
        return { subscriber, simulatedEvent, task };
      });
      // 事件進交易之前的準備（MIL-70），交易外
      const prep = await prepareEvent(ctx, subject, simulated.subscriber, simulated.simulatedEvent);
      const applied = await db.inOrg(ctx, async (tx) => {
        // 和 webhook 的事件一樣留在 inbox，簽約日才有個別簽署的依據（#1793）。不接受的事件丟例外，整筆回滾
        const { task, simulatedEvent } = simulated;
        const bodySha256 = createHash('sha256').update(`simulate:${newUlid()}`).digest('hex');
        const stored = task && (await insertInbox(tx, { provider: task.provider, taskRef: task.taskRef, bodySha256, event: simulatedEvent }));
        if (stored && !(await claimInbox(tx, stored.id))) throw new SigningRefusal(409, '前一個簽署事件還在處理，請稍後再試');
        const outcome = await applyEventTx(tx, subject, simulated.subscriber, simulatedEvent, prep, options.at?.toISOString());
        const status = await simulated.subscriber.currentStatus(tx, subject);
        if (!outcome) throw new SigningRefusal(409, `目前狀態（${status}）不接受此事件`);
        if (stored) await finishInbox(tx, stored.id, { status: 'done' });
        return { subscriber: simulated.subscriber, outcome, status };
      });
      await finishAfterCommit(settling(ctx), subject, applied.subscriber, applied.outcome);
      return { status: applied.status };
    },

    // 補抓文件。完成當下保存失敗（服務商暫時性錯誤、連結過期等）時的補救手段。
    async saveFiles(subject: SigningSubject, options: SaveFilesOptions = {}): Promise<SaveFileResult[]> {
      const ctx = await db.requestOrg();
      const { subscriber, outboxId } = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        if (!(await subscriber.isCompleted(tx, subject))) {
          throw new SigningRefusal(409, `${subscriber.label}尚未完成簽署，沒有可保存的文件`);
        }
        return { subscriber, outboxId: (await findSignTask(tx, subject)) ? await enqueueSaveFiles(tx, subject) : null };
      });
      if (outboxId === null) return savableKinds(null).map((kind) => logFailure(subject, subscriber, kind, `${subscriber.label}沒有對應的簽署任務`));
      return dispatchRefetch(ctx, outboxId, subscriber, options);
    },

    // 文件紀錄，含保存失敗的原因
    async listFiles(subject: SigningSubject): Promise<SignTaskFile[]> {
      const ctx = await db.requestOrg();
      return db.inOrg(ctx, async (tx) => {
        const task = await findSignTask(tx, subject);
        return task ? listSignTaskFiles(tx, task.id) : [];
      });
    },

    // 兩份文件都只在完成後存在。沒保存到就當場補抓一次再回檔案。
    async downloadFile(subject: SigningSubject, kind: ContractFileKind): Promise<DownloadedFile> {
      const ctx = await db.requestOrg();
      const label = CONTRACT_FILE_LABELS[kind];
      const { subscriber, task, file } = await db.inOrg(ctx, async (tx) => {
        const subscriber = await requireSubscriber(tx, subject);
        if (!(await subscriber.isCompleted(tx, subject))) {
          throw new SigningRefusal(409, `${subscriber.label}尚未完成簽署，${label}尚未產生`);
        }
        const task = await findSignTask(tx, subject);
        // 依任務的服務商判斷。沒有任務時用預設服務商，與原本的順序一致
        refuseIfUnsupported(capabilityOf(task).unsupported.files?.[kind], 409);
        if (!task) throw new SigningRefusal(409, `${subscriber.label}沒有對應的簽署任務，無法取得${label}`);
        return { subscriber, task, file: await getSignTaskFile(tx, task.id, kind) };
      });

      const saved = await readSavedFile(file);
      if (saved) return saved;
      const outboxId = await db.inOrg(ctx, (tx) => enqueueSaveFiles(tx, subject));
      const results = await dispatchRefetch(ctx, outboxId, subscriber, {});
      const refetched = await readSavedFile(await db.inOrg(settling(ctx), (tx) => getSignTaskFile(tx, task.id, kind)));
      if (refetched) return refetched;
      const failure = results.find((r) => r.kind === kind)?.error ?? '未知原因';
      throw new SigningRefusal(502, `取得${label}失敗：${failure}`);
    },
  };

  // 處理一列 inbox：認領（control 交易）、套用事件與標記完成（組織交易）、提交後的收尾。
  // 認領時依路由列查出組織。路由列還不存在（建立任務的交易尚未提交）時，這一列留到下次重試。
  // 事件的效果與「已處理」同一個組織交易提交，不會只做一半。
  async function processInbox(inboxId: string): Promise<InboxResult> {
    const claim = await db.inControl(async (tx) => {
      const row = await claimInbox(tx, inboxId);
      if (!row) return null;
      const route = await findSignTaskRoute(tx, row.provider, row.taskRef);
      if (route) return { kind: 'routed' as const, row, orgId: route.orgId };
      // 平台沒有記下、已經撤回的任務（#1589）：服務商送來的撤回事件沒有簽署任務要更新，重試也不會有（#1639）
      if (row.event.type === 'voided' && (await signTaskReclaimExists(tx, row.provider, row.taskRef))) {
        const reason = '平台撤回的服務商任務，沒有簽署任務要更新';
        await finishInbox(tx, row.id, { status: 'ignored', note: reason });
        return { kind: 'reclaimed' as const, reason };
      }
      const reason = '找不到路由列，建立簽署任務的交易可能還沒提交';
      return { kind: 'deferred' as const, row, reason, status: await failInbox(tx, row, reason) };
    });
    if (!claim) return { kind: 'not_claimed' };
    if (claim.kind === 'reclaimed') return { kind: 'ignored', reason: claim.reason };
    if (claim.kind === 'deferred') {
      console.info(`[signing] 簽署事件 ${claim.row.event.type} 暫存：對不到簽署任務 ${claim.row.taskRef}（${claim.status}）`);
      return { kind: 'deferred', reason: claim.reason, status: claim.status };
    }

    const { row } = claim;
    const orgCtx: OrgContext = systemWork(claim.orgId);
    try {
      // 事件進交易之前的準備（MIL-70）：先找出簽署標的，準備在交易外做
      const target = await db.inOrg(orgCtx, async (tx) => {
        const task = await findSignTaskByRef(tx, row.provider, row.taskRef);
        const found = task && subscribers[task.subject.type];
        return task && found ? { subject: task.subject, subscriber: found } : null;
      });
      const ctx = target ? forSubject(orgCtx, target.subject) : orgCtx;
      const prep = target ? await prepareEvent(ctx, target.subject, target.subscriber, row.event) : undefined;
      const applied = await db.inOrg(ctx, async (tx) => {
        const task = await findSignTaskByRef(tx, row.provider, row.taskRef);
        const subscriber = task && subscribers[task.subject.type];
        if (!task || !subscriber || !(await subscriber.exists(tx, task.subject))) {
          console.info(`[signing] 忽略簽署事件 ${row.event.type}：對不到簽署任務 ${row.taskRef}`);
          await finishInbox(tx, row.id, { status: 'ignored', note: '對不到簽署任務' });
          return null;
        }
        const outcome = await applyEventTx(tx, task.subject, subscriber, row.event, prep);
        // 不接受的事件（重複、亂序、email 不符）也標為已處理：重試不會讓它變得可接受
        await finishInbox(tx, row.id, outcome ? { status: 'done' } : { status: 'ignored', note: '事件不需要套用' });
        return { subject: task.subject, subscriber, outcome };
      });
      if (!applied) return { kind: 'ignored', reason: '對不到簽署任務' };
      // 提交後的收尾是外部 IO，失敗不回滾也不重試事件。文件之後可補抓
      try {
        await finishAfterCommit(ctx, applied.subject, applied.subscriber, applied.outcome);
      } catch (e) {
        console.error(`[signing] 簽署事件已套用，但收尾失敗：${errorMessage(e)}`);
      }
      return applied.outcome ? { kind: 'done' } : { kind: 'ignored', reason: '事件不需要套用' };
    } catch (e) {
      const error = errorMessage(e);
      console.error(`[signing] 處理簽署事件 ${row.id} 失敗：${error}`);
      const status = await db.inControl((tx) => failInbox(tx, row, error));
      return { kind: 'failed', error, status };
    }
  }

  // 處理失敗不往外拋：webhook 已經寫入 inbox，該回 2xx。連失敗都記不下來時，列停在 processing，期限到了由排程接手
  async function processInboxSafely(inboxId: string): Promise<InboxResult> {
    try {
      return await processInbox(inboxId);
    } catch (e) {
      const error = errorMessage(e);
      console.error(`[signing] 處理 inbox ${inboxId} 時發生非預期錯誤：${error}`);
      return { kind: 'failed', error, status: 'processing' };
    }
  }

  // 建立簽署任務失敗的記錄。寫不進去時只記 log，不蓋掉原本的錯誤
  async function markCreateFailed(
    ctx: OrgContext,
    outbox: Pick<OutboxRow, 'id' | 'action' | 'attempts'>,
    error: string
  ): Promise<void> {
    try {
      await db.inOrg(ctx, (tx) => failOutbox(tx, outbox, error));
    } catch (e) {
      console.error(`[signing] 記錄建立簽署任務失敗時出錯：${errorMessage(e)}`);
    }
  }

  /**
   * 服務商的任務已建立，寫回平台的交易丟出例外：確定平台沒有記下來，才向服務商撤回（#1589）。
   *
   * 交易丟出例外不代表沒有提交：連線在提交時中斷，資料庫可能已經提交。寫回的交易提交之前改過自己的 outbox 列，
   * 所以先鎖住那一列再讀：交易還沒結束時會等，讀到的是確定的結果。
   * - 已經記下來：回 true，這次送簽成立，不撤回。其餘都回 false。
   * - 沒有記下來：先留下任務編號與「還沒撤回」（人工處理清單），再撤回，成功後改記已撤回。中途程序終止時，清單上仍有這一筆。
   * - 任務編號記在別的簽署標的上：那是別人有效的任務，不撤回，留給人工處理。
   * - 查不到結果：不撤回，任務編號只留在 log。
   * 需要人工處理的 log 都有「轉人工處理清單」，維運用它告警（docs/deployment.md）。
   */
  async function reclaimUnrecordedTask(
    ctx: OrgContext,
    outboxId: string,
    taskProvider: SigningProvider,
    taskRef: string,
    reason: string
  ): Promise<boolean> {
    let state: 'recorded' | 'owned_by_other' | 'unrecorded';
    try {
      state = await db.inOrg(ctx, async (tx) => {
        const row = await lockOutbox(tx, outboxId);
        if (!row) throw new Error('找不到這次送簽的 outbox 列');
        if (row.status === 'done' && row.providerTaskRef === taskRef) return 'recorded';
        const owned = await signTaskRouteExists(tx, taskProvider.id, taskRef);
        const note = owned ? '服務商任務編號已記在別的簽署標的，沒有撤回，需要人工處理' : '服務商任務還沒確認撤回，需要人工處理';
        await recordUnrecordedTask(tx, outboxId, { providerTaskRef: taskRef, note: `${reason}。${note}`, reclaimed: false });
        if (owned) return 'owned_by_other';
        // 撤回之前就記下：服務商的撤回事件可能比撤回的回應先到
        await insertSignTaskReclaim(tx, taskProvider.id, taskRef);
        return 'unrecorded';
      });
    } catch (e) {
      console.error(`[signing] 無法確認服務商任務（${taskRef}）有沒有記下來，沒有撤回，轉人工處理清單：${errorMessage(e)}`);
      return false;
    }
    if (state === 'recorded') return true;
    if (state === 'owned_by_other') {
      console.error(`[signing] 服務商任務（${taskRef}）已記在別的簽署標的，沒有撤回，轉人工處理清單`);
      return false;
    }

    let outcome: { note: string; reclaimed: boolean };
    try {
      await taskProvider.voidTask(taskRef);
      outcome = { note: '服務商任務已撤回', reclaimed: true };
    } catch (e) {
      console.error(`[signing] 撤回服務商任務（${taskRef}）失敗，轉人工處理清單：${errorMessage(e)}`);
      outcome = { note: `撤回服務商任務失敗，需要人工處理：${errorMessage(e)}`, reclaimed: false };
    }
    try {
      const { note, reclaimed } = outcome;
      await db.inOrg(ctx, (tx) => recordUnrecordedTask(tx, outboxId, { providerTaskRef: taskRef, note: `${reason}。${note}`, reclaimed }));
    } catch (e) {
      console.error(`[signing] ${outcome.note}（${taskRef}），但寫下這個結果時出錯，轉人工處理清單：${errorMessage(e)}`);
    }
    return false;
  }
}

const PDF = 'application/pdf';

// 檔名由簽署標的推導，例：contract-<ULID>-signed.pdf
function fileNameOf(subject: SigningSubject, kind: ContractFileKind): string {
  return `${subject.type}-${subject.id}-${FILE_SUFFIX[kind]}.pdf`;
}

function describeSubject(subject: SigningSubject, subscriber: SigningSubscriber): string {
  return `${subscriber.label} ${subject.id} `;
}

function logFailure(
  subject: SigningSubject,
  subscriber: SigningSubscriber,
  kind: ContractFileKind,
  error: string
): SaveFileResult {
  console.error(`[signing] ${describeSubject(subject, subscriber)}的${CONTRACT_FILE_LABELS[kind]}保存失敗：${error}`);
  return { kind, ok: false, error };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export type SigningModule = ReturnType<typeof createSigningModule>;

// route handler 共用的錯誤回應：模組拒絕時用它給的狀態碼，其他失敗視為服務商錯誤
export function signingErrorResponse(e: unknown, fallbackMessage: string): Response {
  if (e instanceof SigningRefusal) return jsonError(e.status, e.message);
  // 任務額度用完（#1445）：說明原因與何時再試，不帶簽署服務商的原始回應
  if (e instanceof TaskQuotaExceeded) {
    return jsonError(e.status, e.message, { extra: { code: e.code, ...(e.nextReleaseAt ? { retry_after_at: e.nextReleaseAt } : {}) } });
  }
  // 送簽前檢查之後才有別的案件佔走期間（#1605）：資料庫擋下，回和檢查相同的說明
  const overlap = termOverlapRefusalOf(e);
  if (overlap) return jsonError(409, overlap.message, { extra: overlap.extra });
  // 模組開交易要組織脈絡。沒登入或不是組織身分時，和其他組織 route 的回應一致
  if (e instanceof Unauthenticated) return jsonError(401, e.message);
  if (e instanceof OrgContextRequired) return jsonError(403, e.message);
  return jsonError(502, e instanceof Error ? e.message : fallbackMessage);
}

function refuseIfUnsupported(reason: string | undefined, status: number): void {
  if (reason) throw new SigningRefusal(status, reason);
}

// 同一簽署任務內 email 不得重複：email 守門靠它分辨重試與下一位的簽署（ADR-0010 決議 9）
function refuseInvalidSequence(signers: Signer[]): void {
  if (signers.length === 0) throw new SigningRefusal(400, '簽署序列不得為空');
  const seen = new Set<string>();
  for (const { email } of signers) {
    const key = normalizeEmail(email);
    if (seen.has(key)) {
      throw new SigningRefusal(400, `簽署人的 email 重複：${email}。每位簽署人必須使用不同的 email，請修正後再送簽。`);
    }
    seen.add(key);
  }
}

async function requireCurrentSigner(
  tx: OrgTx,
  subject: SigningSubject,
  subscriber: SigningSubscriber
): Promise<{ signer: CurrentSigner; task: SignTaskRecord }> {
  const task = await findSignTask(tx, subject);
  const signer = task && currentSignerOf(task);
  if (!signer) throw new SigningRefusal(409, `${subscriber.label}不在簽署中，沒有待簽方`);
  return { signer, task };
}

const typeOfEvent = (event: SigningEvent | ((task: SignTaskRecord) => SigningEvent)): string =>
  typeof event === 'function' ? 'mock' : event.type;

// 只記理由與事件種類。email 是個資，不寫進 log。
function logIgnored(subject: SigningSubject, eventType: string, reason: string): null {
  console.info(`[signing] 忽略簽署事件 ${eventType}：${subject.type} ${subject.id}，${reason}`);
  return null;
}

// 準備失敗不得擋下簽署進度：簽署已經發生，法律事實優先（ADR-0018 決議 11）
async function prepareOutcome(
  subject: SigningSubject,
  subscriber: SigningSubscriber,
  event: SigningEvent,
  eventAt: string,
  read: ReadInOrg
): Promise<unknown> {
  if (!subscriber.prepareOutcome) return undefined;
  try {
    return await subscriber.prepareOutcome(subject, event, eventAt, read);
  } catch (e) {
    console.error(`[signing] ${subject.type} ${subject.id} 簽署事件的準備失敗：${errorMessage(e)}`);
    return undefined;
  }
}

// 事件提交後的處理（例如自動撤回）失敗不得讓 webhook 回非 2xx，否則點點簽重試會累積到暫停 webhook
async function runAfterOutcome(
  subject: SigningSubject,
  subscriber: SigningSubscriber,
  outcome: ProgressOutcome,
  tools: AfterOutcomeTools
): Promise<void> {
  if (!subscriber.afterOutcome) return;
  try {
    await subscriber.afterOutcome(subject, outcome, tools);
  } catch (e) {
    console.error(`[signing] ${subject.type} ${subject.id} 簽署事件後的處理失敗：${errorMessage(e)}`);
  }
}

// 訂閱者完成後的處理失敗不得讓 webhook 回非 2xx（MIL-52）
async function runAfterCompleted(subject: SigningSubject, subscriber: SigningSubscriber): Promise<void> {
  try {
    await subscriber.afterCompleted(subject);
  } catch (e) {
    console.error(`[signing] ${subject.type} ${subject.id} 完成後的處理失敗：${errorMessage(e)}`);
  }
}
