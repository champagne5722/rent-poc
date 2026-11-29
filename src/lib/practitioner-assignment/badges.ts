import type { CertificateBadge } from '../registry-rules';

// 合約詳情的執業人員標章（MIL-189）。席位的 party ID 由登錄解出，標章由證書層查詢給。
// 只回現況的標章。沒有標章（沒登錄、待驗證、已失效不可區分）的席位不在結果裡，畫面不顯示任何字。

export interface SeatBadgeRow {
  partyId: string;
  badge: CertificateBadge;
}

/**
 * 以席位 rule_id 為鍵，回每個席位的標章。同一位人員有多張證書時，取核對日最晚的一筆。
 * `query` 是 `getCertificateBadges` 包在交易裡的呼叫。沒有任何 party ID 時不查。
 */
export async function loadSeatBadges(
  partyIds: Readonly<Record<string, string>>,
  query: (partyIds: string[]) => Promise<SeatBadgeRow[]>,
): Promise<Record<string, CertificateBadge>> {
  const unique = [...new Set(Object.values(partyIds))];
  if (unique.length === 0) return {};
  const latest = new Map<string, CertificateBadge>();
  for (const row of await query(unique)) {
    const prev = latest.get(row.partyId);
    if (!prev || row.badge.checkedOn > prev.checkedOn) latest.set(row.partyId, row.badge);
  }
  const result: Record<string, CertificateBadge> = {};
  for (const [seat, partyId] of Object.entries(partyIds)) {
    const badge = latest.get(partyId);
    if (badge) result[seat] = badge;
  }
  return result;
}
