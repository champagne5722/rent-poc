import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { decideRekeyFlow } from '@/lib/ownership';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 核准或駁回已成立物件的修正建號（MIL-219，項目種類 anchor_rekey）。只有平台營運者。
 * 只處理修正建號項目：出租權源項目與衝突個案各有自己的 route，這個 route 對它們回 404，不改它們的任何東西。
 * body：
 *   核准 { verdict: "approve", key_match: true, holder_match: true }
 *     key_match：新謄本的建號就是申請的新建號。holder_match：新謄本的登記名義人與已核對的遮罩登記名義人相同。兩項必須都是 true。
 *   駁回 { verdict: "reject", reason }
 *     reason：給申請人看的原因，1 到 200 字，單行，不得含證號。原因會原文顯示給申請人，不得寫別人的資料，
 *     也不得說明新建號為什麼不能用。新建號已有人持有（key_in_use）或物件有開啟中的衝突個案（conflict_open）時，
 *     系統會改用預設文字 REKEY_REJECT_DEFAULT_REASON，不採用輸入的原因（資料庫函式強制，避免洩漏另一方的存在）。其他情況照輸入的原因。
 * 判定人與時間由伺服器記錄，body 不能指定。
 * 回 200 與 { data: { outcome } }：approved（建號已改）、rejected、unchanged（申請的建號與現在相同，什麼都沒改）。
 * 回 409：
 *   code blocked：核准被擋下，項目不動，營運者只能駁回。reason 是原因碼（見 AnchorRekeyBlocker），error 是說明。
 *   code checks_failed：兩項比對有一項不是 true，field 指出哪一項。
 *   code already_resolved：已決定過。
 * 回 400（欄位有誤，field 指出哪一欄）。回 404（項目不存在或不是修正建號項目）。
 * 核准或駁回時，申請組織收到站內通知，駁回的通知含原因。其他組織不收到任何東西，也不寫任何事件。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  const result = await decideRekeyFlow(operator.runs, id, {
    verdict: body?.verdict,
    keyMatch: body?.key_match,
    holderMatch: body?.holder_match,
    reason: body?.reason,
  });
  switch (result.status) {
    case 'approved':
      return jsonOk({ data: { outcome: 'approved' } });
    case 'rejected':
      return jsonOk({ data: { outcome: 'rejected' } });
    case 'unchanged':
      return jsonOk({ data: { outcome: 'unchanged' } });
    case 'blocked':
      return jsonError(409, result.message, { extra: { code: 'blocked', reason: result.reason } });
    case 'checks_failed':
      return jsonError(409, '兩項比對都必須相符才能核准，不符時請駁回', { extra: { code: 'checks_failed', field: result.field } });
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'not_found':
      return jsonError(404, '審核項目不存在');
    case 'already_resolved':
      return jsonError(409, '這個項目已經決定過', 'already_resolved');
  }
}
