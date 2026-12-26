import { AsyncLocalStorage } from 'node:async_hooks';
import type { PGliteInterface } from '@electric-sql/pglite';
import { expect, vi } from 'vitest';
import type { RequestContext } from '../request-context';
import { useTxDriver as installTxDriver } from './database';
import { lockWaiters, tapQueries } from './driver-test-kit';
import { pgDriver } from './drivers';
import { fromPgClient, type TxDriver } from './executor';
import { createPgTestDatabase } from './pg-database-kit';
import { TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';

// 兩個請求同時進行的 route 測試用（#1641）。只給測試引用。
//
// route-test-kit 的 actAs 只記一個身分，兩個請求交錯時會讀到對方的身分。這裡的身分跟著呼叫走。用法：
//   vi.mock('@/lib/current-request-context', async () => ({
//     requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
//   }));
//   await callAs(rc, () => POST(request, ctx));

const caller = new AsyncLocalStorage<RequestContext>();

/** 用這個身分呼叫 route。只影響這一次呼叫，不影響同時進行的其他呼叫。 */
export const callAs = <T>(rc: RequestContext, call: () => Promise<T>): Promise<T> => caller.run(rc, call);

export async function callerRequestContext(): Promise<RequestContext> {
  const rc = caller.getStore();
  if (!rc) throw new Error('測試沒有用 callAs() 指定身分');
  return rc;
}

/** 一條 SQL 執行完之後停住，直到 resume()。 */
export interface PausedQuery {
  reached: Promise<void>;
  resume(): void;
}

export interface PausableDriver {
  driver: TxDriver;
  /** 下一條符合 `sql` 的查詢執行完之後停在交易裡。只停一次。真實 PostgreSQL 才用得到：PGlite 只有一條連線。 */
  pauseAfter(sql: RegExp): PausedQuery;
}

export function pausableDriver(base: TxDriver): PausableDriver {
  const pauses: { sql: RegExp; reach: () => void; resumed: Promise<void> }[] = [];
  return {
    pauseAfter(sql) {
      let reach!: () => void;
      let resume!: () => void;
      const reached = new Promise<void>((resolve) => (reach = resolve));
      const resumed = new Promise<void>((resolve) => (resume = resolve));
      pauses.push({ sql, reach, resumed });
      return { reached, resume };
    },
    driver: tapQueries(base, () => async (sql) => {
      const index = pauses.findIndex((p) => p.sql.test(sql));
      if (index < 0) return;
      const [pause] = pauses.splice(index, 1);
      pause.reach();
      await pause.resumed;
    }),
  };
}

/** 備資料與觀察用的 RouteDb，加上等鎖的連線數。 */
export interface ConcurrentRouteDb {
  kit: Pick<RouteDb, 'orgA' | 'orgB' | 'asOwner'>;
  driver: TxDriver;
  /** 正在等鎖的連線數。PGlite 沒有這個函式。 */
  lockWaiters?: () => Promise<number>;
  close(): Promise<void>;
}

/** 先到的停在交易裡，後到的卡在鎖上之後，放行先到的。只給真實 PostgreSQL 用。 */
export async function overlapping<A, B>(db: Pick<ConcurrentRouteDb, 'lockWaiters'>, paused: PausedQuery, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  const running = first();
  running.catch(() => {}); // 斷言之前就失敗時，不當成沒人處理的例外
  try {
    await Promise.race([paused.reached, running.then(() => Promise.reject(new Error('先到的一方沒有停在指定的查詢')))]);
    const waiting = second();
    waiting.catch(() => {});
    await vi.waitFor(async () => expect(await db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
    paused.resume();
    return await Promise.all([running, waiting]);
  } finally {
    paused.resume();
  }
}

/** 真實 PostgreSQL 版的 route 測試資料庫：連線池是 app_rw，備資料用 app_owner，和 setupRouteDb 的身分相同。整個測試檔共用一個。 */
export async function setupPgRouteDb(adminUrl: string, poolMax: number): Promise<ConcurrentRouteDb> {
  const dbh = await createPgTestDatabase(adminUrl, poolMax);
  const owner = fromPgClient(dbh.owner);
  const asOwner = async <T>(fn: (db: PGliteInterface) => Promise<T>): Promise<T> => {
    await owner.exec('SET ROLE app_owner');
    try {
      // 備資料的函式只用 query，兩種驅動的形狀相同
      return await fn(owner as unknown as PGliteInterface);
    } finally {
      await owner.exec('RESET ROLE');
    }
  };
  const kit = { orgA: newUlid(), orgB: newUlid(), asOwner };
  await asOwner(async (db) => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [kit.orgA, kit.orgB]);
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號')`, [TEST_PARTY_ID]);
  });
  const driver = pgDriver(dbh.pool);
  installTxDriver(driver);
  return {
    kit,
    driver,
    lockWaiters: () => lockWaiters(async (sql) => (await owner.query(sql)).rows),
    async close() {
      installTxDriver(undefined);
      await dbh.close();
    },
  };
}
