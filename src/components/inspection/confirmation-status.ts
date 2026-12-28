import { isTenantRelation } from '@/lib/cases';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import type { InspectionConfirmation } from '@/lib/inspection-records/types';
import { MEMBER_NAME_MISSING } from '@/lib/member-name-text';

// 每位承租人的確認狀態（MIL-135 畫面段）。純函式。
// API 只回已確認的人。尚未確認的人從案件成員（有效的承租人與共同承租人）推出來。
// 平台不代承租人確認，也沒有自動確認，所以這裡只有「已確認」與「尚未確認」兩種狀態。

export interface TenantConfirmationRow {
  partyId: string;
  name: string;
  relation: 'lessee' | 'co_lessee';
  confirmedAt: string | null;
}

export function tenantConfirmationRows(
  members: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[],
  confirmations: readonly InspectionConfirmation[],
): TenantConfirmationRow[] {
  const confirmed = new Map(confirmations.map((c) => [c.partyId, c]));
  const rows: TenantConfirmationRow[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    if (member.validUntil !== null || !isTenantRelation(member.relation) || seen.has(member.partyId)) continue;
    seen.add(member.partyId);
    const done = confirmed.get(member.partyId);
    rows.push({ partyId: member.partyId, name: member.displayName || MEMBER_NAME_MISSING, relation: member.relation, confirmedAt: done?.confirmedAt ?? null });
  }
  // 已確認但不在目前成員裡的人（成員後來換了 email）仍列出，確認紀錄不消失
  for (const c of confirmations) {
    if (seen.has(c.partyId)) continue;
    rows.push({ partyId: c.partyId, name: c.partyName, relation: c.relation, confirmedAt: c.confirmedAt });
  }
  return rows;
}
