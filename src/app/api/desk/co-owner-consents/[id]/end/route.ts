import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { endCoOwnerConsentFlow } from '@/lib/ownership/co-owner-desk';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 記錄共有人撤回同意（MIL-227 資料段二甲）。只有平台營運者。
 * body：{ reason, requested_on }。reason 是 lease_consent_withdrawn（撤回出租同意）或 pii_consent_withdrawn（撤回個人資料處理的同意）。
 * requested_on 是當事人通知平台的日期（YYYY-MM-DD），不得晚於今天（臺北時間）。
 * 只有已通過核對的同意書能記錄。簽約前：這份同意書不再計入門檻，較舊的同意書也不補上。
 * 簽約後：已簽的合約不受影響，只記錄，回應的 after_signing 是 true，續約必須重新取得同意書。
 * 回 200 與 { data: { outcome: "ended", after_signing } }。400 表單格式不對。404 不存在。
 * 409 { code: "not_verified" } 同意書不是已通過的狀態，409 { code: "already_ended" } 已經記錄過。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = ((await readJson(request)) ?? {}) as Record<string, unknown>;
  const result = await endCoOwnerConsentFlow(operator.runs, id, body);
  switch (result.status) {
    case 'ended':
      return jsonOk({ data: { outcome: 'ended', after_signing: result.afterSigning } });
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'not_found':
      return jsonError(404, '審核項目不存在');
    case 'not_verified':
      return jsonError(409, '只有已通過核對的同意書能記錄撤回', 'not_verified');
    case 'already_ended':
      return jsonError(409, '這份同意書已經記錄過撤回', 'already_ended');
  }
}
