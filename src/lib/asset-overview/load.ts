import { BUSINESS_DEFINITIONS, type CaseKind, type CaseState, type OwnerUnitView } from '../case-model';
import { ENDED_CASE_STATES } from '../asset-list/actions';
import { deriveFlowStatus, flowSummaryOf, type FlowStatus } from '../asset-list/flow';
import { ASSET_HOLDING_LABEL, ASSET_USAGE_LABEL, NO_LOCATION, NO_OPEN_CASE, type AssetHealth } from '../asset-list/row';
import { listAssets, type Asset } from '../movables';
import type { OrgTx } from '../pg/with-tx';
import { listPropertyGroups, listRegistrations } from '../properties';
import { taipeiDateOf } from '../review-period';
import { statusPresentation } from '../status-presentation';
import type { PropertyGroup, Registration, RegistrationStep } from '../types';
import type { OverviewSourceRow } from './derive';
import { derivePropertyHealth, type UnitHealthCase, type UnitHealthFacts } from './health';

// 資產總覽的資料來源（#916）：在登入者的組織脈絡內讀出資產清冊的列，形狀同 derive.ts 的輸入。
// 資料庫的 RLS 決定看得到哪些列，這裡不另寫過濾：
//   物件   listPropertyGroups（自己組織的營運資料，受託管理的物件也在內）；登錄申請 listRegistrations。所有權已變更的物件不在內。
//   動產   listAssets（org.asset_inventory）加每件動產放的租賃單位。
//   案件   org.cases 與 org.case_targets：自己組織主辦的，加上登入者是成員的案件（member_read）。
//   刊登   org.listings 公開中的；修繕 org.repair_records 未完成的（RLS 決定讀得到哪些）。
// 查詢數固定，不隨物件與案件增加：物件、申請、動產、動產位置、案件、刊登、修繕各一次。
// 帳務逾期、押金結算、確認當事人卡住、代收交付逾期的來源還沒有寫入資料庫，健康度不判斷它們（見 health.ts）。

export interface AssetOverviewSource {
  rows: OverviewSourceRow[];
  /** 列的編號對應到「點一列開到哪裡」。沒有的列沒有連結。 */
  hrefs: ReadonlyMap<string, string>;
}

const CASE_KIND_ORDER: readonly CaseKind[] = ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease'];
const CASE_STATE_ORDER: readonly CaseState[] = ['draft', 'signing', 'active', 'move_out', 'settling'];

const REGISTRATION_REASON: Record<RegistrationStep, string> = {
  awaiting_transcript: '登錄申請還沒送出謄本，送出並通過核對後物件才成立',
  under_review: '登錄申請審核中，通過核對後物件才成立',
  failed: '登錄申請被退回，補件後再送審',
};

const detailHref = (propertyId: string) => `/properties/${encodeURIComponent(propertyId)}`;

interface CaseRow {
  id: string;
  case_kind: CaseKind;
  state: CaseState;
  term_start: string | null;
  term_end: string | null;
  rental_unit_id: string;
}

/** 「目前的流動」欄：每種案件一段，同種有好幾件時寫件數與各狀態。 */
function currentFlowText(cases: readonly CaseRow[]): string {
  const segments = CASE_KIND_ORDER.flatMap((kind) => {
    const of = cases.filter((c) => c.case_kind === kind);
    if (of.length === 0) return [];
    const states = CASE_STATE_ORDER.filter((s) => of.some((c) => c.state === s)).map((s) => statusPresentation('case', s).label);
    const name = BUSINESS_DEFINITIONS[kind].caseName;
    return [of.length === 1 ? `${name}（${states[0]}）` : `${name} ${of.length} 件（${states.join('、')}）`];
  });
  return segments.length > 0 ? segments.join('・') : NO_OPEN_CASE;
}

/** deriveFlowStatus 只看案件種類與狀態，所以檢視裡其餘的欄位（文件項目、擋住原因）放空的。 */
function viewOf(cases: readonly CaseRow[]): OwnerUnitView {
  const rowOf = (c: CaseRow) => ({
    caseId: c.id,
    caseKind: c.case_kind,
    caseName: BUSINESS_DEFINITIONS[c.case_kind].caseName,
    hostOrgName: '',
    state: c.state,
    termStart: c.term_start,
    termEnd: c.term_end,
    requiredDone: 0,
    requiredTotal: 0,
    blockers: [],
    items: [],
  });
  const open = cases.filter((c) => !ENDED_CASE_STATES.has(c.state));
  const section = (kinds: readonly CaseKind[]) => {
    const rows = open.filter((c) => kinds.includes(c.case_kind)).map(rowOf);
    return { done: 0, total: rows.length, cases: rows, past: [] };
  };
  const subleases = open
    .filter((c) => c.case_kind === 'sublease' && (c.state === 'active' || c.state === 'move_out' || c.state === 'settling'))
    .map((c) => ({ caseId: c.id, operatorName: '', termStart: c.term_start ?? '', termEnd: c.term_end ?? '', notifiedOn: null, sublesseeName: null }));
  return {
    rentalMode: null,
    entrust: section(['management', 'letting_mandate', 'master_lease']),
    rent: section(['lease']),
    subleases,
  };
}

async function readCases(tx: OrgTx, unitIds: readonly string[]): Promise<Map<string, CaseRow[]>> {
  const byUnit = new Map<string, CaseRow[]>();
  if (unitIds.length === 0) return byUnit;
  const { rows } = await tx.query<CaseRow>(
    `SELECT DISTINCT k.id, k.case_kind, k.state, to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end, t.rental_unit_id
       FROM org.case_targets t
       JOIN org.cases k ON k.org_id = t.org_id AND k.id = t.case_id
      WHERE t.rental_unit_id = ANY($1::text[])
      ORDER BY k.id`,
    [[...unitIds]],
  );
  for (const row of rows) byUnit.set(row.rental_unit_id, [...(byUnit.get(row.rental_unit_id) ?? []), row]);
  return byUnit;
}

async function readPublicListingUnits(tx: OrgTx, unitIds: readonly string[]): Promise<Set<string>> {
  if (unitIds.length === 0) return new Set();
  const { rows } = await tx.query<{ rental_unit_id: string }>(
    `SELECT DISTINCT rental_unit_id FROM org.listings WHERE status = 'published' AND rental_unit_id = ANY($1::text[])`,
    [[...unitIds]],
  );
  return new Set(rows.map((r) => r.rental_unit_id));
}

async function readOpenRepairs(tx: OrgTx, unitIds: readonly string[]): Promise<Map<string, string[]>> {
  const byUnit = new Map<string, string[]>();
  if (unitIds.length === 0) return byUnit;
  const { rows } = await tx.query<{ rental_unit_id: string; reported_on: string }>(
    `SELECT rental_unit_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on
       FROM org.repair_records
      WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress') AND rental_unit_id = ANY($1::text[])`,
    [[...unitIds]],
  );
  for (const row of rows) byUnit.set(row.rental_unit_id, [...(byUnit.get(row.rental_unit_id) ?? []), row.reported_on]);
  return byUnit;
}

async function readMovableUnits(tx: OrgTx): Promise<Map<string, string>> {
  const { rows } = await tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.movables WHERE rental_unit_id IS NOT NULL');
  return new Map(rows.map((r) => [r.id, r.rental_unit_id]));
}

const toHealthCase = (c: CaseRow): UnitHealthCase => ({ kind: c.case_kind, state: c.state, termStart: c.term_start, termEnd: c.term_end });

export async function loadAssetOverviewSource(tx: OrgTx, now: Date): Promise<AssetOverviewSource> {
  const today = taipeiDateOf(now);
  const groups = (await listPropertyGroups(tx, { scope: 'all' })).filter((g) => g.stage === 'property');
  const registrations = await listRegistrations(tx);
  const assets = await listAssets(tx, { assetType: 'movable', usageStatus: 'all' });
  const movableUnit = await readMovableUnits(tx);

  const liveUnits = (g: PropertyGroup) => g.units.filter((u) => u.archived_at === null);
  const unitIds = groups.flatMap((g) => liveUnits(g).map((u) => u.rental_unit_id));
  const casesByUnit = await readCases(tx, unitIds);
  const listingUnits = await readPublicListingUnits(tx, unitIds);
  const repairsByUnit = await readOpenRepairs(tx, unitIds);

  const hrefs = new Map<string, string>();
  const rows: OverviewSourceRow[] = [];
  const placeOfUnit = new Map<string, { group: PropertyGroup; label: string }>();

  for (const group of groups) {
    const units = liveUnits(group);
    // 單位都已封存的物件視同不再使用，不列出
    if (units.length === 0) continue;
    for (const u of group.units) {
      // 整戶只寫地址；分租的單位寫「地址 › 房號」，沒有房號時寫後綴
      placeOfUnit.set(u.rental_unit_id, { group, label: u.unit && u.unit.unit_type === 'sublet' ? ` › ${u.unit.label ?? u.unit.suffix}` : '' });
    }
    const caseRows = units.flatMap((u) => casesByUnit.get(u.rental_unit_id) ?? []);
    const openCases = [...new Map(caseRows.filter((c) => !ENDED_CASE_STATES.has(c.state)).map((c) => [c.id, c])).values()];
    const flows: FlowStatus[] = units.map((u) => deriveFlowStatus(viewOf(casesByUnit.get(u.rental_unit_id) ?? []), listingUnits.has(u.rental_unit_id)));
    const unitFacts: UnitHealthFacts[] = units.map((u) => ({
      unitId: u.rental_unit_id,
      cases: (casesByUnit.get(u.rental_unit_id) ?? []).map(toHealthCase),
      openRepairDates: repairsByUnit.get(u.rental_unit_id) ?? [],
    }));
    const pending = assets.filter((a) => a.unconfirmed && a.usageStatus === 'in_use' && units.some((u) => u.rental_unit_id === movableUnit.get(a.assetId))).length;
    const { health, reasons } = derivePropertyHealth(unitFacts, pending, today);
    rows.push({
      view: 'property',
      id: group.id,
      title: group.address,
      established: true,
      health,
      healthReasons: reasons,
      currentFlow: currentFlowText(openCases),
      flowCounts: flowSummaryOf(flows),
    });
    hrefs.set(group.id, detailHref(group.id));
  }

  for (const reg of registrations) {
    rows.push(registrationRow(reg));
    hrefs.set(reg.id, detailHref(reg.id));
  }

  for (const asset of assets) rows.push(movableRow(asset, movableUnit, placeOfUnit, hrefs));
  return { rows, hrefs };
}

function registrationRow(reg: Registration): OverviewSourceRow {
  return {
    view: 'property',
    id: reg.id,
    title: reg.address,
    established: false,
    health: 'not_established' satisfies AssetHealth,
    healthReasons: [REGISTRATION_REASON[reg.step]],
    currentFlow: NO_OPEN_CASE,
    flowCounts: flowSummaryOf([]),
  };
}

function movableRow(asset: Asset, movableUnit: ReadonlyMap<string, string>, placeOfUnit: ReadonlyMap<string, { group: PropertyGroup; label: string }>, hrefs: Map<string, string>): OverviewSourceRow {
  const unitId = movableUnit.get(asset.assetId);
  const place = unitId ? placeOfUnit.get(unitId) : undefined;
  const location = place ? `${place.group.address}${place.label}` : (asset.locationSummary ?? NO_LOCATION);
  if (place) hrefs.set(asset.assetId, detailHref(place.group.id));
  const retired = asset.usageStatus === 'retired';
  return {
    view: asset.category?.nature === 'service' ? 'service' : 'movable',
    id: asset.assetId,
    title: asset.displayName,
    usage: asset.usageStatus,
    stateText: retired ? ASSET_USAGE_LABEL.retired : asset.unconfirmed ? ASSET_HOLDING_LABEL.unknown : ASSET_USAGE_LABEL.in_use,
    currentFlow: NO_OPEN_CASE,
    location,
  };
}

