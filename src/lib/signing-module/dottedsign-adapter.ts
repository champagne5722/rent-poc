import crypto from 'crypto';
import { CONTRACT_FILE_LABELS } from '../types';
import type { ContractFileKind, SignatureField } from '../types';
import type {
  ParsedWebhook,
  SignableDocument,
  Signer,
  SigningEvent,
  SigningEventType,
  SigningProvider,
} from './provider';
import {
  findPhoneProblems,
  phoneProblemMessage,
  redactPhones,
  SignerVerificationError,
  toVerifySource,
  type CreateTaskOptions,
  type VerifyFailureCode,
} from './verification';
import type { DottedSignEnvironment } from '../dottedsign';
import { fetchSandboxTaskQuota, isOverTaskUsage, TaskQuotaExceeded } from './task-quota';

// 點點簽 adapter：把簽署服務商的 API 細節集中在這裡。踩坑紀錄見 docs/dottedsign-integration.md。
// HTTP 與 token 在 ../dottedsign.ts，這裡只負責翻譯請求與 webhook。

export type DottedSignRequest = (path: string, init?: RequestInit) => Promise<unknown>;

// 下載預簽連結用。連結指向 S3，不帶點點簽的 token。
export type FetchFile = (url: string) => Promise<Response>;

export function createDottedSignProvider(deps: {
  request: DottedSignRequest;
  clientSecret: string;
  fetchFile?: FetchFile;
  // 建立任務時是否送簽署人的驗證方式（ADR-0018、ADR-0098）。預設不送。
  // 沙盒停用驗證，帶了會回 400428，所以由全域開關（DOTTEDSIGN_VERIFY_SIGNERS）決定，不從金鑰字串推斷。
  // 開關已開時，每位簽署人的驗證方式（Signer.verifyMethods，簽署模組已把簽署人驗證設定合進來）才會送出。
  // 簽署人沒有驗證方式時不送 verify_methods。沒有退回 email 的行為。
  verifySigners?: boolean;
  // 接的是沙盒還是正式環境（dottedsignEnvironment，#1445）。只有沙盒查得到「往回 24 小時用了幾份」，預設是沙盒（與 API 位址的預設相同）
  environment?: DottedSignEnvironment;
  // 算額度用的現在。只有測試傳
  now?: () => Date;
}): SigningProvider {
  const { request, clientSecret, fetchFile = (url) => fetch(url), verifySigners = false, environment = 'sandbox', now = () => new Date() } = deps;

  const taskQuota = async () => (environment === 'sandbox' ? fetchSandboxTaskQuota(request, now()) : ({ applicable: false } as const));

  const postTaskId = (path: string, taskRef: string) =>
    request(path, { method: 'POST', body: JSON.stringify({ task_id: Number(taskRef) }) });

  return {
    id: 'dottedsign',
    mode: 'live',
    sendsVerification: verifySigners,
    unsupported: { simulate: 'live 模式下請走真實 webhook' },
    taskQuota,

    async createTask({ document, signers, options }) {
      // 失敗封閉：驗證方式含 sms 而缺手機號碼時，在送出任何請求之前就失敗，不建立任務
      if (verifySigners) {
        const problems = findPhoneProblems(signers);
        if (problems.length > 0) throw new Error(phoneProblemMessage(problems));
      }
      const body = JSON.stringify(buildCreateTaskBody(document, signers, verifySigners, options));
      let json: { data: { task_id: number } };
      try {
        json = (await request('/v1/sign_tasks', { method: 'POST', body })) as typeof json;
      } catch (e) {
        // 任務額度用完（over_task_usage）：換成說明原因與何時再試的錯誤，不帶點點簽的原始回應（#1445）。
        // 沙盒另查任務清單算最早釋出的時間，查不到時訊息只寫「請稍後再試」
        if (isOverTaskUsage(e)) {
          const quota = environment === 'sandbox' ? await taskQuota().catch(() => null) : null;
          throw new TaskQuotaExceeded(environment, quota?.applicable ? quota.nextReleaseAt : null);
        }
        // 服務商的錯誤回應可能帶回請求內容，丟出前先移除手機號碼
        throw explainFailure(e, signers, verifySigners && hasVerifyMethods(signers));
      }
      return { taskRef: String(json.data.task_id) };
    },

    // 簽署連結只對當前簽署人有效，還沒輪到會回 400_937 stage_not_acting。
    async getSignLink(taskRef, email, redirectUrl) {
      // ⚠️ 文件寫 task_ids[]，sandbox 實測帶方括號（含未編碼）一律回 400998，只吃 task_ids=<id>（見整合筆記）
      let query = `task_ids=${encodeURIComponent(taskRef)}&email=${encodeURIComponent(email)}`;
      if (redirectUrl) query += `&redirect_url=${encodeURIComponent(redirectUrl)}`;
      const json = (await request(`/v1/sign_tasks/share_link?${query}`)) as { data?: { share_link?: string } };
      const link = json.data?.share_link;
      if (!link) throw new Error('點點簽未回傳簽署連結');
      return link;
    },

    // 重寄通知信。端點是 email_request（點點簽 1.0.13 新增），不是 /v1/sign_tasks/resend：
    // 後者是「重送任務」，只有已結束的任務能用，進行中的任務一律回 403036（#1026 的根因，見整合筆記）。
    async resend(taskRef, email) {
      await request('/v1/sign_tasks/email_request', {
        method: 'POST',
        body: JSON.stringify({ task_id: Number(taskRef), email }),
      });
    },

    async voidTask(taskRef) {
      await postTaskId('/v1/sign_tasks/void', taskRef);
    },

    // 先取預簽連結再下載。scope 是 sign_tasks.download.read。
    // ⚠️ 參數名是 `file_types[]`，下載端點實測可用方括號，與 share_link 的 task_ids 不同（見整合筆記）。
    // 回應形狀：{ data: { task: "<S3 預簽連結>" } }，key 對應 file_types[] 的值。
    async downloadFile(taskRef, kind) {
      const fileType = DS_FILE_TYPES[kind];
      const json = (await request(
        `/v1/sign_tasks/download_link?task_id=${encodeURIComponent(taskRef)}&file_types[]=${fileType}`
      )) as { data?: Record<string, unknown> } | null;
      const link = json?.data?.[fileType];
      if (typeof link !== 'string' || !link) throw new Error(`點點簽未回傳${CONTRACT_FILE_LABELS[kind]}的下載連結`);
      // 預簽連結 15 分鐘失效且會 302 轉址，fetch 預設跟隨
      const res = await fetchFile(link);
      if (!res.ok) throw new Error(`下載連結回應 ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },

    // 主動查任務狀態：GET /v1/sign_tasks?task_id=。completed、declined、voided 轉成與 webhook 相同的事件，
    // 其餘（draft、waiting、expired、deleted）回 null。事件時間用任務的最後修改時間（Unix 秒數）。
    async fetchTerminalEvent(taskRef) {
      const json = (await request(`/v1/sign_tasks?task_id=${encodeURIComponent(taskRef)}`)) as {
        data?: { status?: unknown; last_modified_at?: unknown };
      } | null;
      const status = json?.data?.status;
      if (status !== 'completed' && status !== 'declined' && status !== 'voided') return null;
      const event: SigningEvent = { type: status };
      const at = json?.data?.last_modified_at;
      if (typeof at === 'number') event.occurredAt = new Date(at * 1000).toISOString();
      return event;
    },

    parseWebhook(rawBody, headers) {
      // 後台儲存 webhook URL 時會送一記空 body 的驗證 ping（無簽章 header），需回 200 否則註冊失敗（實測踩過）
      if (!rawBody) return { kind: 'ping' };
      if (!verifySignature(rawBody, headers.get('signature'), clientSecret)) {
        return { kind: 'invalid', status: 401, reason: 'invalid signature' };
      }
      return parseDottedSignPayload(rawBody);
    },
  };
}

// 檔案種類對點點簽 file_types[] 的值。官方註明 audit_trail 需任務為 completed、declined 或 voided。
const DS_FILE_TYPES: Record<ContractFileKind, string> = {
  signed_pdf: 'task',
  audit_trail: 'audit_trail',
};

// 內部存的簽署區域是相對比例（原點左上、y 向下）；
// 點點簽 coord 為 [left-x, bottom-y, right-x, top-y]，原點左下，單位是 PDF points（已實測）。
export function toDsCoord(
  f: SignatureField,
  pageSize: SignableDocument['pageSize']
): [number, number, number, number] {
  const { width: W, height: H } = pageSize;
  const left = f.x * W;
  const right = (f.x + f.w) * W;
  const top = (1 - f.y) * H;
  const bottom = (1 - (f.y + f.h)) * H;
  return [round2(left), round2(bottom), round2(right), round2(top)];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function buildCreateTaskBody(
  document: SignableDocument,
  signers: Signer[],
  verifySigners: boolean,
  options: CreateTaskOptions = {},
) {
  const taskSetting = buildTaskSetting(options);
  return {
    file_name: document.fileName.replace(/[."*:<>?/\\|~#%&{}]/g, ''),
    base64_file: Buffer.from(document.pdf).toString('base64'),
    has_order: true, // stages 順序即簽署順序
    start: true, // 預設 false 只會建立草稿、不寄信給簽署人（實測踩過）
    stages: signers.map((signer) => buildStage(signer, document.pageSize, verifySigners, options)),
    ...(taskSetting ? { task_setting: taskSetting } : {}),
  };
}

// 沒給的選項不送，維持點點簽的預設（現行行為）。
// forget_remind 是簽署提醒，expire_remind 是到期提醒，兩個一起開關。
function buildTaskSetting(options: CreateTaskOptions): { forget_remind: boolean; expire_remind: boolean } | null {
  if (options.reminders === undefined) return null;
  return { forget_remind: options.reminders, expire_remind: options.reminders };
}

// informable 是「任務更新時用 email 通知簽署人」，forward_enable 是「簽署人能換人」。
// ⚠️ forward_enable 對 task owner 同時是簽署人的情況必須是 true，所以只在呼叫者明確要求時才送。
function buildStageSetting(options: CreateTaskOptions): { informable?: boolean; forward_enable?: boolean } | null {
  const setting: { informable?: boolean; forward_enable?: boolean } = {};
  if (options.informable !== undefined) setting.informable = options.informable;
  if (options.allowForward !== undefined) setting.forward_enable = options.allowForward;
  return Object.keys(setting).length > 0 ? setting : null;
}

function buildStage(
  signer: Signer,
  pageSize: SignableDocument['pageSize'],
  verifySigners: boolean,
  options: CreateTaskOptions,
) {
  const stageSetting = buildStageSetting(options);
  const verifyMethods = verifySigners ? toVerifyMethods(signer, options) : [];
  return {
    name: signer.name,
    email: signer.email,
    stage_type: 'sign',
    field_settings: signer.signatureFields.map((f) => ({
      field_type: 'signature',
      page: f.page,
      coord: toDsCoord(f, pageSize),
      options: { force: true },
    })),
    ...(stageSetting ? { stage_setting: stageSetting } : {}),
    ...(verifyMethods.length > 0 ? { verify_methods: verifyMethods } : {}),
    // decline_enable 不硬帶 true：signer 同時是 task owner（同帳號信箱）時 API 會回 400417，
    // 交由 API 預設（owner 預設 false、其他簽署人預設 true）
  };
}

interface DsVerifyMethod {
  verify_type: string;
  verify_source?: string;
  occasion?: string;
}

// 簽署人沒有驗證方式時不送。驗證方式已由簽署模組把簽署人驗證設定合進來，這裡沒有退回 email 的行為。
// ⚠️ email 驗證不送 verify_source：官方文件只在 sms 與 twca_mid 要求它，email 驗證用簽署人的 email。
// sms 的 verify_source 是區碼加號碼，實際格式待前置驗證確認（#533），轉換集中在 toVerifySource。
function toVerifyMethods(signer: Signer, options: CreateTaskOptions): DsVerifyMethod[] {
  return (signer.verifyMethods ?? []).map((verifyType): DsVerifyMethod => {
    const method: DsVerifyMethod = { verify_type: verifyType };
    if (verifyType === 'sms') {
      // createTask 已檢查過手機號碼。這裡再擋一次，轉換失敗時不得送出沒有 verify_source 的 sms
      const source = signer.phone ? toVerifySource(signer.phone) : null;
      if (!source) throw new Error('簽署人的手機號碼無法轉成驗證來源');
      method.verify_source = source;
    }
    if (options.verifyOccasion) method.occasion = options.verifyOccasion;
    return method;
  });
}

function hasVerifyMethods(signers: readonly Signer[]): boolean {
  return signers.some((s) => (s.verifyMethods?.length ?? 0) > 0);
}

// 驗證相關的錯誤碼：400428 invalid_verify_params（方案或群組沒開驗證，sandbox 實測）、
// 403068 over_verify_method_usage（驗證額度用完）。送簽失敗並說明原因，不降級成不驗證（ADR-0098 決議 6）。
const VERIFY_ERROR_CODES = /\b(400428|403068)\b/;

const VERIFY_FAILURE_TEXT: Record<VerifyFailureCode, string> = {
  '400428': '點點簽拒絕簽署人驗證設定，送簽失敗。方案或群組沒有開放驗證。系統不會自動改成不驗證。',
  '403068': '點點簽的驗證額度已用完，送簽失敗。請聯絡平台營運者。系統不會自動改成不驗證。',
};

// 把服務商的錯誤整理成送簽失敗的原因。訊息一律先移除手機號碼。
// 帶了驗證方式而收到驗證相關的錯誤碼時，丟 SignerVerificationError，簽署模組靠它的 code 通知營運者。
function explainFailure(e: unknown, signers: readonly Signer[], sentVerification: boolean): unknown {
  if (!(e instanceof Error)) return e;
  const message = redactPhones(e.message, signers);
  const code = sentVerification ? VERIFY_ERROR_CODES.exec(e.message)?.[1] : undefined;
  if (code === '400428' || code === '403068') {
    // cause 不放原始例外：它的訊息沒有移除手機號碼
    return new SignerVerificationError(code, `${VERIFY_FAILURE_TEXT[code]}原始回應：${message}`);
  }
  if (message === e.message) return e;
  return new Error(message);
}

// webhook 簽章（已實測確認）：header `Signature` = HMAC-SHA256(client_secret, raw body) 的 hex
function verifySignature(rawBody: string, signatureHeader: string | null, clientSecret: string): boolean {
  if (!signatureHeader) return false;
  const expected = crypto.createHmac('sha256', clientSecret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
  } catch {
    return false;
  }
}

const SIGNING_EVENT_TYPES: readonly SigningEventType[] = ['signed', 'completed', 'declined', 'voided'];

function isSigningEventType(action: unknown): action is SigningEventType {
  return SIGNING_EVENT_TYPES.includes(action as SigningEventType);
}

// payload 欄位與實測範例見整合筆記。viewed、created、sent 等未處理的事件一律忽略。
export function parseDottedSignPayload(rawBody: string): ParsedWebhook {
  let payload: {
    resource_id?: unknown;
    resource_type?: unknown;
    action_name?: unknown;
    event_email?: unknown;
    event_datetime?: unknown;
    other_info?: { reason?: unknown } | null;
  } | null;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { kind: 'invalid', status: 400, reason: 'invalid json' };
  }

  if (payload?.resource_type !== 'task' || payload.resource_id == null || !isSigningEventType(payload.action_name)) {
    return { kind: 'ignored' };
  }

  const event: SigningEvent = { type: payload.action_name };
  if (typeof payload.event_email === 'string') event.email = payload.event_email;
  const reason = payload.other_info?.reason;
  if (typeof reason === 'string') event.reason = reason;
  // event_datetime 實測是 Unix 秒數
  if (typeof payload.event_datetime === 'number') {
    event.occurredAt = new Date(payload.event_datetime * 1000).toISOString();
  }
  return { kind: 'event', taskRef: String(payload.resource_id), event };
}
