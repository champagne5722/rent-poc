// 「申請送出者資料告知」的 API 呼叫與結果判讀（#1538）。舊的後台區塊（PrincipalNoticeBlock）與屋主連結頁的官方版畫面共用。
// 沒有畫面元件：提示與按鈕由各自的畫面處理。

import { NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from '../labels/consent-notice-labels';
import { noticeFailureText, NOTICE_SAVE_FAILED_TEXT, parseNoticeResponse, type NoticeDecision, type PrincipalNoticeState } from './principal-notice';

const endpointOf = (requestId: string) => `/api/mandate-requests/${encodeURIComponent(requestId)}/principal-notice`;

/** 讀告知的現行版本與這個人的答案。讀不到或形狀不對回 null。 */
export async function loadNotice(requestId: string): Promise<PrincipalNoticeState | null> {
  try {
    const res = await fetch(endpointOf(requestId));
    return res.ok ? parseNoticeResponse(await res.json().catch(() => null)) : null;
  } catch (error) {
    console.error('讀取告知失敗', error);
    return null;
  }
}

export type DecideOutcome =
  | { kind: 'ok'; state: PrincipalNoticeState }
  /** 告知已更新：重新讀告知、清掉本頁的答案，再顯示固定文字。不自動重送。 */
  | { kind: 'stale'; message: string }
  | { kind: 'failed'; message: string };

/** 送出的版本是畫面顯示的那份告知的版本（MIL-262）。沒有版本時不送，回 null。 */
export async function decideNotice(requestId: string, decision: NoticeDecision, version: unknown): Promise<DecideOutcome | null> {
  if (!hasNoticeVersion(version)) return null;
  try {
    const res = await fetch(endpointOf(requestId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, version }) });
    const json: unknown = await res.json().catch(() => ({}));
    if (isNoticeStale(res.status, json)) return { kind: 'stale', message: NOTICE_STALE_TEXT };
    const parsed = res.ok ? parseNoticeResponse(json) : null;
    if (!parsed) return { kind: 'failed', message: noticeFailureText((json as { error?: string }).error) };
    return { kind: 'ok', state: parsed };
  } catch (error) {
    console.error('告知表態失敗', error);
    return { kind: 'failed', message: NOTICE_SAVE_FAILED_TEXT };
  }
}
