import { listCaseSummaries } from '../case-store';
import { rightsScopeOf, type UnitMarkRow } from '../management-platform';
import type { OrgTx } from '../pg/with-tx';
import type { PracticeRequestCase, PracticeRequestPrincipal, PracticeRequestUnitMark } from '../types';
import { readRequestPrincipal } from './link-repository';

// 業者申請詳情要載入的資料（MIL-210 畫面段）。在業者組織的成員脈絡內呼叫，頁面的 server component 用。
// 三個函式都只讀業者自己的組織與業者自己的申請，不新增跨組織的讀取：
// - 案件：org.cases 的 RLS，再加主辦組織與來源申請的條件。
// - 建號與權利範圍：registry.request_unit_marks，只回委託人自己的應有部分，不回其他共有人。
// - 委託人：registry.request_principal，零列是「讀不到」。

/** 申請已接受或已完成，才有委託人、建號與權利範圍可讀。 */
export function requestHasPrincipalData(status: string): boolean {
  return status === 'accepted' || status === 'completed';
}

/** 這份申請現在有哪些案件：業者組織自己主辦、來源是這份申請的案件。 */
export async function loadRequestCases(tx: OrgTx, requestId: string): Promise<PracticeRequestCase[]> {
  const rows = await listCaseSummaries(tx, { sourceRequestId: requestId });
  return rows.map((row) => ({ id: row.id, case_kind: row.caseKind, state: row.state, property_id: row.propertyId }));
}

/** 每個租賃單位的建號與委託人的權利範圍。申請無效時是空陣列。 */
export async function loadRequestUnitMarks(tx: OrgTx, requestId: string): Promise<PracticeRequestUnitMark[]> {
  const { rows } = await tx.query<UnitMarkRow>(
    'SELECT rental_unit_id, building_no, rights_kind, share_num::text AS share_num, share_den::text AS share_den FROM registry.request_unit_marks($1)',
    [requestId],
  );
  return rows.map((row) => ({ rental_unit_id: row.rental_unit_id, building_no: row.building_no, rights: rightsScopeOf(row) ?? null }));
}

/** 申請接受時指派的管理人員的證書字號。申請無效、沒有指派時是 null。 */
export async function loadRequestManagerCertificate(tx: OrgTx, requestId: string): Promise<string | null> {
  const { rows } = await tx.query<{ certificate_no: string }>('SELECT certificate_no FROM registry.request_manager($1)', [requestId]);
  return rows[0]?.certificate_no ?? null;
}

/**
 * 委託人。只有 admin、staff，而且申請已接受或已完成時才讀，讀一次寫一筆稽核 request.principal_read。
 * viewer 與其他狀態回 hidden，不呼叫資料庫函式，也不寫稽核。讀不到回 unavailable。
 */
export async function loadRequestPrincipal(tx: OrgTx, requestId: string, input: { role: string; status: string }): Promise<PracticeRequestPrincipal> {
  if (input.role === 'viewer' || !requestHasPrincipalData(input.status)) return { access: 'hidden' };
  const principal = await readRequestPrincipal(tx, requestId);
  if (!principal) return { access: 'unavailable' };
  return { access: 'granted', display_name: principal.displayName, email: principal.email };
}
