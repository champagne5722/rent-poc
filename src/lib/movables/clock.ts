import type { OrgTx } from '@/lib/pg/with-tx';

/**
 * 寫入的時點。沒給時用資料庫的現在。示範資料與測試用它排時間。
 * 決定取得日期的上限、不再使用的日期、持有關係的起日與迄日。建立與修改時間一律由資料庫記錄，不受它影響。
 */
export interface WriteClock {
  now?: Date;
}

/** 台北時間的今天，YYYY-MM-DD。 */
export async function todayOf(tx: OrgTx, clock: WriteClock): Promise<string> {
  const { rows } = await tx.query<{ d: string }>(`SELECT (coalesce($1::timestamptz, now()) AT TIME ZONE 'Asia/Taipei')::date::text AS d`, [clock.now ?? null]);
  return rows[0].d;
}
