import type { CaseKind, CaseState } from '../case-model';
import { masterLeaseInForce } from '../master-lease-validity/rules';

// 資產列的「發起流動」（#873 決定 10，ADR-0113 決議 4）：這件資產能新增哪幾種案件。
// 不列出售（出售還沒有案件種類）。純函式，不讀資料。

export type OrgCapability = 'rental_management' | 'master_lease_business' | 'brokerage';

export interface FlowActionViewer {
  side: 'owner' | 'operator';
  orgId: string;
  capabilities: readonly OrgCapability[];
  /** 這個成員能不能建立案件（伺服端的 contract.draft_send）。唯讀成員是 false。沒給時當作可以。 */
  canCreate?: boolean;
  /** 臺北日期 YYYY-MM-DD。包租案件的租期有沒有屆滿用它判斷（轉租案件必須連到租期未屆滿的包租案件）。沒給時不看租期。 */
  today?: string;
}

/** 與租賃單位同順序：這個租賃單位有沒有已接受、涵蓋它的對應申請。沒給的種類都是沒有。 */
export interface FlowSources {
  /** 住宅包租申請（#947）。 */
  masterLease?: readonly boolean[];
  /** 委託管理申請（ADR-0112 決議 10）。 */
  management?: readonly boolean[];
  /** 委託租賃申請（ADR-0112 決議 10）。 */
  lettingMandate?: readonly boolean[];
  /**
   * 代管租賃的來源（#1255）：代表單位（建立案件送的那個單位）有沒有委託管理申請涵蓋。
   * 業者只靠包租或委託租賃申請持有的資產，伺服端一定拒絕代管租賃，使用者排除不了，所以不列。沒給時不判斷。
   */
  leaseUnit?: boolean;
}

/** 一個租賃單位上的一件案件。 */
export interface FlowActionCase {
  kind: CaseKind;
  state: CaseState;
  hostOrg: string;
  /** 租期起迄（YYYY-MM-DD）。轉租要看包租案件的租期有沒有屆滿。 */
  termStart?: string | null;
  termEnd?: string | null;
}

/** 已結束的案件狀態：不算進行中。 */
export const ENDED_CASE_STATES: ReadonlySet<CaseState> = new Set(['closed', 'terminated', 'expired', 'aborted']);

/** 「進行中」的唯一判斷：選單決定列不列、建立對話框決定預設帶入哪個來源，都用它（#1249）。 */
export const isOpenCaseState = (state: CaseState): boolean => !ENDED_CASE_STATES.has(state);

/** 這些租賃單位裡，已經有進行中的這種案件的單位編號。 */
export function openUnitIdsOf(units: readonly { rentalUnitId: string; cases: readonly FlowActionCase[] }[], kind: CaseKind): string[] {
  return units.filter((u) => u.cases.some((c) => c.kind === kind && isOpenCaseState(c.state))).map((u) => u.rentalUnitId);
}

/**
 * 不單獨出租、但仍是申請原本涵蓋的單位：被分租單位取代的整戶（#1255）。
 * 伺服端建立包租、委託管理與委託租賃案件接受它，業者新增的分租單位反而不被接受，所以選單要看它的案件。
 */
export interface FlowRetiredUnit {
  cases: readonly FlowActionCase[];
  /** 這個單位有沒有已接受的對應申請涵蓋。 */
  sources: Partial<Record<keyof FlowSources, boolean>>;
}

/** 同一個租賃單位同時最多一件進行中的案件：委託管理、委託租賃、包租（專屬期間）。 */
const EXCLUSIVE: ReadonlySet<CaseKind> = new Set(['management', 'letting_mandate', 'master_lease']);

// 包租案件只有執業主體組織主辦（HOST_ROLES_FOR_CASE_KIND），屋主不列。
const OWNER_ORDER: readonly CaseKind[] = ['lease', 'management', 'letting_mandate'];

/**
 * @param units 這件資產每個租賃單位上的全部案件（含別組織主辦的，因為專屬期間看的是單位本身）。
 * @param sources 各種來源申請涵蓋的租賃單位（與 units 同順序）。包租、委託管理、委託租賃都從已接受的申請建立。
 */
export function availableFlowActions(viewer: FlowActionViewer, units: readonly (readonly FlowActionCase[])[], sources: FlowSources = {}, retired: readonly FlowRetiredUnit[] = []): CaseKind[] {
  if (units.length === 0) return [];
  // 唯讀成員不能建立案件，不列（伺服端的 contract.draft_send 會拒絕）
  if (viewer.canCreate === false) return [];
  const open = (unit: readonly FlowActionCase[], kind: CaseKind) => unit.some((c) => c.kind === kind && isOpenCaseState(c.state));
  const candidates: CaseKind[] = [];
  // 從申請建立的種類，已在 sourced 確認來源單位空著，不再用「任一單位空著」重複判斷
  const fromSource = new Set<CaseKind>();
  const addFromSource = (kind: CaseKind) => {
    candidates.push(kind);
    fromSource.add(kind);
  };
  if (viewer.side === 'owner') candidates.push(...OWNER_ORDER);
  else {
    // 業者的租賃案件是代管：伺服端要求代管業別，只有經紀業別的不列（#1249）
    if (viewer.capabilities.includes('rental_management') && sources.leaseUnit !== false) candidates.push('lease');
    // 來源申請涵蓋的那個單位還沒有進行中的同種案件，才列
    // 整戶被分租單位取代後，申請原本涵蓋的整戶仍是伺服端接受的來源（#1255），所以一併看
    const sourced = (kind: CaseKind, requested: readonly boolean[] | undefined, key: keyof FlowSources) =>
      units.some((u, i) => requested?.[i] === true && !open(u, kind)) || retired.some((r) => r.sources[key] === true && !open(r.cases, kind));
    if (viewer.capabilities.includes('rental_management') && sourced('management', sources.management, 'management')) addFromSource('management');
    if (viewer.capabilities.includes('brokerage') && sourced('letting_mandate', sources.lettingMandate, 'lettingMandate')) addFromSource('letting_mandate');
    if (viewer.capabilities.includes('master_lease_business') && sourced('master_lease', sources.masterLease, 'masterLease')) addFromSource('master_lease');
    // 轉租必須連到生效中、租期未屆滿的包租案件。整戶被分租單位取代後，包租案件仍在整戶上（#1255）
    const inForce = (c: FlowActionCase) =>
      c.kind === 'master_lease' && c.hostOrg === viewer.orgId && (viewer.today === undefined ? c.state === 'active' : masterLeaseInForce({ state: c.state, leaseStart: c.termStart ?? null, leaseEnd: c.termEnd ?? null }, viewer.today));
    const masterLeasing = [...units, ...retired.map((r) => r.cases)].some((u) => u.some(inForce));
    if (viewer.capabilities.includes('master_lease_business') && masterLeasing) candidates.push('sublease');
  }
  return candidates.filter((kind) => fromSource.has(kind) || !EXCLUSIVE.has(kind) || units.some((u) => !open(u, kind)));
}

/** 一件資產的事實：資產列表與資產詳情用同一份輸入，各自讀資料庫後組出來。 */
export interface FlowActionAsset {
  /** 是呼叫者自己持有的資產；受託管理的是 false。 */
  owned: boolean;
  /** 已封存的資產不列任何可新增的案件。 */
  archived: boolean;
  /** 這件資產列出的租賃單位，每個帶讀得到的全部案件。 */
  units: readonly { rentalUnitId: string; cases: readonly FlowActionCase[] }[];
  /** 被分租單位取代、不單獨出租的整戶（#1255）。沒有分租單位的資產不給。 */
  retiredUnits?: readonly { rentalUnitId: string; cases: readonly FlowActionCase[] }[];
  /** 建立案件送出的單位（資產的代表單位）。代管租賃的來源申請要涵蓋它（#1255）。沒給時不判斷。 */
  repUnitId?: string;
}

/** 有已接受的對應申請涵蓋的租賃單位：住宅包租（#947）、委託管理與委託租賃（#1249）。 */
export interface FlowSourceUnitIds {
  masterLease?: ReadonlySet<string>;
  management?: ReadonlySet<string>;
  lettingMandate?: ReadonlySet<string>;
  /** 委託管理申請（已接受或已完成）涵蓋的單位。委託管理案件生效後申請轉成已完成，代管租賃仍從它建立（#1255）。 */
  lease?: ReadonlySet<string>;
}

/**
 * 「這件資產能新增哪幾種案件」的唯一判定（#1216）。資產列表的「發起流動」與資產詳情的動作都呼叫它，
 * 同一個帳號、同一件資產，兩頁列出相同的種類與順序。伺服端建立案件時的檢查另有一份，這裡不放寬它。
 */
export function flowActionsOf(viewer: Omit<FlowActionViewer, 'side'>, asset: FlowActionAsset, sourceUnitIds: FlowSourceUnitIds): CaseKind[] {
  if (asset.archived) return [];
  return availableFlowActions(
    { ...viewer, side: asset.owned ? 'owner' : 'operator' },
    asset.units.map((u) => u.cases),
    {
      masterLease: asset.units.map((u) => sourceUnitIds.masterLease?.has(u.rentalUnitId) === true),
      management: asset.units.map((u) => sourceUnitIds.management?.has(u.rentalUnitId) === true),
      lettingMandate: asset.units.map((u) => sourceUnitIds.lettingMandate?.has(u.rentalUnitId) === true),
      ...(asset.repUnitId === undefined ? {} : { leaseUnit: sourceUnitIds.lease?.has(asset.repUnitId) === true }),
    },
    (asset.retiredUnits ?? []).map((u) => ({
      cases: u.cases,
      sources: {
        masterLease: sourceUnitIds.masterLease?.has(u.rentalUnitId) === true,
        management: sourceUnitIds.management?.has(u.rentalUnitId) === true,
        lettingMandate: sourceUnitIds.lettingMandate?.has(u.rentalUnitId) === true,
      },
    })),
  );
}
