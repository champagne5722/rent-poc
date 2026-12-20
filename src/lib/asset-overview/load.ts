import { BUSINESS_DEFINITIONS, type CaseKind, type CaseState, type OwnerUnitView } from '../case-model';
import { ENDED_CASE_STATES } from '../asset-list/actions';
import { readListedSince, readOpenRepairRows, rentableUnitsOf } from '../asset-list/health-facts';
import { vacancyDaysOf, type HealthCase } from '../asset-list/live-health';
import { deriveFlowStatus } from '../asset-list/flow';
import { listMovableRows } from '../movables';
import { daysBetween } from '../owner-overview';
import type { OrgTx } from '../pg/with-tx';
import { listPropertyGroups, listRegistrations } from '../properties';
import { taipeiDateOf } from '../review-period';
import { SIGNING_STATUSES, type ContractStatus } from '../types';
import { activeLeasesOf, isEntrusted, type AssetOverviewFacts, type OverviewMovable, type OverviewProperty, type OverviewSigning, type SigningTurn } from './facts';

// 資產總覽的資料來源（#916、#828）：在登入者的組織脈絡內讀出三類資產的事實，形狀見 facts.ts。
// 資料庫的 RLS 決定看得到哪些列，這裡不另寫過濾：
//   物件   listPropertyGroups（自己組織的營運資料，受託管理的物件也在內）；登錄申請 listRegistrations。所有權已變更的物件不在內。
//   動產   listMovableRows（org.movables），與資產列表同一份查詢：使用中的每一筆，性質是實體的算動產，是服務的算服務。
//   案件   org.cases 與 org.case_targets：自己組織主辦的，加上登入者是成員的案件（member_read）。
//   刊登   org.listings 公開中的；修繕 org.repair_records 未完成的。兩者與資產列表共用同一份查詢（asset-list/health-facts.ts）。
//   動產的修繕  自己讀得到的紀錄裡連到動產的（movable_id），加上業者主辦的代管案件裡連到自己動產的（registry.hosted_movable_repairs，#521）。
//   契約   org.contracts 簽署中的，加上它的簽署任務（org.sign_tasks）的建立時間，也就是送簽的時間；生效中的份數是已完成簽署、案件生效中的契約。
// 查詢數固定，不隨物件與案件增加：物件、申請、動產、案件、刊登、修繕、業者那邊的動產修繕、簽署中的契約、生效中的契約各一次。
// 租金逾期、押金結算與代收交付的資料還沒有寫入資料庫（#856 第二批），所以總覽沒有這幾種事實。

const detailHref = (propertyId: string) => `/properties/${encodeURIComponent(propertyId)}`;

interface CaseRow {
  id: string;
  case_kind: CaseKind;
  state: CaseState;
  term_start: string | null;
  term_end: string | null;
  rental_unit_id: string;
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

export interface SigningContract {
  contractId: string;
  caseId: string;
  contract: CaseKind;
  turn: SigningTurn;
  /** 送簽日（臺北日期）。沒有簽署任務，或讀不到它時是 null。 */
  sentOn: string | null;
}

const TURN_OF: Partial<Record<ContractStatus, SigningTurn>> = { awaiting_tenant: 'party_b', awaiting_landlord: 'party_a', awaiting_practitioner: 'practitioner' };

/**
 * 簽署中的契約：輪到哪一方簽，與送簽日。看得到哪些契約與簽署任務由資料庫的權限決定：
 * 自己組織的，加上登入者是當事人的案件裡的契約（org.contracts 與 org.sign_tasks 的 member_read）。
 */
export async function readSigningContracts(tx: OrgTx): Promise<SigningContract[]> {
  const { rows } = await tx.query<{ id: string; case_id: string; contract_type: CaseKind; status: ContractStatus; sent_on: string | null }>(
    `SELECT c.id, c.case_id, c.contract_type, c.status,
            (SELECT to_char(min(t.created_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD')
               FROM org.sign_tasks t
              WHERE t.org_id = c.org_id AND t.subject_type = 'contract' AND t.subject_id = c.id) AS sent_on
       FROM org.contracts c
      WHERE c.case_id IS NOT NULL AND c.status = ANY($1::text[])
      ORDER BY c.id`,
    [[...SIGNING_STATUSES]],
  );
  return rows.flatMap((r) => {
    const turn = TURN_OF[r.status];
    return turn ? [{ contractId: r.id, caseId: r.case_id, contract: r.contract_type, turn, sentOn: r.sent_on }] : [];
  });
}

/** 生效中的合約份數：已完成簽署，而且所屬的案件生效中、標的是這些租賃單位。一份契約涵蓋好幾個單位只算一次。 */
async function countActiveContracts(tx: OrgTx, unitIds: readonly string[]): Promise<number> {
  if (unitIds.length === 0) return 0;
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(DISTINCT c.id)::int AS n
       FROM org.contracts c
       JOIN org.cases k ON k.org_id = c.org_id AND k.id = c.case_id
       JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id
      WHERE c.status = 'completed' AND k.state = 'active' AND t.rental_unit_id = ANY($1::text[])`,
    [[...unitIds]],
  );
  return rows[0]?.n ?? 0;
}

/**
 * 業者主辦的代管案件裡，連到自己動產的未完成修繕的報修日（#521）。入口與條件在資料庫（migration 0323），讀不到的一律是零列。
 * 一次查詢讀全部動產，不逐件查。
 */
async function readHostedMovableRepairs(tx: OrgTx, movableIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (movableIds.length === 0) return out;
  const { rows } = await tx.query<{ movable_id: string; reported_on: string }>(
    `SELECT m.id AS movable_id, to_char(h.reported_on, 'YYYY-MM-DD') AS reported_on
       FROM unnest($1::text[]) AS m(id)
      CROSS JOIN LATERAL registry.hosted_movable_repairs(m.id) AS h
      WHERE h.state IN ('reported', 'in_progress')`,
    [[...movableIds]],
  );
  for (const r of rows) out.set(r.movable_id, [...(out.get(r.movable_id) ?? []), r.reported_on]);
  return out;
}

/** 兩個來源讀到同一筆修繕時只算一次：業者那邊的紀錄，自己已經讀得到同一天報修的就不再加。 */
function mergeReportedOn(own: readonly string[], hosted: readonly string[]): string[] {
  const left = [...own];
  const extra = hosted.filter((d) => {
    const i = left.indexOf(d);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
  return [...own, ...extra];
}

const toHealthCase = (c: CaseRow): HealthCase => ({ kind: c.case_kind, state: c.state, termStart: c.term_start, termEnd: c.term_end });

export async function loadAssetOverviewFacts(tx: OrgTx, now: Date): Promise<AssetOverviewFacts> {
  const today = taipeiDateOf(now);
  const groups = (await listPropertyGroups(tx, { scope: 'all' })).filter((g) => g.stage === 'property');
  const registrations = await listRegistrations(tx);
  const movableRows = (await listMovableRows(tx)).filter((m) => m.status === 'in_use');

  const unitIds = groups.flatMap((g) => rentableUnitsOf(g.units).map((u) => u.rental_unit_id));
  const casesByUnit = await readCases(tx, unitIds);
  const { publishedUnitIds, listedSince } = await readListedSince(tx);
  const openRepairs = await readOpenRepairRows(tx);
  const repairsByUnit = new Map<string, typeof openRepairs>();
  for (const r of openRepairs) if (r.rentalUnitId !== null) repairsByUnit.set(r.rentalUnitId, [...(repairsByUnit.get(r.rentalUnitId) ?? []), r]);
  const hostedRepairs = await readHostedMovableRepairs(tx, movableRows.map((m) => m.id));
  const signingByCase = new Map<string, SigningContract[]>();
  for (const s of await readSigningContracts(tx)) signingByCase.set(s.caseId, [...(signingByCase.get(s.caseId) ?? []), s]);
  const activeContracts = await countActiveContracts(tx, unitIds);

  const properties: OverviewProperty[] = [];
  const placeByUnit = new Map<string, string>();
  for (const group of groups) {
    // 與資產列表同一個範圍（#963）：未封存的租賃單位；切成分租單位後整戶不再單獨出租，不算
    const units = rentableUnitsOf(group.units);
    // 單位都已封存的物件視同不再使用，不列出
    if (units.length === 0) continue;
    const labelOf = (u: (typeof units)[number]) => (u.unit && u.unit.unit_type === 'sublet' ? (u.unit.label ?? u.unit.suffix) : null);
    const property: OverviewProperty = { id: group.id, address: group.address, href: detailHref(group.id), registration: null, registrationDays: null, entrusted: false, units: [], repairs: [], leases: [], signings: [] };
    const signings = new Map<string, OverviewSigning>();
    for (const u of units) {
      const label = labelOf(u);
      placeByUnit.set(u.rental_unit_id, label ? `${group.address} › ${label}` : group.address);
      const cases = casesByUnit.get(u.rental_unit_id) ?? [];
      const healthCases = cases.map(toHealthCase);
      const rented = deriveFlowStatus(viewOf(cases), publishedUnitIds.has(u.rental_unit_id)) === 'renting';
      property.units.push({ label, rented, vacantDays: rented ? null : vacancyDaysOf(healthCases, today, listedSince.get(u.rental_unit_id) ?? null) });
      if (isEntrusted(healthCases)) property.entrusted = true;
      for (const r of repairsByUnit.get(u.rental_unit_id) ?? []) property.repairs.push({ unitLabel: label, openDays: daysBetween(r.reportedOn, today), movableId: r.movableId });
      for (const lease of activeLeasesOf(healthCases, today)) property.leases.push({ unitLabel: label, ...lease });
      for (const c of cases) {
        for (const s of signingByCase.get(c.id) ?? []) {
          // 一份契約涵蓋同一件物件的好幾個租賃單位時只列一次，不寫單位
          const seen = signings.get(s.contractId);
          if (seen) seen.unitLabel = null;
          else signings.set(s.contractId, { unitLabel: label, contract: s.contract, turn: s.turn, sentDaysAgo: s.sentOn === null ? null : Math.max(0, daysBetween(s.sentOn, today)) });
        }
      }
    }
    property.signings = [...signings.values()];
    properties.push(property);
  }

  for (const reg of registrations) {
    // 申請日是這份申請建立的那一天
    const appliedOn = taipeiDateOf(new Date(reg.created_at));
    properties.push({ id: reg.id, address: reg.address, href: detailHref(reg.id), registration: reg.step, registrationDays: Math.max(0, daysBetween(appliedOn, today)), entrusted: false, units: [], repairs: [], leases: [], signings: [] });
  }

  const ownRepairsByMovable = new Map<string, string[]>();
  for (const r of openRepairs) if (r.movableId !== null) ownRepairsByMovable.set(r.movableId, [...(ownRepairsByMovable.get(r.movableId) ?? []), r.reportedOn]);
  const movables: OverviewMovable[] = movableRows.map((m) => ({
    id: m.id,
    title: m.name ? `${m.kindName}（${m.name}）` : m.kindName,
    category: m.categoryName,
    kind: m.kindName,
    nature: m.nature === 'service' ? 'service' : 'physical',
    inUnit: m.rentalUnitId !== null,
    place: m.rentalUnitId === null ? null : (placeByUnit.get(m.rentalUnitId) ?? null),
    repairs: mergeReportedOn(ownRepairsByMovable.get(m.id) ?? [], hostedRepairs.get(m.id) ?? []).map((reportedOn) => ({ openDays: daysBetween(reportedOn, today) })),
  }));
  return { properties, movables, activeContracts };
}
