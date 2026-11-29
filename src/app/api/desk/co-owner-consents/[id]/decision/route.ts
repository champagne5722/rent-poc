import { jsonError, jsonOk } from '@/lib/http';
import { CHECK_FAILED_MESSAGES, RECHECK_MESSAGES } from '@/lib/co-owner-consent/review';
import { readJson } from '@/lib/org-route';
import { decideCoOwnerConsentFlow } from '@/lib/ownership/co-owner-desk';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 核對共有人同意書：通過或退回（MIL-227 資料段二甲）。只有平台營運者。判定人與時間由伺服器記錄，body 不能指定。
 * body：
 *   { verdict: "reject", reject_reason }
 *     reject_reason 是固定選項：not_platform_template、missing_lease_signature、missing_pii_signature、contains_id_number_or_copy、
 *     address_mismatch、covered_rows_mismatch、unreadable、management_no_lease_grant。不收自由文字。退回不收其他欄位。
 *   { verdict: "verify", template_version, is_template, sign_lease, sign_pii, no_id_number, grants_lease?, period_start?, period_end?, scope_note? }
 *     consent_letter 通過：template_version（目前只有 v1）必填，is_template、sign_lease、sign_pii、no_id_number 四項必須都是 true。
 *     management_agreement 通過：grants_lease（明文授權簽約人出租這個租賃單位）與 no_id_number 必須都是 true。
 *     period_start、period_end 是文件寫的期間（YYYY-MM-DD，沒寫就不填）。結束日已過的同意不計入門檻。
 *     scope_note：文件寫了更長的範圍或期間時照文件記錄，200 字以內，不得含身分證字號的格式。
 * 通過時資料庫自己重驗：合約仍是草稿、簽約的組織是已核對的所有權人、涵蓋的每一列都對得到最新所有權部、不含簽約人自己那一列。
 * 回 200 與 { data: { outcome: "verified" | "rejected" } }。
 * 400 { error, field } 表單格式不對。422 { error, code: "checks_failed", detail } 通過的條件沒滿足。
 * 422 { error, code: "recheck_failed", problem } 重驗不過，改用退回。404 項目或同意書不存在（含沒有審核項目的同意書）。409 已經判定過。
 */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const body = ((await readJson(request)) ?? {}) as Record<string, unknown>;
  const result = await decideCoOwnerConsentFlow(operator.runs, id, body);
  switch (result.status) {
    case 'verified':
    case 'rejected':
      return jsonOk({ data: { outcome: result.status } });
    case 'invalid':
      return jsonError(400, result.message, { extra: { field: result.field } });
    case 'checks_failed':
      return jsonError(422, CHECK_FAILED_MESSAGES[result.detail] ?? '通過的條件沒有滿足', { extra: { code: 'checks_failed', detail: result.detail } });
    case 'recheck_failed':
      return jsonError(422, RECHECK_MESSAGES[result.problem] ?? '重驗沒有通過', { extra: { code: 'recheck_failed', problem: result.problem } });
    case 'not_found':
      return jsonError(404, '審核項目不存在');
    case 'already_resolved':
      return jsonError(409, '這份同意書已經判定過');
  }
}
