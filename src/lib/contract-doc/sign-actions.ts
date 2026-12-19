import { copySignLink, SIGN_LINK_TEXT, type SignLinkClipboard, type SignLinkFetch, type SignLinkOutcome } from '../sign-link/copy-sign-link';

// 文件頁「重寄簽署通知」與「取得簽署連結」的行為（#944，規格 #989）。沒有 React、沒有 antd，畫面元件只管呈現。
// 取得簽署連結的按鈕文字、回饋文字與複製函式是 #979 的共用模組（../sign-link/copy-sign-link），這裡不另寫一份；
// 這裡只加重寄的文字，以及兩個動作共同的失敗處理：畫面不判斷環境，伺服器回的原因原文顯示，指出下一步。

export const RESEND_TEXT = {
  button: '重寄簽署通知',
  /** 確認視窗：寫明收件人，信寄出後無法收回。 */
  dialogTitle: '重寄簽署通知',
  dialogBody: (name: string, email: string) => `將重寄給${name}（${email}）。信寄出後無法收回。`,
  confirm: '重寄',
  cancel: '取消',
  busy: '處理中…',
  done: (name: string, email: string) => `已重寄簽署通知給${name}（${email}）`,
  /** 重寄失敗：原因原文，加上備案。「取得簽署連結」本來就是通知信的備案，所以對所有重寄失敗都成立。 */
  failed: (reason: string, name: string) =>
    `重寄簽署通知失敗：${reason || SIGN_LINK_TEXT.fallbackReason}。可改按「${SIGN_LINK_TEXT.button(name)}」，把連結轉交${name}。`,
} as const;

export type FetchLike = (input: string, init?: { method: string }) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

interface ApiResult<T> {
  ok: boolean;
  status: number | null;
  data?: T;
  /** 伺服器回的原因原文。沒有時是空字串。 */
  reason: string;
}

async function call<T>(f: FetchLike, url: string, method: string): Promise<ApiResult<T>> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await f(url, { method });
  } catch {
    return { ok: false, status: null, reason: '' };
  }
  const body = (await res.json().catch(() => null)) as { data?: T; error?: unknown } | null;
  if (!res.ok) return { ok: false, status: res.status, reason: typeof body?.error === 'string' ? body.error : '' };
  return body?.data ? { ok: true, status: res.status, data: body.data, reason: '' } : { ok: false, status: res.status, reason: '' };
}

const base = (contractId: string) => `/api/contracts/${encodeURIComponent(contractId)}`;

export type ResendOutcome =
  | { kind: 'resent'; message: string; name: string; email: string; reload: boolean }
  | { kind: 'failed'; message: string; reload: boolean };

/** 簽署人在頁面載入後已經改變：伺服器說沒有待簽方或處理中（409），或回應的收件人和畫面上的不同。 */
const CONFLICT = 409;

/** 已經過使用者在確認視窗按「重寄」之後才呼叫。 */
export async function resendNotice(contractId: string, signer: { name: string; email: string }, f: FetchLike): Promise<ResendOutcome> {
  const r = await call<{ resent_to: string; name: string; role: string }>(f, `${base(contractId)}/resend`, 'POST');
  if (!r.ok || !r.data) return { kind: 'failed', message: RESEND_TEXT.failed(r.reason, signer.name), reload: r.status === CONFLICT };
  // 收件人用回應的姓名與 email（簽署人可能已換人）
  const { name, resent_to: email } = r.data;
  return { kind: 'resent', message: RESEND_TEXT.done(name, email), name, email, reload: name !== signer.name || email !== signer.email };
}

/** 取得簽署連結：查連結的函式（給 copySignLink）加上查完後記下的狀態碼，409 時畫面要重新載入。 */
export function createSignLinkLookup(contractId: string, f: FetchLike): { fetchLink: SignLinkFetch; status: () => number | null } {
  let status: number | null = null;
  const fetchLink: SignLinkFetch = async () => {
    const r = await call<{ name: string; sign_link: string }>(f, `${base(contractId)}/sign-link`, 'GET');
    status = r.status;
    if (!r.ok || !r.data) return { ok: false, message: r.reason };
    return { ok: true, data: { name: r.data.name, signLink: r.data.sign_link } };
  };
  return { fetchLink, status: () => status };
}

export interface SignLinkResult {
  outcome: SignLinkOutcome;
  reload: boolean;
}

/**
 * 必須在點擊事件裡同步呼叫（共用模組的 Safari 規則）：這個函式在第一個 await 之前就呼叫 copySignLink。
 * 回饋的姓名取自 API 回應；和按鈕上的姓名不同代表簽署人已換人，頁面要重新載入。
 */
export async function getSignLink(contractId: string, pageSignerName: string, f: FetchLike, clipboard?: SignLinkClipboard): Promise<SignLinkResult> {
  const lookup = createSignLinkLookup(contractId, f);
  const outcome = await copySignLink(lookup.fetchLink, clipboard);
  const changed = outcome.kind !== 'fetch_failed' && outcome.name !== pageSignerName;
  return { outcome, reload: changed || lookup.status() === CONFLICT };
}
