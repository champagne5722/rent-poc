import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, markCaseSourcedPg } from '../pg/pg-database-kit';
import { markCaseSourced, setupRouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { ownerTransactions } from './case-custodies-suite';
import type { RemovedStaffEnv } from './removed-staff-suite';

// removed-staff-suite 與 name-recipients-suite 共用的測試環境：PGlite 一份、真實 PostgreSQL 一份。只給測試用。

export async function openStaffEnvPglite(): Promise<RemovedStaffEnv> {
  const kit = await setupRouteDb();
  return {
    async freshOrgs() {
      await kit.reset();
      return { orgA: kit.orgA, orgB: kit.orgB };
    },
    owner: <T,>(sql: string, params?: unknown[]) => kit.asOwner(async (db) => (await db.query<T>(sql, params)).rows),
    markSourced: (caseId) => markCaseSourced(kit, caseId),
    ownerTx: (fn) => kit.asOwner((db) => ownerTransactions((sql, params) => db.query(sql, params))(fn)),
    close: () => kit.close(),
  };
}

/** 真實 PostgreSQL。adminUrl 是 TEST_DATABASE_URL。 */
export async function openStaffEnvPg(adminUrl: string): Promise<RemovedStaffEnv> {
  const dbh = await createPgTestDatabase(adminUrl, 3);
  installTxDriver(pgDriver(dbh.pool));
  return {
    async freshOrgs() {
      const [orgA, orgB] = [newUlid(), newUlid()];
      await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [orgA, orgB]);
      return { orgA, orgB };
    },
    owner: async <T,>(sql: string, params?: unknown[]) => (await dbh.owner.query(sql, params)).rows as T[],
    ownerTx: ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows })),
    markSourced: (caseId) => markCaseSourcedPg(dbh.owner, caseId),
    close: async () => {
      installTxDriver(undefined);
      await dbh.close();
    },
  };
}
