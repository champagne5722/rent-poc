import { jsonError } from '../http';
import type { SigningEvent, SigningProviderId } from '../signing-module/provider';
import type { AnswerResult } from './public';
import {
  PAPER_BAD_ANSWER_MESSAGE,
  PAPER_LINK_INVALID_MESSAGE,
  PAPER_NOTICE_STALE_MESSAGE,
  PAPER_NOTICE_VERSION,
  PAPER_STATEMENT_STALE_MESSAGE,
  PAPER_STATEMENT_VERSION,
} from './texts';

// 公開確認入口的 route 共用部分（MIL-248）。

/** 公開回應的標頭。碼在網址裡，所以不快取、不送 Referer、不讓搜尋引擎收錄。 */
export const PUBLIC_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

/**
 * 所有無效連結的回應：格式錯誤、查無此碼、已過期、已作廢、已有結果、任務已結束。
 * 狀態碼、本文與標頭必須逐位元相同，呼叫者分不出是哪一種。
 */
export const invalidLink = () => jsonError(404, PAPER_LINK_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });

export const badAnswer = (message: string = PAPER_BAD_ANSWER_MESSAGE, code?: string) =>
  jsonError(code ? 409 : 400, message, { headers: PUBLIC_HEADERS, extra: code ? { code } : undefined });

const MAX_BODY_CHARS = 2048;
const MAX_REASON_CHARS = 200;

export type ParsedAnswer =
  | { ok: true; noticeVersion: string; statementVersion?: string; reason?: string }
  | { ok: false; response: Response };

/**
 * 解析確認或否認的請求本文。這一層的錯誤（400、409）只取決於請求本文，與碼是否有效無關，
 * 所以不會讓呼叫者藉此分辨碼的狀態。
 * 確認：{ noticeVersion, statementVersion }，兩個版本必須是目前的版本。
 * 否認：{ noticeVersion, reason? }，reason 是 200 字內的字串。
 */
export async function parseAnswerBody(request: Request, answer: 'confirmed' | 'declined'): Promise<ParsedAnswer> {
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
  if (typeof body.noticeVersion !== 'string') return { ok: false, response: badAnswer() };
  if (body.noticeVersion !== PAPER_NOTICE_VERSION) {
    return { ok: false, response: badAnswer(PAPER_NOTICE_STALE_MESSAGE, 'notice_stale') };
  }
  if (answer === 'confirmed') {
    if (typeof body.statementVersion !== 'string') return { ok: false, response: badAnswer() };
    if (body.statementVersion !== PAPER_STATEMENT_VERSION) {
      return { ok: false, response: badAnswer(PAPER_STATEMENT_STALE_MESSAGE, 'statement_stale') };
    }
    return { ok: true, noticeVersion: body.noticeVersion, statementVersion: body.statementVersion };
  }
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string' || body.reason.length > MAX_REASON_CHARS) return { ok: false, response: badAnswer() };
    const reason = body.reason.trim();
    return { ok: true, noticeVersion: body.noticeVersion, reason: reason === '' ? undefined : reason };
  }
  return { ok: true, noticeVersion: body.noticeVersion };
}

export type PaperEventIngest = (input: {
  provider: SigningProviderId;
  taskRef: string;
  event: SigningEvent;
  dedupKey: string;
}) => Promise<unknown>;

/** 否認事件的固定原因。對方填的原因只存在確認紀錄，不進簽署模組與合約歷程。 */
export const PAPER_DECLINE_EVENT_REASON = '對方在確認連結否認';

/**
 * 提交之後，把事件送給簽署模組。冪等：去重鍵是確認紀錄的編號加動作，同一個事件簽署模組只處理一次。
 * 還在等別的對方確認時（eventType 是 null）不送任何事件。逾期不視為確認，也不送任何事件。
 */
export async function dispatchPaperEvent(ingest: PaperEventIngest, result: AnswerResult): Promise<void> {
  if (result.eventType === null || result.eventKey === null) return;
  await ingest({
    provider: 'paper',
    taskRef: result.taskRef,
    event: {
      type: result.eventType,
      occurredAt: result.occurredAt.toISOString(),
      ...(result.eventType === 'declined' ? { reason: PAPER_DECLINE_EVENT_REASON } : {}),
    },
    dedupKey: result.eventKey,
  });
}
