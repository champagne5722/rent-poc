import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { AnchorKey } from '@/lib/registry/section-code';

// 登錄物件與修正建號時，registry.assign_anchor_key 的 TypeScript 側（MIL-144、MIL-196、MIL-221）。
//
// 登錄是申請，不佔建號（ADR-0031）：函式只把建號存進呼叫者自己的錨點，不讀別的組織的任何東西。
// 所以結果只取決於呼叫者自己組織的資料：登錄成立、鍵已被自己的組織登錄，或已成立的物件改送審核台。
// 呼叫端看不到別的組織有沒有登錄過同一個建號，也就寫不出依此而不同的回應、狀態或稽核事件（ADR-0028 決議 1）。

export type KeyClaim =
  /** 登錄成立（申請持有主張的建號）。別的組織有沒有同一個建號，這裡看不出來。 */
  | { kind: 'accepted' }
  /** 鍵已被自己的組織登錄。propertyId 是自己既有的物件。 */
  | { kind: 'existing'; propertyId: string }
  /**
   * 物件已成立，修正建號改送審核台（MIL-201）。物件的鍵維持原樣。
   * 只取決於呼叫者自己的物件是否已成立，與別的組織無關。
   */
  | { kind: 'rekey_requested' };

interface ClaimRow {
  outcome: 'keyed' | 'own_existing' | 'rekey_queued';
  item_id: string | null;
  property_id: string | null;
}

/**
 * 呼叫 registry.assign_anchor_key。
 * 函式的格式錯誤等例外（SQLSTATE 22023、55000、P0002）原樣丟出，呼叫端必須讓交易回滾。
 */
export async function claimAnchorKey(tx: OrgTx, anchorId: string, key: AnchorKey): Promise<KeyClaim> {
  const { rows } = await tx.query<ClaimRow>('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, $6, $7)', [
    anchorId,
    key.cityCode,
    key.townCode,
    key.sectionCode,
    key.buildingNo,
    key.subNo,
    newUlid(),
  ]);
  const row = rows[0];
  if (row.outcome === 'own_existing') return { kind: 'existing', propertyId: row.property_id! };
  if (row.outcome === 'rekey_queued') return { kind: 'rekey_requested' };
  return { kind: 'accepted' };
}
