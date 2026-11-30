import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { decideOwnershipFlow } from '@/lib/ownership';
import { HELD_MESSAGE, OWNERSHIP_CHANGE_UNCONFIRMED_MESSAGE } from '@/lib/ownership/messages';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';
import { resubmitProxyRequestsAfterDecision } from '@/lib/proxy-requests/resubmit-after-decision';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 判定出租權源（MIL-201，ADR-0028 決議 3）。只有平台營運者。
 * body：{ key_match, holder_match, reason, roster, holder_masked? }。兩項比對各自判定，必須是布林值。
 * 兩項都相符時必須帶 roster（MIL-223）：{ printed_on: "YYYY-MM-DD", ownership_type: "sole" | "common" | "joint",
 *   rows: [{ registration_seq?, holder_masked, share_num?, share_den?, is_applicant, registered_on?, cause_occurred_on?, registration_reason?, registration_reason_other? }] }。
 *   列的次序就是顯示順序。申請人剛好一列。登記名義人取自申請人那一列，holder_masked 可以不送；送了必須與那一列相同。
 *   應有部分兩個整數都不填時，分別共有與公同共有推定均等。規則見 src/lib/ownership/roster.ts。
 *   登記日期、原因發生日期、登記原因（MIL-237）每一列都可以不填：registered_on 與 cause_occurred_on 是 YYYY-MM-DD，
 *   registration_reason 是 REGISTRATION_REASONS 之一（買賣、贈與、繼承、分割繼承、拍賣、交換、信託、判決移轉、第一次登記、其他），
 *   registration_reason_other 只有原因是「其他」時才能填，不得含證號。登記日期不得晚於列印日期，原因發生日期不得晚於登記日期。
 *   這三項只記錄，不納入「所有權部是否相同」的判定。屋主只讀得到自己那一列，其他共有人的列與帶過來的對應回 null。
 * 任一項不符時 roster 不收也不看，holder_masked 必填：謄本上已遮罩的登記名義人，含證號的值會被拒絕。
 * 判定人與時間由伺服器記錄，body 不能指定。
 * confirm_ownership_change（布林值，預設 false）：營運者對規則 3（所有權變更）的第二道確認（MIL-225）。
 *   結果是所有權變更而且這個欄位不是 true 時，什麼都不寫，回 409 與 { error, code: 'ownership_change_unconfirmed' }。
 *   前端先用預覽 route 看到 outcome 是 ownership_change 與失效的組織數、進行中的案件數，營運者再按一次確認，帶 true 重送同一份 body。
 *   結果不是所有權變更時，這個欄位不影響任何事。
 * 驗證錯誤回 400 與 { error, field, code?, row_index? }：field 是 roster 時，code 是 roster.ts 的 RosterErrorCode 或 roster_required，
 * row_index 是出錯的列（從 0 起）。
 * 兩項都相符轉已驗證，任一項不符轉驗證失敗。通過或不通過時，登錄的一方收到站內通知。
 * 回 200 與 { data: { outcome } }：verified、failed，或 held（項目停在待處理，節點不變，不通知）。
 * 物件成立（verified）時，決定的交易提交之後，對登錄方的組織立刻補送代辦申請（MIL-261）。補送失敗只記 log，回應不變。
 * 規則 3 確認後，申請人的回應與「同樣輸入、規則 1 自己成立」相同：verified。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  const result = await decideOwnershipFlow(
    operator.runs,
    id,
    {
      keyMatch: body?.key_match,
      holderMatch: body?.holder_match,
      holderMasked: body?.holder_masked,
      reason: body?.reason,
      roster: body?.roster,
    },
    { requireRoster: true, confirmOwnershipChange: body?.confirm_ownership_change === true, onEstablished: resubmitProxyRequestsAfterDecision },
  );
  switch (result.status) {
    case 'recorded':
      return jsonOk({ data: { outcome: result.outcome } });
    case 'held':
      return jsonOk({ data: { outcome: 'held', message: HELD_MESSAGE } });
    case 'unconfirmed':
      return jsonError(409, OWNERSHIP_CHANGE_UNCONFIRMED_MESSAGE, 'ownership_change_unconfirmed');
    case 'invalid':
      return jsonError(400, result.message, {
        extra: {
          field: result.field,
          ...(result.code ? { code: result.code } : {}),
          ...(result.rowIndex !== undefined ? { row_index: result.rowIndex } : {}),
        },
      });
    case 'not_found':
      return jsonError(404, '審核項目不存在');
    case 'already_resolved':
      return jsonError(409, '這個項目已經判定過');
  }
}
