import { PAPER_LINK_INVALID_MESSAGE, PAPER_PROCESSING_FAILED_MESSAGE } from '@/lib/paper-signing/texts';

// 紙本簽署確認頁呼叫公開 API 的部分（MIL-250 畫面段乙，API 在 MIL-248）。
// 頁面要顯示的資料與文字全部取自 GET /api/paper-confirm/<碼>：個資告知、確認文字與兩個版本號都用 API 回的值。
// 請求只送給同網域，不送 Referer：碼在網址裡，不讓它跟著請求離開這個網域。
// credentials 用 same-origin：demo 環境的 Basic Auth 要靠瀏覽器帶 HTTP 驗證的憑證，設 omit 會讓請求被 401 擋下。API 本來就不看登入狀態。

export interface ConfirmationParty {
  title: string;
  name: string;
}

/** 確認頁的資料。形狀與 GET /api/paper-confirm/<碼> 的 data 相同。 */
export interface ConfirmationView {
  practice_name: string;
  document_name: string;
  party_a: ConfirmationParty;
  party_b: ConfirmationParty;
  property_address: string;
  signed_on: string;
  seat_title: string;
  notice: { version: string; paragraphs: string[] };
  statement: { version: string; text: string };
}

export type PageLoad =
  | { kind: 'ready'; view: ConfirmationView }
  /** 404：所有無效的連結都在這裡，頁面不分原因。message 是 API 回的固定訊息。 */
  | { kind: 'invalid'; message: string }
  /** 網路錯誤、5xx 或內容不合預期。不是連結的問題，請對方稍後重新整理。 */
  | { kind: 'failed' };

export type Answer = 'confirmed' | 'declined';

export type AnswerResult =
  | { kind: 'done'; outcome: Answer }
  | { kind: 'invalid'; message: string }
  /** 409：告知或確認文字已更新，請對方重新整理頁面。 */
  | { kind: 'stale'; message: string }
  /** 500、網路錯誤與 400：對方能再按一次。API 會補送事件，重按是安全的。 */
  | { kind: 'retry'; message: string };

export const NETWORK_FAILED_MESSAGE = '網路發生問題，請檢查連線後再按一次。';
export const STALE_FALLBACK_MESSAGE = '頁面的內容已更新，請重新整理頁面。';

const PUBLIC_REQUEST = { cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' } as const;

export function confirmApiPath(code: string, suffix = ''): string {
  return `/api/paper-confirm/${encodeURIComponent(code)}${suffix}`;
}

/** 掃描檔的連結。同網域的相對路徑，用新分頁開啟。 */
export function scanPath(code: string): string {
  return confirmApiPath(code, '/scan');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string';

const isParty = (value: unknown): value is ConfirmationParty => isRecord(value) && isText(value.title) && isText(value.name);

/** 檢查 API 回的資料形狀。形狀不對時，頁面寧可請對方重新整理，也不顯示缺欄位的畫面。 */
export function parseView(data: unknown): ConfirmationView | null {
  if (!isRecord(data)) return null;
  const { notice, statement } = data;
  if (!isText(data.practice_name) || !isText(data.document_name) || !isText(data.property_address)) return null;
  if (!isText(data.signed_on) || !isText(data.seat_title)) return null;
  if (!isParty(data.party_a) || !isParty(data.party_b)) return null;
  if (!isRecord(notice) || !isText(notice.version) || !Array.isArray(notice.paragraphs) || !notice.paragraphs.every(isText)) return null;
  if (!isRecord(statement) || !isText(statement.version) || !isText(statement.text)) return null;
  return {
    practice_name: data.practice_name,
    document_name: data.document_name,
    party_a: { title: data.party_a.title, name: data.party_a.name },
    party_b: { title: data.party_b.title, name: data.party_b.name },
    property_address: data.property_address,
    signed_on: data.signed_on,
    seat_title: data.seat_title,
    notice: { version: notice.version, paragraphs: [...notice.paragraphs] },
    statement: { version: statement.version, text: statement.text },
  };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await res.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

const errorText = (body: Record<string, unknown>, fallback: string): string =>
  isText(body.error) && body.error !== '' ? body.error : fallback;

export async function loadConfirmation(code: string): Promise<PageLoad> {
  try {
    const res = await fetch(confirmApiPath(code), PUBLIC_REQUEST);
    const body = await readJson(res);
    if (res.status === 404) return { kind: 'invalid', message: errorText(body, PAPER_LINK_INVALID_MESSAGE) };
    if (!res.ok) return { kind: 'failed' };
    const view = parseView(body.data);
    return view ? { kind: 'ready', view } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * 送出確認或否認。版本號用頁面載入時 API 給的值。
 * 否認的原因 200 字以內，只在有填時才送。
 */
export async function submitAnswer(code: string, view: ConfirmationView, answer: Answer, reason: string): Promise<AnswerResult> {
  const trimmed = reason.trim();
  const payload =
    answer === 'confirmed'
      ? { noticeVersion: view.notice.version, statementVersion: view.statement.version }
      : { noticeVersion: view.notice.version, ...(trimmed === '' ? {} : { reason: trimmed }) };
  try {
    const res = await fetch(confirmApiPath(code, answer === 'confirmed' ? '/confirm' : '/decline'), {
      ...PUBLIC_REQUEST,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await readJson(res);
    if (res.status === 404) return { kind: 'invalid', message: errorText(body, PAPER_LINK_INVALID_MESSAGE) };
    if (res.status === 409) return { kind: 'stale', message: errorText(body, STALE_FALLBACK_MESSAGE) };
    if (!res.ok) return { kind: 'retry', message: errorText(body, PAPER_PROCESSING_FAILED_MESSAGE) };
    const data = body.data;
    const outcome = isRecord(data) && (data.outcome === 'confirmed' || data.outcome === 'declined') ? data.outcome : answer;
    return { kind: 'done', outcome };
  } catch {
    return { kind: 'retry', message: NETWORK_FAILED_MESSAGE };
  }
}
