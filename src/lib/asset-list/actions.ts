import type { CaseKind, CaseState } from '../case-model';

// 資產列的「發起流動」（#873 決定 10，ADR-0113 決議 4）：這件資產能新增哪幾種案件。
// 不列出售（出售還沒有案件種類）。純函式，不讀資料。

export type OrgCapability = 'rental_management' | 'master_lease_business' | 'brokerage';

export interface FlowActionViewer {
  side: 'owner' | 'operator';
  orgId: string;
  capabilities: readonly OrgCapability[];
}

/** 一個租賃單位上的一件案件。 */
export interface FlowActionCase {
  kind: CaseKind;
  state: CaseState;
  hostOrg: string;
}

/** 已結束的案件狀態：不算進行中。 */
export const ENDED_CASE_STATES: ReadonlySet<CaseState> = new Set(['closed', 'terminated', 'expired', 'aborted']);

/** 同一個租賃單位同時最多一件進行中的案件：委託管理、委託租賃、包租（專屬期間）。 */
const EXCLUSIVE: ReadonlySet<CaseKind> = new Set(['management', 'letting_mandate', 'master_lease']);

// 包租案件只有執業主體組織主辦（HOST_ROLES_FOR_CASE_KIND），屋主不列。
const OWNER_ORDER: readonly CaseKind[] = ['lease', 'management', 'letting_mandate'];

/**
 * @param units 這件資產每個租賃單位上的全部案件（含別組織主辦的，因為專屬期間看的是單位本身）。
 * @param requested 與 units 同順序：這個租賃單位有沒有已接受的住宅包租申請涵蓋（#947）。沒給時都是沒有。
 */
export function availableFlowActions(viewer: FlowActionViewer, units: readonly (readonly FlowActionCase[])[], requested: readonly boolean[] = []): CaseKind[] {
  if (units.length === 0) return [];
  const open = (unit: readonly FlowActionCase[], kind: CaseKind) => unit.some((c) => c.kind === kind && !ENDED_CASE_STATES.has(c.state));
  const candidates: CaseKind[] = [];
  if (viewer.side === 'owner') candidates.push(...OWNER_ORDER);
  else {
    if (viewer.capabilities.includes('rental_management') || viewer.capabilities.includes('brokerage')) candidates.push('lease');
    const sourced = units.some((u, i) => requested[i] === true && !open(u, 'master_lease'));
    if (viewer.capabilities.includes('master_lease_business') && sourced) candidates.push('master_lease');
    const masterLeasing = units.some((u) => u.some((c) => c.kind === 'master_lease' && c.state === 'active' && c.hostOrg === viewer.orgId));
    if (viewer.capabilities.includes('master_lease_business') && masterLeasing) candidates.push('sublease');
  }
  return candidates.filter((kind) => !EXCLUSIVE.has(kind) || units.some((u) => !open(u, kind)));
}
