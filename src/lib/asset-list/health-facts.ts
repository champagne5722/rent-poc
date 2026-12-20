import type { OrgTx } from '../pg/with-tx';
import type { HealthCase, LiveHealthInput } from './live-health';

// 健康度要的兩種資料庫事實（#963）：資產列表（live-load.ts）與資產總覽（asset-overview/load.ts）共用同一份查詢，
// 兩頁對同一個物件才會讀到同樣的刊登與修繕。推導在 live-health.ts。看得到哪些列由資料庫的權限（RLS）決定。

/** 每個租賃單位公開中刊登的最早發布日（臺北日期 YYYY-MM-DD）。沒有公開中刊登的單位不在內。 */
export async function readListedSince(tx: OrgTx): Promise<{ publishedUnitIds: Set<string>; listedSince: Map<string, string> }> {
  const { rows } = await tx.query<{ rental_unit_id: string; since: string | null }>(
    `SELECT rental_unit_id, to_char(min(published_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS since
       FROM org.listings WHERE status = 'published' GROUP BY rental_unit_id`,
  );
  return {
    publishedUnitIds: new Set(rows.map((r) => r.rental_unit_id)),
    listedSince: new Map(rows.flatMap((r) => (r.since === null ? [] : [[r.rental_unit_id, r.since] as const]))),
  };
}

export interface OpenRepairRow {
  /** 修繕所在的租賃單位；紀錄沒有帶租賃單位時是 null。 */
  rentalUnitId: string | null;
  /** 修的是哪一件動產；修的是房子本身時是 null。 */
  movableId: string | null;
  /** 報修日，臺北日期 YYYY-MM-DD。 */
  reportedOn: string;
}

/** 未完成的修繕紀錄（已回報、處理中），一列一筆。轉知屋主的紀錄不算。資產總覽用它分出動產的修繕。 */
export async function readOpenRepairRows(tx: OrgTx): Promise<OpenRepairRow[]> {
  const { rows } = await tx.query<{ rental_unit_id: string | null; movable_id: string | null; reported_on: string }>(
    `SELECT rental_unit_id, movable_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on
       FROM org.repair_records
      WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress')
      ORDER BY id`,
  );
  return rows.map((r) => ({ rentalUnitId: r.rental_unit_id, movableId: r.movable_id, reportedOn: r.reported_on }));
}

/** 未完成修繕的報修日，依租賃單位分組。沒有帶租賃單位的紀錄不在內。 */
export function openRepairsByUnit(rows: readonly OpenRepairRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rows) if (r.rentalUnitId !== null) out.set(r.rentalUnitId, [...(out.get(r.rentalUnitId) ?? []), r.reportedOn]);
  return out;
}

/** 未完成的修繕紀錄（已回報、處理中）的報修日，依租賃單位分組。轉知屋主的紀錄不算。 */
export async function readOpenRepairs(tx: OrgTx): Promise<Map<string, string[]>> {
  return openRepairsByUnit(await readOpenRepairRows(tx));
}

/**
 * 物件底下算健康度與列出的租賃單位：未封存的單位。物件切成分租單位後，整戶（whole）是登錄時的來源，不再單獨出租，不算（#963：兩頁同一條規則）。
 */
export function rentableUnitsOf<U extends { archived_at: string | null; unit?: { unit_type: string } | null }>(units: readonly U[]): U[] {
  const active = units.filter((u) => u.archived_at === null);
  return active.some((u) => u.unit?.unit_type === 'sublet') ? active.filter((u) => u.unit?.unit_type !== 'whole') : active;
}

/**
 * 兩頁組健康度輸入的同一個函式（#963）：每個租賃單位帶自己的案件、刊登起算日與未完成的修繕，
 * 動產待確認件數是各租賃單位的加總。unitIds 必須是 rentableUnitsOf 的結果，整戶與已封存的單位不在內。
 */
export function liveHealthInputOf(args: {
  today: string;
  ownershipChanged: boolean;
  unitIds: readonly string[];
  casesOf: (rentalUnitId: string) => readonly HealthCase[];
  listedSince?: ReadonlyMap<string, string>;
  openRepairs?: ReadonlyMap<string, readonly string[]>;
  unconfirmedOf: (rentalUnitId: string) => number;
}): LiveHealthInput {
  return {
    today: args.today,
    ownershipChanged: args.ownershipChanged,
    unconfirmedMovables: args.unitIds.reduce((n, id) => n + args.unconfirmedOf(id), 0),
    units: args.unitIds.map((id) => ({
      cases: args.casesOf(id),
      listedSince: args.listedSince?.get(id) ?? null,
      openRepairs: args.openRepairs?.get(id) ?? [],
    })),
  };
}
