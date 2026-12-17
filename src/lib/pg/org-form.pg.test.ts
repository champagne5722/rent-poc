import { describe, expect, it } from 'vitest';
import { assignOrgForm, convertOrgForm, readOrgForm } from '../org-form/test-kit';
import { pgDriver } from './drivers';
import { createPgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx } from './with-tx';

// GitHub #466：組織型態（migration 0120_titleholders_and_org_form），真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
// 行為測試在 org-form.test.ts（PGlite）。這裡只測 PGlite 做不到的事：兩條連線同時進行。
// CI 的 check 工作必須保證它真的跑到（scripts/ci/check-pg-tests-ran.mjs）。
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl) {
  describe.skip('組織型態：真實 PostgreSQL', () => {});
} else {
  describe('組織型態：真實 PostgreSQL', () => {
    it('並行指派型態只有一個成功，並行轉換只寫一筆事件', async () => {
      const dbh = await createPgTestDatabase(adminUrl, 4);
      try {
        const withTx = createWithTx(pgDriver(dbh.pool));
        const setup = async () => {
          const [org, partyId, userId] = [newUlid(), newUlid(), newUlid()];
          await dbh.owner.query(
            `SET ROLE app_owner;
             INSERT INTO control.orgs (id, name, kind) VALUES ('${org}', '屋主', 'owner');
             INSERT INTO control.parties (id, email, display_name) VALUES ('${partyId}', '${partyId.toLowerCase()}@example.com', '管理員');
             INSERT INTO control.users (id, party_id) VALUES ('${userId}', '${partyId}');
             INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ('${newUlid()}', '${org}', '${userId}', 'admin');
             RESET ROLE`,
          );
          return <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org, partyId }, fn);
        };
        const countEvents = (run: Awaited<ReturnType<typeof setup>>, action: string) =>
          run(async (tx) => (await tx.query(`SELECT 1 FROM audit.events WHERE action = $1`, [action])).rows.length);

        const runA = await setup();
        const assigned = await Promise.all(['individual', 'corporate', 'family'].map((form) => runA((tx) => assignOrgForm(tx, form))));
        expect(assigned.filter((r) => r.outcome === 'assigned')).toHaveLength(1);
        expect(assigned.filter((r) => r.outcome === 'already_assigned')).toHaveLength(2);
        expect(await countEvents(runA, 'org_form.assign')).toBe(1);
        const winner = ['individual', 'corporate', 'family'][assigned.findIndex((r) => r.outcome === 'assigned')];
        expect(await runA((tx) => readOrgForm(tx))).toBe(winner);

        const runB = await setup();
        expect(await runB((tx) => assignOrgForm(tx, 'individual'))).toEqual({ outcome: 'assigned', detail: null });
        const converted = await Promise.all([1, 2, 3].map(() => runB((tx) => convertOrgForm(tx, 'family'))));
        expect(converted.filter((r) => r.outcome === 'converted')).toHaveLength(1);
        expect(converted.filter((r) => r.detail === 'family_locked')).toHaveLength(2);
        expect(await countEvents(runB, 'org_form.convert')).toBe(1);
      } finally {
        await dbh.close();
      }
    });
  });
}
