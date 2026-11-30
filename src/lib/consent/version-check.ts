import { jsonError } from '../http';
import { NOTICE_CATALOG, currentNotice, type NoticeType } from './notices';

// 同意的請求必須帶使用者讀到的告知版本（MIL-262，個資法第 7 條第 4 項）。
// 同意紀錄記的版本必須等於對方讀到的文字的版本，所以伺服端不能用「寫入當下的最新版」代替。
// 請求的版本不是現行版時，回 409 notice_stale，而且什麼都不寫。畫面收到後重新載入告知。

/** 版本過期的機器可讀 code。畫面用它判斷要重新載入告知。 */
export const NOTICE_STALE_CODE = 'notice_stale';

/** 版本過期的預設訊息，與代辦確認頁相同。 */
export const NOTICE_STALE_MESSAGE = '個資告知已更新，請重新整理頁面並閱讀後再回答';

export interface NoticeStaleOptions {
  /** 預設 notice_stale。代辦確認頁一個請求有兩份告知，用各自的 code。 */
  code?: string;
  message?: string;
  /** 有給時，本文的欄位順序與代辦確認頁相同（{ code, error }），並帶這些標頭。 */
  headers?: HeadersInit;
}

/** 這份告知的現行版本。畫面與測試取「使用者讀到的版本」時用，route 不用它代替請求帶的版本。 */
export const currentNoticeVersion = (type: NoticeType): number => currentNotice(NOTICE_CATALOG, type).version;

export type NoticeVersionMatch = { ok: true; version: number } | { ok: false };

/** 請求帶的版本是不是這份告知的現行版。不帶、不是整數、不是現行版都回 { ok: false }。 */
export function matchCurrentVersion(type: NoticeType, submitted: unknown): NoticeVersionMatch {
  if (typeof submitted !== 'number' || !Number.isInteger(submitted)) return { ok: false };
  return submitted === currentNotice(NOTICE_CATALOG, type).version ? { ok: true, version: submitted } : { ok: false };
}

/** 409 notice_stale 的回應。 */
export function noticeStaleResponse(options: NoticeStaleOptions = {}): Response {
  const code = options.code ?? NOTICE_STALE_CODE;
  const message = options.message ?? NOTICE_STALE_MESSAGE;
  if (options.headers) return jsonError(409, message, { headers: options.headers, extra: { code } });
  return jsonError(409, message, code);
}

/** route 的一行用法：版本符合回 { ok: true, version }，不符回 { ok: false, response }。 */
export function checkNoticeVersion(
  type: NoticeType,
  submitted: unknown,
  options: NoticeStaleOptions = {},
): { ok: true; version: number } | { ok: false; response: Response } {
  const match = matchCurrentVersion(type, submitted);
  return match.ok ? match : { ok: false, response: noticeStaleResponse(options) };
}
