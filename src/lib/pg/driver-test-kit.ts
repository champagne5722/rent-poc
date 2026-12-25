import type { TxDriver } from './executor';

// 包住資料庫驅動、觀察交易裡的查詢。只給測試引用（#1641）。

/** 一條查詢執行完之後呼叫。回傳 Promise 時，交易停在這裡，直到它完成。rowCount 是那條查詢回傳的列數。 */
export type AfterQuery = (sql: string, rowCount: number) => Promise<void> | void;

/** `perLease` 每借一條連線（一個交易）呼叫一次，回傳這個交易自己的 AfterQuery。要跨交易共用的狀態放在 `perLease` 外面。 */
export function tapQueries(base: TxDriver, perLease: () => AfterQuery): TxDriver {
  return {
    close: () => base.close(),
    async acquire() {
      const lease = await base.acquire();
      const after = perLease();
      return {
        release: (broken) => lease.release(broken),
        conn: {
          exec: (sql) => lease.conn.exec(sql),
          async query<T>(sql: string, params?: unknown[]) {
            const result = await lease.conn.query<T>(sql, params);
            await after(sql, result.rows.length);
            return result;
          },
        },
      };
    },
  };
}

/** 正在等鎖的連線數。先清掉快取：在交易裡重複查時，PostgreSQL 沿用第一次的連線清單，看不到後來才開的連線。 */
export async function lockWaiters(owner: (sql: string) => Promise<unknown[]>): Promise<number> {
  await owner('SELECT pg_stat_clear_snapshot()');
  const [row] = await owner(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
  return (row as { n: number }).n;
}
