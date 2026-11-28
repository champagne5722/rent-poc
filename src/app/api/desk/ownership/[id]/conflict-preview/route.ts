import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { previewConflictFlow } from '@/lib/ownership/conflict';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 預覽一種決定會做什麼（MIL-225 資料段三）。只有平台營運者。不寫任何表與鏈，不進登錄方的組織。[id] 是後來的一方的審核項目編號。
 * body：{ decision }，三種決定之一（later_prevails、later_rejected、coexist）。
 * 回 200 與 { data: OwnershipConflictDecisionPreview }：
 *   status               open 或 decided。decided 時其他欄位沒有意義。
 *   allowed              這個決定現在能不能做。
 *   block_code           不能做時是 draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen 之一（與決定 route 的 409 code 相同），否則 null。
 *   branch               資料動作的種類：reject、legacy、same_row、change、coexist_link、coexist_legacy。
 *   needs_confirmation   後來的成立必須在決定時帶 confirm_ownership_change: true。
 *   lapsing_org_count    會失效的節點數。
 *   active_case_count    這些組織進行中的案件總數。
 * 只有總數，沒有任何組織、案件或節點的 ID 與名稱。結果只代表現在，決定時資料庫在鎖內重算，以那一次為準。
 * 項目沒有個案回 404，decision 不合格回 400 與 { field }。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '衝突個案不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = (await readJson(request)) as Record<string, unknown> | null;
  const result = await previewConflictFlow(operator.runs, id, { decision: body?.decision });
  switch (result.status) {
    case 'ok': {
      const p = result.preview;
      return jsonOk({
        data: {
          decision: p.decision,
          status: p.status,
          allowed: p.allowed,
          block_code: p.blockCode,
          branch: p.branch,
          needs_confirmation: p.needsConfirmation,
          lapsing_org_count: p.lapsingOrgCount,
          active_case_count: p.activeCaseCount,
        },
      });
    }
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'not_found':
      return jsonError(404, '衝突個案不存在');
  }
}
