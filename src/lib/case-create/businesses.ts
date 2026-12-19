import { BUSINESS_DEFINITIONS } from '../case-model';
import type { CreationBlockedNext } from '../property-case-entry';
import type { PropertyCaseKind } from '../types';

// 新版建立案件的業務選項與包租的來源申請（#947，ADR-0116、MIL-211）。純函式，沒有 I/O。
// 規則只決定畫面列哪些選項、寫什麼原因；能不能建立由伺服端（POST /api/contracts）再檢查一次。

/** `GET /api/mandate-requests` 一筆申請，只取用到的欄位。屋主端的形狀沒有 units，所以不會被當成來源。 */
export interface RequestLite {
  id: string;
  kind: string;
  status: string;
  accepted_at?: string | null;
  units?: { property_id: string }[];
}

export interface MasterLeaseSource {
  requestId: string;
  /** 建立時送的物件：申請涵蓋的、屬於這件資產的租賃單位。 */
  propertyId: string;
  /** 申請在這件資產涵蓋的租賃單位數；包租案件涵蓋這些單位（ADR-0116）。 */
  unitCount: number;
}

/** 已接受、涵蓋這件資產任一租賃單位的住宅包租申請，依接受時間由早到晚。 */
export function masterLeaseSources(requests: readonly RequestLite[], unitIds: readonly string[]): MasterLeaseSource[] {
  const mine = new Set(unitIds);
  return requests
    .filter((r) => r.kind === 'master_lease' && r.status === 'accepted')
    .flatMap((r) => {
      const covered = (r.units ?? []).map((u) => u.property_id).filter((id) => mine.has(id));
      return covered.length > 0 ? [{ r, covered }] : [];
    })
    .sort((a, b) => (a.r.accepted_at ?? '').localeCompare(b.r.accepted_at ?? '') || a.r.id.localeCompare(b.r.id))
    .map(({ r, covered }) => ({ requestId: r.id, propertyId: covered[0]!, unitCount: covered.length }));
}

export const SUBLEASE_BLOCKED_MESSAGE = '這件資產沒有生效的包租案件。轉租必須連到已生效、包租合約已簽完的包租案件。';

export interface BusinessOption {
  kind: PropertyCaseKind;
  label: string;
  /** 建立前就知道會被擋下時的原因與去處；可以建立時是 null。 */
  blocked: { message: string; next: CreationBlockedNext } | null;
}

export interface BusinessContext {
  requests: readonly RequestLite[];
  /** 資產已知或已選時的資產編號與它的租賃單位編號；還沒選資產時是 null。 */
  assetId: string | null;
  unitIds: readonly string[] | null;
  /** `GET /api/properties/[id]` 的 available_case_kinds；還在查時是 null。 */
  availableKinds: readonly string[] | null;
}

const labelOf = (kind: PropertyCaseKind) => BUSINESS_DEFINITIONS[kind].caseName;

/**
 * 業務選項。租賃一律列出。包租只在有已接受的申請時列（沒有申請時不列）。
 * 轉租一律列出：沒有生效的包租案件時寫明原因，不是讓選項消失。
 */
export function businessOptions(ctx: BusinessContext): BusinessOption[] {
  const hasSource =
    ctx.unitIds === null
      ? ctx.requests.some((r) => r.kind === 'master_lease' && r.status === 'accepted' && (r.units ?? []).length > 0)
      : masterLeaseSources(ctx.requests, ctx.unitIds).length > 0;
  const subleaseBlocked =
    ctx.assetId !== null && ctx.availableKinds !== null && !ctx.availableKinds.includes('sublease')
      ? { message: SUBLEASE_BLOCKED_MESSAGE, next: { href: `/properties/${ctx.assetId}?tab=cases`, label: '查看這件資產的案件' } }
      : null;
  const options: BusinessOption[] = [{ kind: 'lease', label: labelOf('lease'), blocked: null }];
  if (hasSource) options.push({ kind: 'master_lease', label: labelOf('master_lease'), blocked: null });
  options.push({ kind: 'sublease', label: labelOf('sublease'), blocked: subleaseBlocked });
  return options;
}
