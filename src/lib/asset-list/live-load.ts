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
import type { OrgCapability } from './actions';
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
//   案件     org.cases 加 org.case_targets：自己主辦的，加上自己是出租人、委託人、受託人或屋主的案件
//   刊登     org.listings：自己組織公開中的刊登（別的組織的刊登不在可讀範圍）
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
    `SELECT k.id, k.org_id, o.name AS org_name, k.case_kind, k.state, k.business_type,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            array_agg(t.rental_unit_id ORDER BY t.rental_unit_id) AS unit_ids
       FROM org.cases k
       JOIN control.orgs o ON o.id = k.org_id
       JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id AND t.asset_type = 'property'
      WHERE k.state <> 'aborted'
      GROUP BY k.id, k.org_id, o.name, k.case_kind, k.state, k.business_type, k.term_start, k.term_end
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

/** 未完成的修繕紀錄（已回報、處理中）的報修日，依租賃單位分組（#937）。轉知屋主的紀錄不算。 */
async function readOpenRepairs(tx: OrgTx): Promise<Map<string, string[]>> {
  const { rows } = await tx.query<{ rental_unit_id: string; reported_on: string }>(
    `SELECT rental_unit_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on
       FROM org.repair_records
      WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress') AND rental_unit_id IS NOT NULL`,
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.rental_unit_id, [...(out.get(r.rental_unit_id) ?? []), r.reported_on]);
  return out;
}

const CAPABILITY_OF_LICENSE: Record<string, OrgCapability> = { management: 'rental_management', master_lease: 'master_lease_business', brokerage: 'brokerage' };

async function readCapabilities(tx: OrgTx): Promise<OrgCapability[]> {
  const registration = await getMyRegistration(tx);
  return (registration?.licenses ?? []).filter((l) => l.state === 'verified' && CAPABILITY_OF_LICENSE[l.kind]).map((l) => CAPABILITY_OF_LICENSE[l.kind]!);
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
export async function readLiveAssetInput(tx: OrgTx, orgId: string, now: Date, access: { cases: boolean; movables: boolean }): Promise<LiveAssetInput> {
  const groups = await listPropertyGroups(tx, { scope: 'all' });
  const assets = access.movables ? await listAssets(tx, { usageStatus: 'all' }) : [];
  const holders = holdersByUnit(assets);
  const properties: LiveProperty[] = groups.flatMap((g) => {
    const active = g.units.filter((u) => u.archived_at === null);
    // 物件切成分租單位後，整戶（0000）是登錄時的來源，不再單獨出租，不列成租賃單位
    const live = active.some((u) => u.unit?.unit_type === 'sublet') ? active.filter((u) => u.unit?.unit_type !== 'whole') : active;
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
        units: live.map((u) => ({ rentalUnitId: u.rental_unit_id, label: u.unit?.unit_type === 'sublet' ? (u.unit.label ?? u.unit.suffix) : '整戶' })),
        owned,
        holders: owned ? (live.map((u) => holders.get(u.rental_unit_id)).find((h) => h !== undefined) ?? []) : null,
      },
    ];
  });
  const published = await tx.query<{ rental_unit_id: string; since: string | null }>(
    `SELECT rental_unit_id, to_char(min(published_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS since
       FROM org.listings WHERE status = 'published' GROUP BY rental_unit_id`,
  );
  return {
    viewer: { orgId, capabilities: await readCapabilities(tx) },
    today: taipeiDateOf(now),
    properties,
    movables: access.movables ? await readMovables(tx, assets) : [],
    cases: access.cases ? await readCases(tx) : [],
    publishedUnitIds: new Set(published.rows.map((r) => r.rental_unit_id)),
    listedSince: new Map(published.rows.flatMap((r) => (r.since === null ? [] : [[r.rental_unit_id, r.since] as const]))),
    openRepairs: access.cases ? await readOpenRepairs(tx) : new Map(),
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
      const access = { cases: (await checkAccess(tx, 'case.list', { type: 'org' })).allowed, movables: (await checkAccess(tx, 'movable.read', { type: 'org' })).allowed };
      return { kind: 'ok' as const, rows: buildLiveAssetRows(await readLiveAssetInput(tx, rc.orgId, now, access)) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
