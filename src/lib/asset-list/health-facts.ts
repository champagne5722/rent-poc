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

/** 未完成的修繕紀錄（已回報、處理中）的報修日，依租賃單位分組。轉知屋主的紀錄不算。 */
export async function readOpenRepairs(tx: OrgTx): Promise<Map<string, string[]>> {
  const { rows } = await tx.query<{ rental_unit_id: string; reported_on: string }>(
    `SELECT rental_unit_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on
       FROM org.repair_records
      WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress') AND rental_unit_id IS NOT NULL`,
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.rental_unit_id, [...(out.get(r.rental_unit_id) ?? []), r.reported_on]);
  return out;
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
