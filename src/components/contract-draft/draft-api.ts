import type { MandatorFillNoticeOutcome } from '@/lib/case-store/mandator-fill-notice';
import type { SendCheckReason } from '@/lib/contracts/send-check';
import type { MandateScope } from '@/lib/mandate-schedule';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SignatureField } from '@/lib/types';

// 草稿續編的請求（#949）。打既有的 API：PUT /api/contracts/[id]、PUT /api/contracts/[id]/mandate-items、
// POST /api/contracts/[id]/review-delivery、GET /api/contracts/[id]。權限、狀態與格式的檢查都在 API，
// 這裡只送出並把結果換成給使用者看的一句話。

export type Result = { ok: true } | { ok: false; message: string };

const NETWORK_FAILED = '網路連線失敗，變更還沒有存下來';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const enc = encodeURIComponent;

async function send(url: string, method: string, body: unknown, fetcher: typeof fetch): Promise<{ response: Response; json: Record<string, unknown> } | null> {
  try {
    const response = await fetcher(url, {
      method,
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return {
      response,
      json: (await response.json().catch(() => ({}))) as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

export async function saveDraftFields(id: string, fields: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<Result> {
  const sent = await send(`/api/contracts/${enc(id)}`, 'PUT', { fields }, fetcher);
  if (!sent) return { ok: false, message: NETWORK_FAILED };
  if (!sent.response.ok) {
    const error = typeof sent.json.error === 'string' ? sent.json.error : null;
    // 頁面開著的時候不動產說明書才送簽：承租人從這一刻起不能改，要重新整理才會變成唯讀（#1281）
    if (sent.json.code === 'disclosure_locked') return { ok: false, message: `${error ?? '不動產說明書已經送簽，承租人不能改'}。請重新整理頁面，承租人會改為唯讀` };
    return { ok: false, message: error ?? '儲存失敗，請再試一次' };
  }
  return { ok: true };
}

/** 簽名框（#950）：只送 signature_fields，API 沿用草稿原本的欄位。 */
export async function saveSignatureFields(id: string, signatureFields: SignatureField[], fetcher: typeof fetch = fetch): Promise<Result> {
  const sent = await send(`/api/contracts/${enc(id)}`, 'PUT', { signature_fields: signatureFields }, fetcher);
  if (!sent) return { ok: false, message: '網路連線失敗，簽名框還沒有存下來' };
  if (!sent.response.ok)
    return {
      ok: false,
      message: typeof sent.json.error === 'string' ? sent.json.error : '簽名框儲存失敗，請再試一次',
    };
  return { ok: true };
}

/** 簽署方式（#951）：只送 signing_method，不動欄位與簽名框，所以不會清掉交付日。 */
export async function saveSigningMethod(id: string, method: 'online' | 'paper', fetcher: typeof fetch = fetch): Promise<Result> {
  const sent = await send(`/api/contracts/${enc(id)}`, 'PUT', { signing_method: method }, fetcher);
  if (!sent) return { ok: false, message: '網路連線失敗，簽署方式還沒有存下來' };
  if (!sent.response.ok)
    return {
      ok: false,
      message: typeof sent.json.error === 'string' ? sent.json.error : '簽署方式儲存失敗，請再試一次',
    };
  return { ok: true };
}

/** 委託管理：委託範圍由選配項目推導，欄位存完後把每個租賃單位的範圍同步到委託標的清單。 */
export async function saveMandateScopes(id: string, items: { propertyId: string; scopes: MandateScope[] }[], fetcher: typeof fetch = fetch): Promise<Result> {
  const sent = await send(`/api/contracts/${enc(id)}/mandate-items`, 'PUT', { items }, fetcher);
  if (!sent) return { ok: false, message: NETWORK_FAILED };
  if (!sent.response.ok)
    return {
      ok: false,
      message: typeof sent.json.error === 'string' ? sent.json.error : '委託範圍儲存失敗，請再試一次',
    };
  return { ok: true };
}

export type ReviewResult = { ok: true; deliveredOn: string; deliveredAt: string | null; signableOn: string | null } | { ok: false; message: string };

export async function recordReviewDelivery(id: string, deliveredOn: string, fetcher: typeof fetch = fetch): Promise<ReviewResult> {
  const sent = await send(`/api/contracts/${enc(id)}/review-delivery`, 'POST', { delivered_on: deliveredOn }, fetcher);
  if (!sent) return { ok: false, message: '網路連線失敗，交付日還沒有記錄' };
  if (!sent.response.ok)
    return {
      ok: false,
      message: typeof sent.json.error === 'string' ? sent.json.error : '交付日記錄失敗，請再試一次',
    };
  const data = (sent.json.data ?? {}) as {
    review_delivered_on?: string;
    review_delivered_at?: string | null;
    review_signable_on?: string | null;
  };
  return {
    ok: true,
    deliveredOn: data.review_delivered_on ?? deliveredOn,
    deliveredAt: data.review_delivered_at ?? null,
    signableOn: data.review_signable_on ?? null,
  };
}

export interface DraftReadback {
  reviewDeliveredOn: string | null;
  /** 記錄過交付日之後，契約內容最後改動的台北日期（#1312）。交付日不得早於它。沒有下限是 null。 */
  changedAfterDeliveryOn: string | null;
  /** 後端可能把承租人 Email 換成案件更正後的值（#1268）。合約沒有這個欄位時是 undefined。 */
  tenantEmail: string | undefined;
  /** 合約目前的欄位。指派執業人員之後，當事人與平台帶入的欄位由伺服端補，畫面讀回來才一致（#1282）。 */
  fields: Record<string, unknown>;
}

/**
 * 存檔之後讀回：內容改動時資料庫會清掉交付日，承租人 Email 可能被換成案件更正後的值，畫面要和資料庫一致。讀不到回 undefined。
 * 欄位存檔與指派存檔都讀這一支（指派改到合約欄位，資料庫同樣會清掉交付日，#1282）。
 */
export async function fetchDraftReadback(id: string, fetcher: typeof fetch = fetch): Promise<DraftReadback | undefined> {
  try {
    const response = await fetcher(`/api/contracts/${enc(id)}`);
    if (!response.ok) return undefined;
    const body = (await response.json()) as {
      data?: { review_delivered_on?: string | null; changed_after_delivery_on?: string | null; fields?: Record<string, unknown> };
    };
    const fields = body.data?.fields ?? {};
    const email = fields.tenantEmail;
    return { reviewDeliveredOn: body.data?.review_delivered_on ?? null, changedAfterDeliveryOn: body.data?.changed_after_delivery_on ?? null, tenantEmail: typeof email === 'string' ? email : undefined, fields };
  } catch {
    return undefined;
  }
}

/** 送簽前檢查（#1167）：唯讀，回目前全部擋下送簽的原因。讀不到回 null，畫面不說可以送簽。method 是 null 時不指定，由 API 照草稿判斷（還沒選，#1137）。 */
export async function fetchSendCheck(id: string, method: 'online' | 'paper' | null, fetcher: typeof fetch = fetch): Promise<{ sendable: boolean; method: 'online' | 'paper' | null; reasons: SendCheckReason[] } | null> {
  try {
    const response = await fetcher(`/api/contracts/${enc(id)}/send-check${method ? `?method=${method}` : ''}`);
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { sendable?: unknown; method?: unknown; reasons?: unknown } };
    if (typeof body.data?.sendable !== 'boolean' || !Array.isArray(body.data.reasons)) return null;
    // method 缺或不認得時當 null：畫面把它當成和目前選擇不同，保守地過濾
    const checked = body.data.method === 'online' || body.data.method === 'paper' ? body.data.method : null;
    return { sendable: body.data.sendable, method: checked, reasons: body.data.reasons as SendCheckReason[] };
  } catch {
    return null;
  }
}

/** 執業人員的指派（#1282）：整批取代。API 檢查人選與權限，這裡只把原因換成一句話。 */
export async function savePractitioners(id: string, assignments: readonly PractitionerAssignmentInput[], fetcher: typeof fetch = fetch): Promise<Result> {
  const sent = await send(`/api/contracts/${enc(id)}/practitioners`, 'PUT', { assignments }, fetcher);
  if (!sent) return { ok: false, message: '網路連線失敗，執業人員的指派還沒有存下來' };
  if (!sent.response.ok) return { ok: false, message: typeof sent.json.error === 'string' ? sent.json.error : '執業人員的指派儲存失敗，請再試一次' };
  return { ok: true };
}

export type PractitionersResult = { ok: true; payload: PractitionerPayload } | { ok: false; message: string };

/** 候選清單、目前的指派與兼任提示。候選清單只有姓名，不含 Email（API 保證）。 */
export async function fetchPractitioners(id: string, fetcher: typeof fetch = fetch): Promise<PractitionersResult> {
  try {
    const response = await fetcher(`/api/contracts/${enc(id)}/practitioners`);
    const body = (await response.json().catch(() => ({}))) as { data?: PractitionerPayload; error?: string };
    if (!response.ok || !body.data) return { ok: false, message: typeof body.error === 'string' ? body.error : '讀不到執業人員的候選清單' };
    return { ok: true, payload: body.data };
  } catch {
    return { ok: false, message: '網路連線失敗，讀不到執業人員的候選清單' };
  }
}

/** 業者看到的結果。鍵是資料庫函式的結果代碼；not_found 由 route 回 404，不會出現在這裡。少一項時型別檢查失敗。 */
const REMIND_TEXT: Record<Exclude<MandatorFillNoticeOutcome, 'not_found'>, string> = {
  notified: '已通知委託人',
  already_notified: '委託人還沒讀上一則通知，這次不重複通知',
  not_needed: '委託人已經處理完，不用再通知',
  proxy_owner: '委託人是代辦帳號，收不到平台的通知',
};

const REMIND_UNKNOWN = '不確定有沒有通知到委託人，請重新整理頁面後再試';

const isRemindOutcome = (value: unknown): value is keyof typeof REMIND_TEXT => typeof value === 'string' && Object.hasOwn(REMIND_TEXT, value);

/** 再請委託人處理（#1321）：通知委託人填聯絡資料、選電子通知。回給業者看的一句話。不認得的結果當失敗，不說已通知。 */
export async function remindMandator(id: string, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const sent = await send(`/api/contracts/${enc(id)}/mandator-reminder`, 'POST', {}, fetcher);
  if (!sent) return { ok: false, message: '網路連線失敗，還沒有通知委託人' };
  if (!sent.response.ok) return { ok: false, message: typeof sent.json.error === 'string' ? sent.json.error : '通知失敗，請再試一次' };
  const outcome = (sent.json.data as { outcome?: unknown } | undefined)?.outcome;
  return isRemindOutcome(outcome) ? { ok: true, message: REMIND_TEXT[outcome] } : { ok: false, message: REMIND_UNKNOWN };
}
