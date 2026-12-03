import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '../audit/verify';
import { PLATFORM_ORG_ID } from '../auth/config';
import { createTitleholder, getTitleholder, listTitleholders, seedTranscriptTitleholder, updateTitleholder } from '../titleholders/test-kit';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// GitHub #463：所有權人在真實 PostgreSQL 上的行為。
// PGlite 只有一條連線，測不到同時修改與真實角色的權限。這裡確認：
//   1. 同一位所有權人被多個交易同時修改，版本號仍從 1 連續，沒有重號與死結，稽核鏈驗證通過。
//   2. 真實 app_rw 角色：registry 的四張表沒有直接權限，核對函式專用的新增版本入口呼叫不到。
//   3. 兩個組織與平台營運者的跨組織讀取：別的組織讀不到，營運者讀得到。
//   4. 兩個組織同時用同一個編號建立，只有一個成功，另一個回 id_taken。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('所有權人（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid()];
  const parties = [newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 16);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `管理員${i}`]);
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgs[i], userId]);
    }
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asAdmin = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asOperatorIn = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) =>
    withTx({ kind: 'operator', operatorId, orgId, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));

  it('同時修改同一位：版本號從 1 連續，沒有重號，稽核鏈驗證通過', async () => {
    const id = await asAdmin(0, async (tx) => (await createTitleholder(tx)).id);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, n) => asAdmin(0, (tx) => updateTitleholder(tx, id, { kind: 'natural_person', name: `王○${n}` }))),
    );
    expect(results.every((r) => r.outcome === 'updated' || r.outcome === 'unchanged')).toBe(true);
    const updated = results.filter((r) => r.outcome === 'updated').length;
    const { rows } = await dbh.owner.query<{ version_no: number }>(`SELECT version_no FROM registry.titleholder_versions WHERE titleholder_id = $1 ORDER BY version_no`, [id]);
    expect(rows.map((r) => r.version_no)).toEqual(Array.from({ length: updated + 1 }, (_, n) => n + 1));
    const current = await asAdmin(0, (tx) => getTitleholder(tx, id));
    expect(current?.version_no).toBe(updated + 1);
    const report = await asAdmin(0, (tx) => verifyChain(tx));
    expect(report.issues).toEqual([]);
    const { rows: events } = await dbh.owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM audit.events WHERE chain_id = $1 AND action = 'titleholder.update' AND object_id = $2`, [orgs[0], id]);
    expect(Number(events[0].n)).toBe(updated);
  });

  it('兩個組織同時用同一個編號建立：只有一個成功，另一個回 id_taken', async () => {
    const id = newUlid();
    const results = await Promise.all([
      asAdmin(0, (tx) => createTitleholder(tx, { kind: 'natural_person', name: '甲○方' }, id)),
      asAdmin(1, (tx) => createTitleholder(tx, { kind: 'natural_person', name: '乙○方' }, id)),
    ]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['created', 'id_taken']);
    const { rows } = await dbh.owner.query(`SELECT 1 FROM registry.titleholder_claims WHERE titleholder_id = $1`, [id]);
    expect(rows).toHaveLength(1);
  });

  it('真實 app_rw：四張表沒有直接權限，核對函式專用的新增版本入口呼叫不到', async () => {
    const id = await asAdmin(0, async (tx) => (await createTitleholder(tx)).id);
    for (const table of ['titleholders', 'titleholder_versions', 'titleholder_claims', 'titleholder_merges']) {
      await expect(asAdmin(0, (tx) => tx.query(`SELECT * FROM registry.${table}`)), table).rejects.toThrow(/permission denied/);
    }
    await expect(
      asAdmin(0, (tx) => tx.query(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '偽○造', NULL, NULL, NULL)`, [id])),
    ).rejects.toThrow(/permission denied/);
  });

  it('跨組織讀取：別的組織讀不到，平台營運者讀得到', async () => {
    const mine = await asAdmin(0, async (tx) => (await createTitleholder(tx)).id);
    const theirs = await asAdmin(1, async (tx) => (await createTitleholder(tx, { kind: 'natural_person', name: '乙○方' })).id);
    const unclaimed = await seedTranscriptTitleholder(dbh.owner, { kind: 'natural_person', name: '謄○本' });
    expect(await asAdmin(1, (tx) => getTitleholder(tx, mine))).toBeNull();
    expect(await asAdmin(0, (tx) => getTitleholder(tx, theirs))).toBeNull();
    expect(await asAdmin(0, (tx) => getTitleholder(tx, unclaimed))).toBeNull();
    expect((await asAdmin(1, (tx) => listTitleholders(tx))).some((r) => r.titleholder_id === mine)).toBe(false);
    expect(await asOperatorIn(orgs[1], (tx) => getTitleholder(tx, mine))).toMatchObject({ titleholder_id: mine });
    expect(await asOperatorIn(orgs[0], (tx) => getTitleholder(tx, unclaimed))).toMatchObject({ titleholder_id: unclaimed, source: 'transcript' });
  });
});
