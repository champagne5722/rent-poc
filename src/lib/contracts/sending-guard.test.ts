import { pgliteDriver } from '@/lib/pg/drivers';
import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeSendingGuard } from './sending-guard-suite';

// 送簽處理中不得改草稿，PGlite 版。真實 PostgreSQL 的版本與並行的案例在 sending-guard.pg.test.ts。
describeSendingGuard('送簽處理中不得改草稿（PGlite）', async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  const withTx = createWithTx(pgliteDriver(db));
  return {
    withTx,
    async createOrg() {
      const id = newUlid();
      await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [id]));
      return id;
    },
    async createCase(orgId) {
      const caseId = newUlid();
      const partyId = newUlid();
      await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試')`, [partyId, `${partyId.toLowerCase()}@example.com`]));
      await withTx({ kind: 'org', orgId }, (tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '測試')`, [caseId, orgId]));
      return { caseId, partyId };
    },
    close: async () => {
      await db.close();
      await testDb.close();
    },
  };
});
