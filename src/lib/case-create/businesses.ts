import { BUSINESS_DEFINITIONS } from '../case-model';
import { creationBlockedNext, type CreationBlockedNext, type NewCaseKind } from '../property-case-entry';

// 新版建立案件的業務選項與來源申請（#947 包租與轉租，ADR-0116、MIL-211；#948 委託管理與委託租賃，ADR-0112 決議 10）。純函式，沒有 I/O。
// 規則只決定畫面列哪些選項、寫什麼原因；能不能建立由伺服端（POST /api/contracts）再檢查一次。

/** `GET /api/mandate-requests` 一筆申請，只取用到的欄位。屋主端的形狀沒有 units，所以不會被當成來源。 */
export interface RequestLite {
  id: string;
  kind: string;
  status: string;
  accepted_at?: string | null;
  units?: { property_id: string; rental_unit_id?: string; name?: string; /** 業者自己新增的分租單位，不是申請原本涵蓋的單位（#1255）。 */ added_by_practice?: boolean }[];
}

/** 申請原本涵蓋的單位：不含業者自己新增的分租單位。伺服端建立包租與委託租賃案件只接受這些單位（#1255）。 */
const coveredUnits = (r: RequestLite) => (r.units ?? []).filter((u) => u.added_by_practice !== true);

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
      const covered = coveredUnits(r).map((u) => u.property_id).filter((id) => mine.has(id));
      return covered.length > 0 ? [{ r, covered }] : [];
    })
    .sort((a, b) => (a.r.accepted_at ?? '').localeCompare(b.r.accepted_at ?? '') || a.r.id.localeCompare(b.r.id))
    .map(({ r, covered }) => ({ requestId: r.id, propertyId: covered[0]!, unitCount: covered.length }));
}

export type MandateKind = 'management' | 'letting_mandate';

/** 委託管理與委託租賃的來源：一份已接受的申請（委託管理），或申請裡的一個租賃單位（委託租賃，一個單位一件案件）。 */
export interface MandateSource extends MasterLeaseSource {
  /** 委託租賃：這件案件針對的租賃單位。 */
  rentalUnitId?: string;
  unitName?: string;
  /** 這個來源涵蓋的租賃單位編號。選哪個來源時，用它看單位是不是已有進行中的同種案件（#1249）。沒有編號的單位不在內。 */
  rentalUnitIds?: string[];
}

/** 已接受、涵蓋這件資產任一租賃單位的委託管理或委託租賃申請，依接受時間由早到晚。 */
export function mandateSources(kind: MandateKind, requests: readonly RequestLite[], unitIds: readonly string[]): MandateSource[] {
  const mine = new Set(unitIds);
  return requests
    .filter((r) => r.kind === kind && r.status === 'accepted')
    .sort((a, b) => (a.accepted_at ?? '').localeCompare(b.accepted_at ?? '') || a.id.localeCompare(b.id))
    .flatMap((r): MandateSource[] => {
      const all = (r.units ?? []).filter((u) => mine.has(u.property_id));
      const covered = coveredUnits(r).filter((u) => mine.has(u.property_id));
      if (covered.length === 0) return [];
      // 委託管理只送申請，伺服端把申請在這件資產的每個單位都帶進案件與合約清單，含業者新增的分租單位，所以畫面寫的數量要算它們（#1255）。
      // 帶入的物件與判斷「進行中」用的單位仍是申請原本涵蓋的
      if (kind === 'management') return [{ requestId: r.id, propertyId: covered[0]!.property_id, unitCount: all.length, rentalUnitIds: covered.flatMap((u) => (u.rental_unit_id ? [u.rental_unit_id] : [])) }];
      // 沒有租賃單位編號就送不出去，不列（同一份申請的兩個單位也會共用同一個選單值）
      return covered.filter((u) => u.rental_unit_id).map((u) => ({
        requestId: r.id,
        propertyId: u.property_id,
        unitCount: 1,
        rentalUnitIds: [u.rental_unit_id!],
        rentalUnitId: u.rental_unit_id,
        ...(u.name ? { unitName: u.name } : {}),
      }));
    });
}

export const MANDATE_BLOCKED_MESSAGE: Readonly<Record<MandateKind, string>> = {
  management: '這件資產沒有已接受的委託管理申請。委託管理案件由受託的業者從已接受的申請建立。',
  letting_mandate: '這件資產沒有已接受的委託租賃申請。委託租賃案件由受託的經紀業者從已接受的申請建立。',
};

/**
 * 屋主看到的文字（#1216）。委託管理與委託租賃由受託業者從已接受的申請建立，屋主不能自己建立。
 * 屋主端讀到的申請資料沒有租賃單位，對不出「有沒有已接受的申請涵蓋這件資產」，所以文字不寫這一點。
 */
export const OWNER_MANDATE_BLOCKED_MESSAGE: Readonly<Record<MandateKind, string>> = {
  management: '委託管理案件由受託的業者從已接受的申請建立，屋主不能自己建立。申請的進度請到申請頁查看。',
  letting_mandate: '委託租賃案件由受託的經紀業者從已接受的申請建立，屋主不能自己建立。申請的進度請到申請頁查看。',
};

export const SUBLEASE_BLOCKED_MESSAGE = '這件資產沒有生效的包租案件。轉租必須連到已生效、包租合約已簽完的包租案件。';

export interface BusinessOption {
  kind: NewCaseKind;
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
  /** 這個組織在這件資產上的角色（GET /api/properties/[id] 的 host_role）；還不知道時不給。 */
  hostRole?: 'owner' | 'practice' | null;
  /** `GET /api/properties/[id]` 的 case_blocks：使用者自己能排除、但現在建不成的原因（沒有可簽章的人員、還沒有生效的委託管理案件等，#1255）。 */
  caseBlocks?: Partial<Record<NewCaseKind, { code: string; message: string }>> | null;
}

const labelOf = (kind: NewCaseKind) => BUSINESS_DEFINITIONS[kind].caseName;

/**
 * 業務選項（順序照案件種類的固定順序）。租賃一律列出。包租只在有已接受的申請時列（沒有申請時不列）。
 * 委託管理、委託租賃與轉租一律列出：資產已知而沒有可用的來源時寫明原因與去處，不是讓選項消失，
 * 否則從資產列選單選了委託管理的人，打開對話框看到的是別的業務。
 */
export function businessOptions(ctx: BusinessContext): BusinessOption[] {
  const hasSource =
    ctx.unitIds === null
      ? ctx.requests.some((r) => r.kind === 'master_lease' && r.status === 'accepted' && coveredUnits(r).length > 0)
      : masterLeaseSources(ctx.requests, ctx.unitIds).length > 0;
  const mandateBlocked = (kind: MandateKind): BusinessOption['blocked'] =>
    ctx.hostRole === 'owner'
      ? { message: OWNER_MANDATE_BLOCKED_MESSAGE[kind], next: { href: '/requests', label: '前往申請' } }
      : ctx.unitIds !== null && mandateSources(kind, ctx.requests, ctx.unitIds).length === 0 ? { message: MANDATE_BLOCKED_MESSAGE[kind], next: { href: '/requests', label: '前往申請' } } : null;
  const subleaseBlocked =
    ctx.assetId !== null && ctx.availableKinds !== null && !ctx.availableKinds.includes('sublease')
      ? { message: SUBLEASE_BLOCKED_MESSAGE, next: { href: `/properties/${ctx.assetId}?tab=cases`, label: '查看這件資產的案件' } }
      : null;
  // 送出前就寫出使用者自己能排除的原因與去處；伺服端建立時仍會再檢查一次（#1255）
  const fixable = (kind: NewCaseKind): BusinessOption['blocked'] => {
    const reason = ctx.assetId !== null ? ctx.caseBlocks?.[kind] : undefined;
    return reason ? { message: reason.message, next: creationBlockedNext(reason.code, ctx.assetId ?? '') } : null;
  };
  const options: BusinessOption[] = [
    { kind: 'lease', label: labelOf('lease'), blocked: fixable('lease') },
    { kind: 'management', label: labelOf('management'), blocked: mandateBlocked('management') ?? fixable('management') },
    { kind: 'letting_mandate', label: labelOf('letting_mandate'), blocked: mandateBlocked('letting_mandate') ?? fixable('letting_mandate') },
  ];
  if (hasSource) options.push({ kind: 'master_lease', label: labelOf('master_lease'), blocked: fixable('master_lease') });
  options.push({ kind: 'sublease', label: labelOf('sublease'), blocked: subleaseBlocked ?? fixable('sublease') });
  return options;
}

/** 來源的選單值：委託租賃一個租賃單位一個來源，其餘一份申請一個來源。 */
export const sourceKeyOf = (s: MandateSource) => (s.rentalUnitId ? `${s.requestId}/${s.rentalUnitId}` : s.requestId);

/**
 * 選單選了案件種類之後，帶入哪一份來源申請（#1249）：
 * 1. 使用者在對話框改選的那一份（sourceKey）。
 * 2. 入口帶來的申請編號（申請詳情的擬約連結），而且它涵蓋這件資產。申請照指定，申請裡的租賃單位仍先取空著的。
 * 3. 最早接受的那一份（sources 已依接受時間由早到晚排序）。預設跳過單位已經有進行中同種案件的來源。
 * occupied 是已經有進行中的這種案件的租賃單位；判斷「進行中」與選單同一份（actions.ts 的 isOpenCaseState）。
 * 一個來源涵蓋好幾個單位時（委託管理），只要還有一個單位空著就算空著，與選單的規則相同。
 */
export function chooseSource(sources: readonly MandateSource[], sourceKey: string, initialRequestId: string | undefined, occupied: ReadonlySet<string> = new Set()): MandateSource | null {
  const picked = sources.find((s) => sourceKeyOf(s) === sourceKey);
  if (picked) return picked;
  const free = (s: MandateSource) => (s.rentalUnitIds ?? []).length === 0 || s.rentalUnitIds!.some((id) => !occupied.has(id));
  const fromEntry = sources.filter((s) => s.requestId === initialRequestId);
  if (fromEntry.length > 0) return fromEntry.find(free) ?? fromEntry[0]!;
  return sources.find(free) ?? sources[0] ?? null;
}

export const READ_ONLY_CREATE_MESSAGE = '你的角色是唯讀，沒有新增案件的權限。需要新增時，請洽組織管理員調整角色。';

/** 沒有建立案件的權限（唯讀成員）時，對話框建立前就寫出的原因。可以建立或還不知道時是 null。 */
export function creationPermissionNotice(canCreate: boolean | undefined): { message: string } | null {
  return canCreate === false ? { message: READ_ONLY_CREATE_MESSAGE } : null;
}
