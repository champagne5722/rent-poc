import { authorize, bindAccessContext, checkAccess, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import type { CaseKind, CaseState } from '../case-model';
import type { BusinessType } from '../cases/transitions';
import { listAssets, listMovableRows, type Asset, type AssetHolder } from '../movables';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { getMyRegistration } from '../practice-entities/applicant';
import { listPropertyGroups } from '../properties';
import { toDbContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import type { FlowSourceUnitIds, OrgCapability } from './actions';
import { readOutsideFlow } from './outside-flow';
import { readListedSince, readOpenRepairs, rentableUnitsOf } from './health-facts';
import {
  buildLiveAssetRows,
  type LiveAssetInput,
  type LiveCase,
  type LiveHolder,
  type LiveHoldingMode,
  type LiveMovable,
  type LiveProperty,
} from './live-rows';
import type { AssetListRow } from './row';

// 新版資產列表讀資料庫（#912）。在目前組織的交易內讀，看得到哪些資料由資料庫的權限（RLS）決定：
//   不動產   listPropertyGroups：自己登錄的物件，與因為有效的委託申請而看得到的受託物件
//   持有人   org.asset_inventory：只含自己持有的物件與動產；受託的物件讀不到，列上寫明
//   動產     listMovableRows（src/lib/movables）：自己組織的動產
//   案件     org.cases 加 org.case_targets：自己經手的，加上自己是出租人、委託人、受託人或屋主的案件
//   刊登     org.listings：自己組織公開中的刊登（別的組織的刊登不在可讀範圍）
//   別人的狀況 registry.unit_outside_flow：只有狀態碼（出租中、招租中），不帶案件、組織與期間（#1114）
//   修繕     org.repair_records：未完成的修繕紀錄的報修日（#937）
// 還沒寫進資料庫的資料（#856 第二批：帳務）不在這裡。健康度只依讀得到的案件、租期、刊登與修繕推導（live-health.ts）。

const HOLDING_MODES: readonly string[] = ['sole', 'common', 'joint', 'trust'];

function holderOf(h: AssetHolder): LiveHolder {
  return {
    name: h.name,
    mode: h.mode !== null && HOLDING_MODES.includes(h.mode) ? (h.mode as LiveHoldingMode) : null,
    shareNum: h.share_num,
    shareDen: h.share_den,
    presumed: h.is_presumed,
  };
}

interface CaseRow {
  id: string;
  org_id: string;
  org_name: string;
  case_kind: CaseKind;
  state: CaseState;
  business_type: BusinessType | null;
  term_start: string | null;
  term_end: string | null;
  unit_ids: string[];
}

/** 讀得到的案件，一次查詢。已放棄的案件不讀。標的是租賃單位的案件才讀。 */
async function readCases(tx: OrgTx): Promise<LiveCase[]> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT k.id, h.org_id, o.name AS org_name, k.case_kind, k.state, coalesce(k.handled_as, k.business_type) AS business_type,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            array_agg(t.rental_unit_id ORDER BY t.rental_unit_id) AS unit_ids
       FROM org.cases k
       CROSS JOIN LATERAL (SELECT org.case_handler(k.org_id, k.id) AS org_id OFFSET 0) h
       JOIN control.orgs o ON o.id = h.org_id
       JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id AND t.asset_type = 'property'
      WHERE k.state <> 'aborted'
      GROUP BY k.id, h.org_id, o.name, k.case_kind, k.state, k.handled_as, k.business_type, k.term_start, k.term_end
      ORDER BY k.id`,
  );
  return rows.map((r) => ({
    id: r.id,
    hostOrgId: r.org_id,
    hostOrgName: r.org_name,
    kind: r.case_kind,
    state: r.state,
    businessType: r.business_type,
    termStart: r.term_start,
    termEnd: r.term_end,
    unitIds: r.unit_ids,
  }));
}

/** 自己組織的動產。持有人與歸屬待確認用資產清冊的結果補上。 */
async function readMovables(tx: OrgTx, assets: readonly Asset[]): Promise<LiveMovable[]> {
  const rows = await listMovableRows(tx);
  const byId = new Map(assets.filter((a) => a.assetType === 'movable').map((a) => [a.assetId, a]));
  return rows.map((r) => {
    const asset = byId.get(r.id);
    return {
      id: r.id,
      categoryName: r.categoryName,
      physical: r.nature === 'physical',
      kindName: r.kindName,
      name: r.name,
      quantity: r.nature === 'physical' ? r.quantity : null,
      usage: r.status,
      retiredOn: r.retiredOn,
      retiredReason: r.retiredReason,
      rentalUnitId: r.rentalUnitId,
      locationNote: r.locationNote,
      holders: (asset?.holders ?? []).map(holderOf),
      unconfirmed: asset?.unconfirmed ?? false,
    };
  });
}

const CAPABILITY_OF_LICENSE: Record<string, OrgCapability> = { management: 'rental_management', master_lease: 'master_lease_business', brokerage: 'brokerage' };

export async function readCapabilities(tx: OrgTx): Promise<OrgCapability[]> {
  const registration = await getMyRegistration(tx);
  return (registration?.licenses ?? []).filter((l) => l.state === 'verified' && CAPABILITY_OF_LICENSE[l.kind]).map((l) => CAPABILITY_OF_LICENSE[l.kind]!);
}

/**
 * 業者能從申請建立各種案件的租賃單位（住宅包租 #947、委託管理與委託租賃 #1249、代管租賃 #1255）。
 * 不讀申請清單：它只回最新 200 筆，較舊的申請會漏掉。改問資料庫自己的來源判定 `registry.request_may_source_case`，
 * 與伺服端建立案件的檢查同一個函式，逐一詢問業者每一列有來源申請的物件列，所以業者自己新增的分租單位、已結束與已失效的申請自然不算。
 * 先後接受兩種申請時，先接受那份的物件列會被封存（根因 #1221），它不能當委託管理、委託租賃與包租的來源；代管租賃保留封存列。
 * 只有對應業別的業者讀。
 */
export async function readSourceRequestUnits(tx: OrgTx, _now: Date, capabilities: readonly OrgCapability[]): Promise<FlowSourceUnitIds> {
  const wanted = (['master_lease_business', 'rental_management', 'brokerage'] as const).some((c) => capabilities.includes(c));
  if (!wanted) return {};
  const { rows } = await tx.query<{ rental_unit_id: string; archived: boolean; master_lease: boolean; management: boolean; letting_mandate: boolean; lease: boolean }>(
    `SELECT p.rental_unit_id, p.archived_at IS NOT NULL AS archived,
            registry.request_may_source_case(p.source_request_id, p.rental_unit_id, 'master_lease', NULL) AS master_lease,
            registry.request_may_source_case(p.source_request_id, p.rental_unit_id, 'management', NULL) AS management,
            registry.request_may_source_case(p.source_request_id, p.rental_unit_id, 'letting_mandate', NULL) AS letting_mandate,
            registry.request_may_source_case(p.source_request_id, p.rental_unit_id, 'lease', 'managed') AS lease
       FROM org.properties p
      WHERE p.source_request_id IS NOT NULL`,
  );
  const unitsOf = (capability: OrgCapability, key: 'master_lease' | 'management' | 'letting_mandate' | 'lease', withArchived: boolean) =>
    new Set(capabilities.includes(capability) ? rows.filter((r) => r[key] && (withArchived || !r.archived)).map((r) => r.rental_unit_id) : []);
  return {
    masterLease: unitsOf('master_lease_business', 'master_lease', false),
    management: unitsOf('rental_management', 'management', false),
    lettingMandate: unitsOf('brokerage', 'letting_mandate', false),
    lease: unitsOf('rental_management', 'lease', true),
  };
}

/** 資產清冊的物件，用租賃單位對到物件列。清冊的編號不得放進列（共有人加入既有物件時，編號是別人的錨點）。 */
function holdersByUnit(assets: readonly Asset[]): Map<string, LiveHolder[]> {
  const out = new Map<string, LiveHolder[]>();
  for (const a of assets) {
    if (a.assetType !== 'property') continue;
    const holders = a.holders.map(holderOf);
    for (const u of a.units) out.set(u.rental_unit_id, holders);
  }
  return out;
}

/**
 * 在目前組織的交易內讀出資產列表要的全部事實。呼叫端負責開交易與 authorize()。
 * 查詢數固定，不隨資產數增加：物件 3 次（列表、分組、核對）加資產清冊 1 次、動產 1 次、案件 1 次、刊登 1 次、修繕 1 次、業別 1 次。
 */
export async function readLiveAssetInput(tx: OrgTx, orgId: string, now: Date, access: { cases: boolean; movables: boolean; canCreate?: boolean }): Promise<LiveAssetInput> {
  const groups = await listPropertyGroups(tx, { scope: 'all' });
  const assets = access.movables ? await listAssets(tx, { usageStatus: 'all' }) : [];
  const holders = holdersByUnit(assets);
  const properties: LiveProperty[] = groups.flatMap((g) => {
    // 物件切成分租單位後，整戶（0000）是登錄時的來源，不再單獨出租，不列成租賃單位
    const live = rentableUnitsOf(g.units);
    if (live.length === 0) return [];
    const rep = live[0]!;
    const owned = g.source === null;
    return [
      {
        id: g.id,
        address: g.address,
        stage: g.stage,
        failed: g.verification_status === 'failed',
        type: rep.type,
        size: rep.size,
        repUnitId: (g.units.find((u) => u.id === g.id) ?? g.units[0])?.rental_unit_id,
        retiredUnitIds: g.units.filter((u) => u.archived_at === null && !live.includes(u)).map((u) => u.rental_unit_id),
        units: live.map((u) => ({ rentalUnitId: u.rental_unit_id, label: u.unit?.unit_type === 'sublet' ? (u.unit.label ?? u.unit.suffix) : '整戶' })),
        owned,
        // 組的代表單位是第一個（整戶在前）。它封存時，列的編號指向封存的物件列
        archived: g.units[0]?.archived_at != null,
        holders: owned ? (live.map((u) => holders.get(u.rental_unit_id)).find((h) => h !== undefined) ?? []) : null,
      },
    ];
  });
  const { publishedUnitIds, listedSince } = await readListedSince(tx);
  const capabilities = await readCapabilities(tx);
  return {
    viewer: { orgId, capabilities, canCreate: access.canCreate },
    today: taipeiDateOf(now),
    properties,
    movables: access.movables ? await readMovables(tx, assets) : [],
    cases: access.cases ? await readCases(tx) : [],
    publishedUnitIds,
    outsideFlow: await readOutsideFlow(tx, properties.flatMap((p) => [...p.units.map((u) => u.rentalUnitId), ...(p.retiredUnitIds ?? [])])),
    listedSince,
    openRepairs: access.cases ? await readOpenRepairs(tx) : new Map(),
    sourceRequestUnitIds: await readSourceRequestUnits(tx, now, capabilities),
  };
}

export type AssetListLoad =
  | { kind: 'ok'; rows: AssetListRow[] }
  // 不是組織身分，或身分沒有查看物件的權限
  | { kind: 'forbidden' };

/**
 * 載入目前組織的資產列表。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用。沒有查看案件或動產的權限時，那一塊是空的，物件照常列出。
 */
export async function loadAssetList(now: Date = new Date()): Promise<AssetListLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'org' });
      const access = {
        cases: (await checkAccess(tx, 'case.list', { type: 'org' })).allowed,
        movables: (await checkAccess(tx, 'movable.read', { type: 'org' })).allowed,
        canCreate: (await checkAccess(tx, 'contract.draft_send', { type: 'org' })).allowed,
      };
      return { kind: 'ok' as const, rows: buildLiveAssetRows(await readLiveAssetInput(tx, rc.orgId, now, access)) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
