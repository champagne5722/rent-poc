import { authorize, bindAccessContext, checkAccess, Forbidden } from '../authorize';
import type { CaseConditions, CaseKind, CaseState } from '../case-model';
import { flowActionsOf, openUnitIdsOf } from '../asset-list/actions';
import { rentableUnitsOf } from '../asset-list/health-facts';
import { readCapabilities, readSourceRequestUnits } from '../asset-list/live-load';
import { readOutsideFlow } from '../asset-list/outside-flow';
import { requestContext } from '../current-request-context';
import { getPropertyOwnership } from '../ownership';
import { getPropertyRoster } from '../ownership/roster-repository';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { brokerCandidates } from '../brokering';
import { listingAreaOf } from '../listings/address';
import { loadListingEligibility } from '../listings/eligibility';
import { listHostedListings } from '../listings/hosted-read';
import { getLatestListingForProperty } from '../listings/repository';
import { getProperty, listSiblingUnits } from '../properties';
import { toDbContext, type RequestContext } from '../request-context';
import type { OrgTx } from '../pg/with-tx';
import { livePropertyHolding, type LiveMovableHolder } from './derive';
import { assetListingView, type AssetListingView } from './listing';
import { buildLiveAssetDetail, type LiveAssetInput, type LiveCase, type LiveMovable } from './live';
import type { AssetDetailView } from './view';

// 新版資產詳情改讀資料庫（#915）。id 是物件的營運資料編號（org.properties.id），與舊版物件詳情相同。
// 看得到哪些資料由資料庫的讀取政策決定，這裡不用角色判斷：
//   案件：主辦組織看得到自己的；屋主是案件的當事人（委託人、出租人）時看得到業者主辦的。業者看不到別家業者的案件。
//   所有權與信託：只有自己有已核對節點的組織讀得到；受託的業者讀不到，畫面寫明不顯示。
//   動產：自己組織登記的。
// 還沒寫進資料庫的資料（帳務、修繕、第二批案件）不在這裡：健康度只依案件判斷，見 live.ts。

export type AssetDetailLoad = { kind: 'ok'; detail: AssetDetailView } | { kind: 'not_found' } | { kind: 'forbidden' };

type OrgRc = Extract<RequestContext, { kind: 'org' }>;

interface CaseRow {
  id: string;
  case_kind: string;
  state: CaseState;
  business_type: CaseConditions['businessType'];
  host_org_name: string;
  term_start: string | null;
  term_end: string | null;
  unit_ids: string[];
  host_org_id: string;
}

/** 讀出的案件，加上主辦組織的編號：可新增的案件種類要看專屬期間是誰主辦（asset-list/actions.ts）。 */
type LoadedCase = LiveCase & { hostOrgId: string };

/** 這些租賃單位上看得到的案件，含屋主是當事人的、別的組織主辦的。 */
async function casesOnUnits(tx: OrgTx, unitIds: readonly string[]): Promise<LoadedCase[]> {
  if (unitIds.length === 0) return [];
  const { rows } = await tx.query<CaseRow>(
    `SELECT k.id, h.org_id AS host_org_id, k.case_kind, k.state, coalesce(k.handled_as, k.business_type) AS business_type, o.name AS host_org_name,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            array_agg(DISTINCT t.rental_unit_id ORDER BY t.rental_unit_id) AS unit_ids
       FROM org.cases k
       CROSS JOIN LATERAL (SELECT org.case_handler(k.org_id, k.id) AS org_id OFFSET 0) h
       JOIN control.orgs o ON o.id = h.org_id
       JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id AND t.asset_type = 'property'
      WHERE t.rental_unit_id = ANY($1::text[])
      GROUP BY k.id, h.org_id, k.case_kind, k.state, k.handled_as, k.business_type, o.name, k.term_start, k.term_end
      ORDER BY k.id`,
    [[...unitIds]],
  );
  return rows.map((r) => ({
    id: r.id,
    hostOrgId: r.host_org_id,
    caseKind: r.case_kind as CaseKind,
    state: r.state,
    businessType: r.business_type,
    hostOrgName: r.host_org_name,
    termStart: r.term_start,
    termEnd: r.term_end,
    rentalUnitIds: r.unit_ids,
  }));
}

/** 自己組織放在這些租賃單位裡、使用中的動產，與各自目前有效的持有關係。 */
async function movablesOnUnits(tx: OrgTx, unitIds: readonly string[]): Promise<LiveMovable[]> {
  if (unitIds.length === 0) return [];
  const { rows } = await tx.query<{ id: string; rental_unit_id: string; kind_name: string; name: string | null; quantity: number; nature: string }>(
    `SELECT m.id, m.rental_unit_id, v.name AS kind_name, m.name, m.quantity, c.nature
       FROM org.movables m
       JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
       JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
      WHERE m.status = 'in_use' AND m.rental_unit_id = ANY($1::text[])
      ORDER BY m.id`,
    [[...unitIds]],
  );
  if (rows.length === 0) return [];
  const { rows: holds } = await tx.query<{ movable_id: string; holder_name: string; mode: string; share_num: number | null; share_den: number | null }>(
    'SELECT movable_id, holder_name, mode, share_num, share_den FROM registry.movable_holding_summary($1::text[])',
    [rows.map((r) => r.id)],
  );
  return rows.map((r) => ({
    name: r.name ? `${r.kind_name}（${r.name}）` : r.kind_name,
    quantity: r.nature === 'service' ? null : r.quantity,
    service: r.nature === 'service',
    rentalUnitId: r.rental_unit_id,
    holders: holds.filter((h) => h.movable_id === r.id).map((h): LiveMovableHolder => ({ name: h.holder_name, mode: h.mode, shareNum: h.share_num, shareDen: h.share_den })),
  }));
}

/** 自己組織有公開中刊登的租賃單位。 */
async function publicListingUnits(tx: OrgTx, unitIds: readonly string[]): Promise<Set<string>> {
  if (unitIds.length === 0) return new Set();
  const { rows } = await tx.query<{ rental_unit_id: string }>(`SELECT DISTINCT rental_unit_id FROM org.listings WHERE status = 'published' AND rental_unit_id = ANY($1::text[])`, [[...unitIds]]);
  return new Set(rows.map((r) => r.rental_unit_id));
}

/** 刊登區：最近一筆刊登，加上這個身分能做什麼（資格與角色權限，和各刊登 API 用同一套）。 */
async function readListing(tx: OrgTx, property: NonNullable<Awaited<ReturnType<typeof getProperty>>>): Promise<AssetListingView> {
  const eligibility = await loadListingEligibility(tx, property);
  const area = listingAreaOf(property.address);
  const { latitude = null, longitude = null } = property.anchor ?? {};
  return assetListingView({
    propertyId: property.id,
    listing: await getLatestListingForProperty(tx, property.id),
    eligibility,
    canManage: (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed,
    brokers: eligibility.eligible && eligibility.requiresDesignatedBroker ? await brokerCandidates(tx, new Date()) : [],
    place: { area: area && `${area.city}${area.district}`, suggestion: latitude === null || longitude === null ? null : { lat: latitude, lng: longitude } },
  });
}

/** 在已開好的交易裡載入。測試用它，頁面用 loadAssetDetail。 */
export async function loadAssetDetailIn(tx: OrgTx, rc: OrgRc, id: string, today: string): Promise<AssetDetailLoad> {
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    bindAccessContext(tx, rc);
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    // 登錄申請不是資產，導向由舊版頁面處理；這裡當成找不到
    if (!property || property.stage === 'registration') return { kind: 'not_found' };
    const allSiblings = (await listSiblingUnits(tx, id)) ?? [];
    const siblings = allSiblings.filter((u) => u.archived_at === null);
    // 代表單位：和資產列表的組同一個排序（後綴，再編號），整戶在前
    const rep = [...allSiblings].sort((a, b) => a.suffix.localeCompare(b.suffix) || a.property_id.localeCompare(b.property_id))[0];
    const ownership = await getPropertyOwnership(tx, id, rc.partyId);
    if (!ownership) return { kind: 'not_found' };
    const { rows: own } = await tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties WHERE id = ANY($1::text[])', [siblings.map((u) => u.property_id)]);
    const unitOf = new Map(own.map((r) => [r.id, r.rental_unit_id]));
    const units = siblings.flatMap((u) => (unitOf.has(u.property_id) ? [{ rentalUnitId: unitOf.get(u.property_id)!, suffix: u.suffix, label: u.label }] : []));
    const unitIds = units.map((u) => u.rentalUnitId);

    // 所有權：自己有已核對節點的組織才有所有權部。受託的業者沒有，持有方式不顯示
    const roster = await getPropertyRoster(tx, id);
    // 只有節點已核對時才採用謄本送件的信託欄位；沒核對通過的送件不當依據
    const trust = ownership.node_status === 'verified' ? (ownership.submission?.trust ?? null) : null;
    const holding = roster
      ? livePropertyHolding({
          ownershipType: roster.ownership_type,
          rows: roster.rows.map((r) => ({ holderMasked: r.holder_masked, shareNum: r.share_num, shareDen: r.share_den })),
          trust: trust ? { registeredOwner: trust.registered_owner, relatedParties: trust.related_parties, registrationStatus: trust.registration_status, leaseClause: trust.lease_clause } : null,
        })
      : null;

    // 可新增的案件種類與資產列表同一個判定（flowActionsOf，#1216）：事實也照列表的讀法，沒有查看案件的權限時不看案件
    const cases = await casesOnUnits(tx, unitIds);
    const canListCases = (await checkAccess(tx, 'case.list', { type: 'org' })).allowed;
    const capabilities = await readCapabilities(tx);
    const rentableIds = new Set(rentableUnitsOf(siblings.map((u) => ({ property_id: u.property_id, archived_at: u.archived_at, unit: { unit_type: u.unit_type } }))).flatMap((u) => (unitOf.has(u.property_id) ? [unitOf.get(u.property_id)!] : [])));
    const canCreateCase = (await checkAccess(tx, 'contract.draft_send', { type: 'org' })).allowed;
    const caseOf = (rentalUnitId: string) => (canListCases ? cases.filter((c) => c.rentalUnitIds.includes(rentalUnitId)).map((c) => ({ kind: c.caseKind, state: c.state, hostOrg: c.hostOrgId, termStart: c.termStart, termEnd: c.termEnd })) : []);
    const flowUnits = unitIds
      .filter((u) => rentableIds.has(u))
      .map((rentalUnitId) => ({ rentalUnitId, cases: caseOf(rentalUnitId) }));
    // 整戶被分租單位取代後不單獨出租，但申請原本涵蓋它（#1255）
    const retiredUnits = unitIds.filter((u) => !rentableIds.has(u)).map((rentalUnitId) => ({ rentalUnitId, cases: caseOf(rentalUnitId) }));
    const availableKinds = flowActionsOf(
      { orgId: rc.orgId, capabilities, canCreate: canCreateCase, today },
      {
        owned: property.source === null,
        // 已封存：單位全部封存，或代表單位已封存（建立案件送的是它的編號，伺服端會拒絕；列表同一個判定）
        archived: siblings.length === 0 || (rep !== undefined && rep.archived_at !== null),
        units: flowUnits,
        retiredUnits,
        repUnitId: property.rental_unit_id,
      },
      await readSourceRequestUnits(tx, new Date(), capabilities),
    );

    const input: LiveAssetInput = {
      id,
      address: property.address,
      type: property.type,
      size: property.size,
      units,
      retiredUnitIds: retiredUnits.map((u) => u.rentalUnitId),
      viewer: { orgId: rc.orgId, owned: property.source === null },
      cases,
      publicListingUnitIds: await publicListingUnits(tx, unitIds),
      outsideFlow: await readOutsideFlow(tx, unitIds),
      holding,
      movables: await movablesOnUnits(tx, unitIds),
      availableKinds,
    };
    const listing = await readListing(tx, property);
    const hostedListings = await listHostedListings(tx, property.rental_unit_id);
    const canManage = (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed;
    // 業者因為申請而看得到的物件是唯讀的，不能封存（SourcePropertyReadOnlyError），所以封存的入口只給自己登錄的物件
    const management = { archived: property.archived_at !== null, canManage, canArchive: canManage && property.source === null, ownershipRoster: roster };
    return { kind: 'ok', detail: { ...buildLiveAssetDetail(input, today), listing, hostedListings, management, canCreateCase, occupiedUnitIds: { management: openUnitIdsOf([...flowUnits, ...retiredUnits], 'management'), letting_mandate: openUnitIdsOf([...flowUnits, ...retiredUnits], 'letting_mandate') } } };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}

/**
 * 載入新版資產詳情。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 格式錯誤的編號、別的組織的、不存在的、沒有查看權限的，對外同一個結果（not_found）。
 */
export async function loadAssetDetail(id: string, today: string): Promise<AssetDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  return withTx(toDbContext(rc), (tx) => loadAssetDetailIn(tx, rc, id, today));
}
