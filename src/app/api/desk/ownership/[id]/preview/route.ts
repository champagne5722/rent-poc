import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { previewOwnershipFlow } from '@/lib/ownership';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 預覽按下通過會得到的結果（MIL-225）。只有平台營運者。不寫任何表，不進登錄方的組織。
 * body 與 POST /api/desk/ownership/[id]/decision 相同，只是不收 reason：{ key_match, holder_match, roster, holder_masked? }。
 * 驗證規則與判定相同：兩項都相符時必須帶 roster，任一項不符時 holder_masked 必填。驗證錯誤回 400 與 { error, field, code?, row_index? }。
 * 回 200 與 { data: { outcome, lapsing_org_count?, active_case_count? } }，outcome 是下列之一：
 *   establish          物件成立（規則 1）。
 *   join               加入為共有人，申請併入既有的物件（規則 2）。
 *   ownership_change   新謄本比較新而且不同，每一列都分辨得出來（規則 3）。按下通過會換成新的所有權部，需要第二道確認。
 *                      這時多回兩個數字：lapsing_org_count（會失效的組織數）與 active_case_count（這些組織進行中的案件總數）。
 *                      只有總數，沒有任何組織、案件或節點的 ID 與名稱。
 *   conflict           開個案，由營運者決定（規則 4）。規則 3 無法分辨的情況也是 conflict，不顯示數字。
 *   held               項目已有未決的個案。
 *   failed             兩項比對有一項不符，節點轉驗證失敗。
 * 結果只代表現在。按下通過時資料庫在鎖內重算，以那一次為準。
 * 項目不存在回 404，已經結案回 409。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  const result = await previewOwnershipFlow(operator.runs, id, {
    keyMatch: body?.key_match,
    holderMatch: body?.holder_match,
    holderMasked: body?.holder_masked,
    roster: body?.roster,
  });
  switch (result.status) {
    case 'ok':
      return jsonOk({
        data: {
          outcome: result.preview.outcome,
          ...(result.preview.lapsing_org_count !== undefined ? { lapsing_org_count: result.preview.lapsing_org_count } : {}),
          ...(result.preview.active_case_count !== undefined ? { active_case_count: result.preview.active_case_count } : {}),
        },
      });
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
