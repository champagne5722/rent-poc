import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { decideConflictFlow } from '@/lib/ownership/conflict';
import { CONFLICT_BLOCK_MESSAGES, CONFLICT_UNCONFIRMED_MESSAGE } from '@/lib/ownership/messages';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';
import { resubmitProxyRequestsAfterDecision } from '@/lib/proxy-requests/resubmit-after-decision';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 決定兩方都通過核對的衝突（MIL-208，ADR-0028 決議 4，ADR-0025 決議 11，MIL-225 資料段三）。只有平台營運者。[id] 是後來的一方的審核項目編號。
 * body：{ decision, reason, basis?, confirm_ownership_change? }。decision 是三種之一：
 * - later_prevails：後來的成立。必須帶 confirm_ownership_change: true（第二道確認），沒帶時什麼都不寫，回 409 與 code ownership_change_unconfirmed。
 *   誰失效取決於個案為什麼開（open_reason，見 GET .../conflict）：兩人主張同一列時，只有那一列有活的對應的節點失效，申請人取得那一列；
 *   申請人的謄本比較新而且內容不同時，申請人的謄本成為新的所有權部，找不到對應的節點失效；舊個案只讓先前唯一的節點失效。
 *   失效的一方收到固定文字的通知（每個節點一則）。先前一方既有的案件與合約不自動取消。
 * - later_rejected：後來的不成立。basis 必填（key_mismatch、holder_mismatch、both_mismatch），走既有的驗證失敗訊息。草稿不套用。
 * - coexist：加入為共有人。申請人的謄本與平台已有的所有權部內容相同時，申請人取得他那一列的對應。
 * reason 是 500 字以內的理由。決定人與時間由伺服器記錄，body 不能指定。confirm_ownership_change 只有後來的成立用到，其他決定帶了也沒有影響。
 * 回 200 與 { data: { decision, affected_case_count, lapsed_count } }。兩個數字只有後來的成立有值：失效的組織進行中的案件總數，與失效的節點數。其餘是 0。
 * 項目沒有個案回 404，已決定回 409，資料庫拒絕（個案或節點的狀態已變）回 409，欄位不合格回 400 與 { field }。
 * 決定現在不能做時回 409 與 { error, code }，什麼都不寫，code 是下列之一（只回給平台營運者）：
 *   ownership_change_unconfirmed  後來的成立沒帶 confirm_ownership_change。
 *   draft_older_than_roster       申請人的謄本列印日期不比平台已有的新，後來的成立與並存都不行。
 *   coexist_roster_mismatch       並存時，申請人的謄本與既有的所有權部內容不同，或他那一列對不起來、已有人。
 *   conflict_needs_reopen         個案開啟之後情況已變，或舊個案的鍵上有兩個以上別的組織的節點。請改選後來的不成立。
 * 後來的成立與並存時，決定的交易提交之後，對後來的一方的組織立刻補送代辦申請（MIL-261）。補送失敗只記 log，回應不變。
 * 決定前可以先用 POST .../conflict-preview 看這個決定能不能做、會失效幾個節點。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '衝突個案不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  const result = await decideConflictFlow(
    operator.runs,
    id,
    { decision: body?.decision, reason: body?.reason, basis: body?.basis },
    { confirmOwnershipChange: body?.confirm_ownership_change === true, onEstablished: resubmitProxyRequestsAfterDecision },
  );
  switch (result.status) {
    case 'decided':
      return jsonOk({ data: { decision: result.decision, affected_case_count: result.affectedCaseCount, lapsed_count: result.lapsedCount } });
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'not_found':
      return jsonError(404, '衝突個案不存在');
    case 'already_decided':
      return jsonError(409, '這個衝突已經決定過');
    case 'unconfirmed':
      return jsonError(409, CONFLICT_UNCONFIRMED_MESSAGE, 'ownership_change_unconfirmed');
    case 'blocked':
      return jsonError(409, CONFLICT_BLOCK_MESSAGES[result.code], result.code);
    case 'rejected':
      return jsonError(409, result.message);
  }
}
