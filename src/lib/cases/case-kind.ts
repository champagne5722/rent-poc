// 案件種類（ADR-0030 決議 1 到 4，MIL-195）。純函式，沒有 I/O。
//
//   案件種類        資料上的值       業務類型
//   租賃案件        lease            自管或代管
//   委託管理案件    management       沒有（NULL）
//   包租案件        master_lease     沒有（NULL）
//   轉租案件        sublease         沒有（NULL）
//
// 只有租賃案件有業務類型（ADR-0030 決議 3，MIL-203）。判斷「是不是包租或轉租」一律看案件種類。
// 舊資料與舊合約快照的換算在 src/lib/signature-routing/legacy-routing-snapshot.ts，只有那個檔認得舊值。

/** 案件種類，對應四份法定契約：住宅租賃、委託管理、住宅包租、住宅轉租。與 `org.cases.case_kind` 一致。 */
export const STATUTORY_CASE_KINDS = ['lease', 'management', 'master_lease', 'sublease'] as const;
export type StatutoryCaseKind = (typeof STATUTORY_CASE_KINDS)[number];

export function isStatutoryCaseKind(value: unknown): value is StatutoryCaseKind {
  return typeof value === 'string' && (STATUTORY_CASE_KINDS as readonly string[]).includes(value);
}

/** 組織種類：屋主組織、執業主體組織（與 creation.ts 的 OrgKind 相同）。 */
type HostOrgKind = 'owner' | 'practice';

/**
 * 各種案件允許的主辦組織（ADR-0030 決議 1）。
 * 租賃案件：屋主組織辦自管，代管業者辦代管。其餘三種只有執業主體組織辦。
 */
export const HOST_ORG_KINDS_FOR_CASE_KIND: Record<StatutoryCaseKind, readonly HostOrgKind[]> = {
  lease: ['owner', 'practice'],
  management: ['practice'],
  master_lease: ['practice'],
  sublease: ['practice'],
};
