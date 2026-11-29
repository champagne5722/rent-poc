import { requestContext } from '../current-request-context';
import { isUlid } from '../pg/ulid';
import { previewCoOwnerConsentFlow, taipeiToday, type CoOwnerPreview, type CoOwnerReviewHeader } from './co-owner-desk';
import { operatorRuns } from './operator';

// 審核台共有人同意書項目詳情的資料載入（MIL-227 畫面段甲）。詳情頁在 server component 呼叫它，client component 只管畫面與操作。
// 讀的資料與 GET /api/desk/co-owner-consents/[id] 相同。

export type CoOwnerConsentReviewLoad =
  // today：今天的日期（臺北時間，YYYY-MM-DD）。撤回同意的請求日期不得晚於今天，表單用它限制日期欄
  | { kind: 'ok'; header: CoOwnerReviewHeader; preview: CoOwnerPreview; today: string }
  // 格式錯誤的 ID 與不存在的項目，對外同一個畫面
  | { kind: 'not_found' }
  // 不是平台營運者身分
  | { kind: 'forbidden' };

/**
 * 載入一個共有人同意書審核項目。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 requireOwnershipOperator，才能把拒絕轉成 401、403 的回應。
 */
export async function loadCoOwnerConsentReview(id: string): Promise<CoOwnerConsentReviewLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'operator') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  const result = await previewCoOwnerConsentFlow(operatorRuns(rc), id);
  if (result.status !== 'ok') return { kind: 'not_found' };
  return { kind: 'ok', header: result.header, preview: result.preview, today: taipeiToday(new Date()) };
}
