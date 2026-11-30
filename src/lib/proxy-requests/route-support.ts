import { checkNoticeVersion, currentNotice, NOTICE_CATALOG } from '../consent';
import { jsonError } from '../http';
import { parseMandatorContact, type MandatorContact } from '../mandator-contact-rules';
import {
  PROXY_BAD_ANSWER_MESSAGE,
  PROXY_LINK_INVALID_MESSAGE,
  PROXY_NOTICE_STALE_MESSAGE,
  PROXY_NOTICE_VERSION,
  PROXY_PRINCIPAL_NOTICE_STALE_MESSAGE,
  PROXY_STATEMENT_STALE_MESSAGE,
  PROXY_STATEMENT_VERSION,
  PROXY_TRANSCRIPT_NOTICE_STALE_MESSAGE,
} from './texts';

// 代辦申請公開入口的 route 共用部分（MIL-258）。

/** 公開回應的標頭。碼在網址裡，所以不快取、不送 Referer、不讓搜尋引擎收錄。請求的憑證模式不依賴 cookie。 */
export const PUBLIC_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

/**
 * 所有無效連結的回應：格式錯誤、查無此碼、已過期、已作廢、已確認（已用過）、已否認、碼屬於一般申請。
 * 狀態碼、本文與標頭必須逐位元相同，呼叫者分不出是哪一種。
 */
export const invalidLink = () => jsonError(404, PROXY_LINK_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });

export const badAnswer = (message: string = PROXY_BAD_ANSWER_MESSAGE, code?: string) =>
  jsonError(code ? 409 : 400, message, { headers: PUBLIC_HEADERS, extra: code ? { code } : undefined });

const MAX_BODY_CHARS = 4096;

/** 確認頁另外顯示的兩份既有告知。屋主確認時必須帶上讀過的版本，伺服端核對是現行版本。 */
export const TRANSCRIPT_NOTICE_TYPE = 'transcript_id_pii';
export const PRINCIPAL_NOTICE_TYPE = 'request_principal_sharing';
export const currentTranscriptNoticeVersion = () => currentNotice(NOTICE_CATALOG, TRANSCRIPT_NOTICE_TYPE).version;
export const currentPrincipalNoticeVersion = () => currentNotice(NOTICE_CATALOG, PRINCIPAL_NOTICE_TYPE).version;

export type ParsedConfirmBody =
  | {
      ok: true;
      noticeVersion: string;
      statementVersion: string;
      transcriptNoticeVersion: number;
      principalNoticeVersion: number;
      /** 屋主填的戶籍地址、通訊地址與聯絡電話（MIL-265）。沒帶時是 null：委託管理申請由確認的交易擋下，其他種類不蒐集。 */
      mandatorContact: MandatorContact | null;
    }
  | { ok: false; response: Response };

/**
 * 解析確認的請求本文：{ noticeVersion, statementVersion, transcriptNoticeVersion, principalNoticeVersion, mandatorContact }，四個版本必須是目前的版本。
 * mandatorContact 是屋主自己填的戶籍地址、通訊地址與聯絡電話（MIL-265）。有帶時三個都必填，規則與委託人本人登入填寫相同（mandator-contact-rules.ts），
 * 不合格回 400。版本檢查在前，所以版本過期的請求仍然先回 409。
 * 有沒有帶由確認的交易依申請種類判斷：委託管理申請沒帶回 400，其他種類不蒐集，帶了也丟掉。這一層不查碼，所以不知道種類。
 * 前兩個是代辦告知與確認文字（字串），後兩個是確認頁另外顯示的兩份既有告知（整數）。版本過期回 409，code 各自不同。
 * 這一層的錯誤（400、409）只取決於請求本文，與碼是否有效無關，所以不會讓呼叫者藉此分辨碼的狀態。
 */
export async function parseConfirmBody(request: Request): Promise<ParsedConfirmBody> {
  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return { ok: false, response: badAnswer() };
    raw = JSON.parse(text);
  } catch {
    return { ok: false, response: badAnswer() };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, response: badAnswer() };
  const body = raw as Record<string, unknown>;
  if (
    typeof body.noticeVersion !== 'string' ||
    typeof body.statementVersion !== 'string' ||
    !Number.isInteger(body.transcriptNoticeVersion) ||
    !Number.isInteger(body.principalNoticeVersion)
  ) {
    return { ok: false, response: badAnswer() };
  }
  if (body.noticeVersion !== PROXY_NOTICE_VERSION) return { ok: false, response: badAnswer(PROXY_NOTICE_STALE_MESSAGE, 'notice_stale') };
  if (body.statementVersion !== PROXY_STATEMENT_VERSION) {
    return { ok: false, response: badAnswer(PROXY_STATEMENT_STALE_MESSAGE, 'statement_stale') };
  }
  // 兩份既有告知的版本核對與 409 回應用共用函式（MIL-262），code 與訊息維持代辦頁原本的
  const transcript = checkNoticeVersion(TRANSCRIPT_NOTICE_TYPE, body.transcriptNoticeVersion, {
    code: 'transcript_notice_stale',
    message: PROXY_TRANSCRIPT_NOTICE_STALE_MESSAGE,
    headers: PUBLIC_HEADERS,
  });
  if (!transcript.ok) return transcript;
  const principal = checkNoticeVersion(PRINCIPAL_NOTICE_TYPE, body.principalNoticeVersion, {
    code: 'principal_notice_stale',
    message: PROXY_PRINCIPAL_NOTICE_STALE_MESSAGE,
    headers: PUBLIC_HEADERS,
  });
  if (!principal.ok) return principal;
  const contact = body.mandatorContact === undefined || body.mandatorContact === null ? null : parseMandatorContact(body.mandatorContact);
  if (contact && !contact.ok) return { ok: false, response: badAnswer(contact.message) };
  return {
    ok: true,
    mandatorContact: contact ? contact.value : null,
    noticeVersion: body.noticeVersion,
    statementVersion: body.statementVersion,
    transcriptNoticeVersion: transcript.version,
    principalNoticeVersion: principal.version,
  };
}
