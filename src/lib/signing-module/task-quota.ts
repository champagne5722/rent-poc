// 簽署服務商的任務額度（#1445）。點點簽沙盒每 24 小時只能建立 20 個簽署任務（官方文件 Sandbox 頁的 Usage Limitation），
// 上限往回算 24 小時，不是每天歸零。超過時建立任務回 403，error_key 是 over_task_usage（error_code 403032）。
// 額度以點點簽的任務清單為準：同一個沙盒帳號也可能被本機開發用到，平台自己的紀錄數不到那些任務。
// 查詢結果只有數字與時間，不含任務內容、檔名、簽署人或金鑰。

/** 點點簽沙盒每 24 小時能建立的任務數。 */
export const SANDBOX_TASK_LIMIT = 20;
export const TASK_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * 自動流程的門檻：部署後驗收與補示範資料送簽之前先查額度，往回 24 小時已建立的任務達到這個數就不送簽，
 * 保留至少 SANDBOX_TASK_LIMIT − 12 = 8 份給人在示範站自己走與一次自租實走。驗收從額度查詢的回應讀這個值。
 */
export const AUTOMATION_TASK_THRESHOLD = 12;

export type DottedSignEnvironment = 'sandbox' | 'production';

export type TaskQuota =
  | { applicable: false }
  | {
      applicable: true;
      /** 往回 24 小時已建立的任務數。 */
      used: number;
      limit: number;
      /** 最早什麼時候釋出下一份（ISO 8601）。還沒用完時是 null：現在就可以送。 */
      nextReleaseAt: string | null;
      /** 往回 24 小時內每一份的釋出時間，由舊到新（ISO 8601）。只有時間。 */
      releaseTimes: string[];
    };

/** 由任務的建立時間（Unix 秒數）算額度。 */
export function computeTaskQuota(createdAtSeconds: readonly number[], now: Date, limit = SANDBOX_TASK_LIMIT): TaskQuota {
  const cutoff = now.getTime() - TASK_QUOTA_WINDOW_MS;
  const releases = createdAtSeconds
    .map((s) => s * 1000)
    .filter((ms) => ms > cutoff)
    .sort((a, b) => a - b)
    .map((ms) => new Date(ms + TASK_QUOTA_WINDOW_MS).toISOString());
  const used = releases.length;
  // 用完時，第 limit 新的任務（往回數第 used − limit + 1 舊）釋出後才有一份
  return { applicable: true, used, limit, nextReleaseAt: used < limit ? null : releases[used - limit], releaseTimes: releases };
}

type Request = (path: string, init?: RequestInit) => Promise<unknown>;
// 每頁上限 20（官方文件 per_page 的 maximum）。沙盒 24 小時最多 20 個，翻到第 5 頁仍在 24 小時內就停，算到的數已超過上限
const PER_PAGE = 20;
const MAX_PAGES = 5;

/**
 * 查點點簽任務清單（GET /v1/sign_tasks/list），依建立時間新到舊翻頁，遇到超過 24 小時的任務就停。
 * scope 用 sign_tasks.general.read。任務缺建立時間時丟例外：數不出來就不能當成額度足夠。
 */
export async function fetchSandboxTaskQuota(request: Request, now: Date): Promise<TaskQuota> {
  const cutoff = now.getTime() - TASK_QUOTA_WINDOW_MS;
  const created: number[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const json = (await request(`/v1/sign_tasks/list?status=all&sort_type=created_at&order_by=desc&per_page=${PER_PAGE}&page=${page}`)) as {
      data?: { total_pages?: unknown; tasks?: { created_at?: unknown }[] };
    } | null;
    const tasks = json?.data?.tasks;
    if (!Array.isArray(tasks)) throw new Error('點點簽任務清單的回應沒有 tasks');
    let reachedOld = false;
    for (const task of tasks) {
      if (typeof task?.created_at !== 'number') throw new Error('點點簽任務清單的任務沒有建立時間');
      if (task.created_at * 1000 <= cutoff) reachedOld = true;
      else created.push(task.created_at);
    }
    const totalPages = typeof json?.data?.total_pages === 'number' ? json.data.total_pages : page;
    if (reachedOld || tasks.length < PER_PAGE || page >= totalPages) break;
  }
  return computeTaskQuota(created, now);
}

/** 建立任務的錯誤是不是點點簽的任務額度用完（403032 over_task_usage）。驗證額度用完（403068）不是。 */
export function isOverTaskUsage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('over_task_usage') || /\b403032\b/.test(message);
}

const TAIPEI = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** 2026/12/25 04:18 這種寫法，台北時間。 */
export function formatTaipeiMinute(iso: string): string {
  const parts = Object.fromEntries(TAIPEI.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 給使用者看的訊息。正式環境不寫沙盒的數字；不得含點點簽的原始回應。 */
export function taskQuotaMessage(environment: DottedSignEnvironment, nextReleaseAt: string | null): string {
  if (environment === 'production') return '電子簽署服務的任務額度已用完，請聯絡平台營運者';
  const head = `點點簽測試環境每 24 小時最多送出 ${SANDBOX_TASK_LIMIT} 份，目前已用完`;
  return nextReleaseAt ? `${head}，最早可在 ${formatTaipeiMinute(nextReleaseAt)}（台北時間）之後再送簽` : `${head}，請稍後再試`;
}

/** 簽署服務商的任務額度用完。送簽失敗，route 回 429 與這裡的訊息（signingErrorResponse）。 */
export class TaskQuotaExceeded extends Error {
  readonly status = 429;
  readonly code = 'task_quota_exceeded';
  constructor(
    readonly environment: DottedSignEnvironment,
    readonly nextReleaseAt: string | null,
  ) {
    super(taskQuotaMessage(environment, nextReleaseAt));
    this.name = 'TaskQuotaExceeded';
  }
}
