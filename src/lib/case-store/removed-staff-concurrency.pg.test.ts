import type { PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { removeMember } from '../orgs/members';
import { useTxDriver as installTxDriver, withTx } from '../pg/test-tx';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { insertCaseMember } from './index';

// 移除成員和案件的讀寫同時發生（migration 0610）。只在真實 PostgreSQL 執行：要兩條以上的連線才分得出先後。
// 守住三件事：
// 1. 讀取先開始時，移除等那個交易結束，交易裡前後讀到的一致；移除先開始時，讀取等它提交後才回答。
// 2. 成員寫入的入口先開始時，移除要等它結束；之後的寫入被拒絕。
// 3. 移除先開始時，成員寫入的入口等它提交後被拒絕；移除被取消時照常放行。
// 正式的寫入動作（route 與兩個寫入入口）和移除成員的先後在 org-membership-race.pg.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('移除成員和案件的讀寫同時發生', () => {
  let dbh: PgTestDatabase;
  let orgA: string;
  let caseId: string;
  let admin: { userId: string; partyId: string };
  let staff: { userId: string; partyId: string };
  const open: PoolClient[] = [];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 6);
    installTxDriver(pgDriver(dbh.pool));
  }, 120_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
  });

  async function person(name: string): Promise<{ userId: string; partyId: string }> {
    const p = { userId: newUlid(), partyId: newUlid() };
    await dbh.owner.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [p.partyId, `${p.partyId.toLowerCase()}@example.com`, name]);
    await dbh.owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [p.userId, p.partyId]);
    return p;
  }

  beforeEach(async () => {
    orgA = newUlid();
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織')`, [orgA]);
    admin = await person('管理員');
    staff = await person('員工');
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin'), ($4, $2, $5, 'staff')`, [newUlid(), orgA, admin.userId, newUlid(), staff.userId]);
    caseId = newUlid();
    // 自管租賃：出租人是建約的員工，靠的是 A 組織的成員資格
    await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
         VALUES ($1, $2, 'active', 'self_managed', '並行測試', '2026-01-01', '2026-12-31', 20000, 'lease')`,
        [caseId, orgA],
      );
      await insertCaseMember(tx, caseId, { partyId: staff.partyId, relation: 'lessor' }, new Date());
    });
  });

  afterAll(async () => {
    for (const c of open) c.release(true);
  });

  /** 一條自己控制交易的連線，身分是案件成員（只設 app.party_id）或組織。 */
  async function begin(context: { partyId: string } | { orgId: string }): Promise<PoolClient> {
    const c = await dbh.pool.connect();
    open.push(c);
    await c.query('BEGIN');
    if ('partyId' in context) await c.query(`SELECT set_config('app.party_id', $1, true)`, [context.partyId]);
    else await c.query(`SELECT set_config('app.org_id', $1, true)`, [context.orgId]);
    return c;
  }
  async function end(c: PoolClient, how: 'COMMIT' | 'ROLLBACK'): Promise<void> {
    await c.query(how);
    open.splice(open.indexOf(c), 1);
    c.release();
  }
  const REMOVE = 'DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2';
  const HOLD = 'SELECT org_id, relations FROM org.lock_case_relations_of_current_party($1)';
  /** 這個動作過了一段時間還沒有結果（在等鎖）。 */
  async function stillWaiting(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    return !settled;
  }

  it('讀取先開始：移除等這個交易結束，交易裡前後讀到的一致；結束之後就讀不到', async () => {
    const reader = await begin({ partyId: staff.partyId });
    expect((await reader.query('SELECT id FROM org.cases')).rows.map((r) => r.id)).toEqual([caseId]);
    const remover = await begin({ orgId: orgA });
    const removing = remover.query(REMOVE, [orgA, staff.userId]);
    // 讀取政策第一次放行時就握住那筆成員資格，所以移除在這裡等
    expect(await stillWaiting(removing)).toBe(true);
    expect((await reader.query('SELECT id FROM org.cases')).rows).toHaveLength(1);
    expect((await reader.query('SELECT id FROM org.case_members')).rows).toHaveLength(1);
    expect((await reader.query('SELECT org.case_relations_of_current_party($1) AS r', [caseId])).rows[0].r).toEqual(['lessor']);
    await end(reader, 'COMMIT');
    expect((await removing).rowCount).toBe(1);
    await end(remover, 'COMMIT');

    const later = await begin({ partyId: staff.partyId });
    expect((await later.query('SELECT id FROM org.cases')).rows).toEqual([]);
    expect((await later.query('SELECT id FROM org.case_members')).rows).toEqual([]);
    expect((await later.query('SELECT org.case_relations_of_current_party($1) AS r', [caseId])).rows[0].r).toEqual([]);
    await end(later, 'ROLLBACK');
  });

  it('移除先開始：讀取等它提交，然後讀不到；移除被取消時照常讀得到', async () => {
    const remover = await begin({ orgId: orgA });
    expect((await remover.query(REMOVE, [orgA, staff.userId])).rowCount).toBe(1);
    const reader = await begin({ partyId: staff.partyId });
    const reading = reader.query('SELECT id FROM org.cases');
    expect(await stillWaiting(reading)).toBe(true);
    await end(remover, 'ROLLBACK');
    expect((await reading).rows).toHaveLength(1);
    await end(reader, 'ROLLBACK');

    const again = await begin({ orgId: orgA });
    expect((await again.query(REMOVE, [orgA, staff.userId])).rowCount).toBe(1);
    const second = await begin({ partyId: staff.partyId });
    const waiting = second.query('SELECT id FROM org.cases');
    expect(await stillWaiting(waiting)).toBe(true);
    await end(again, 'COMMIT');
    expect((await waiting).rows).toEqual([]);
    await end(second, 'ROLLBACK');
  });

  it('成員寫入的入口先開始：移除等它結束才成立，之後的寫入拿不到任何關係', async () => {
    const writer = await begin({ partyId: staff.partyId });
    expect((await writer.query(HOLD, [caseId])).rows).toEqual([{ org_id: orgA, relations: ['lessor'] }]);

    const remover = await begin({ orgId: orgA });
    const removing = remover.query(REMOVE, [orgA, staff.userId]);
    expect(await stillWaiting(removing)).toBe(true);
    await end(writer, 'COMMIT');
    expect((await removing).rowCount).toBe(1);
    await end(remover, 'COMMIT');

    const next = await begin({ partyId: staff.partyId });
    expect((await next.query(HOLD, [caseId])).rows).toEqual([]);
    await end(next, 'ROLLBACK');
  });

  it('移除先開始：成員寫入的入口等它提交，然後被拒絕', async () => {
    const remover = await begin({ orgId: orgA });
    expect((await remover.query(REMOVE, [orgA, staff.userId])).rowCount).toBe(1);
    const writer = await begin({ partyId: staff.partyId });
    const holding = writer.query(HOLD, [caseId]);
    expect(await stillWaiting(holding)).toBe(true);
    await end(remover, 'COMMIT');
    expect((await holding).rows).toEqual([]);
    await end(writer, 'ROLLBACK');
  });

  it('移除先開始但被取消：成員寫入的入口照常拿到關係', async () => {
    const remover = await begin({ orgId: orgA });
    await remover.query(REMOVE, [orgA, staff.userId]);
    const writer = await begin({ partyId: staff.partyId });
    const holding = writer.query(HOLD, [caseId]);
    expect(await stillWaiting(holding)).toBe(true);
    await end(remover, 'ROLLBACK');
    expect((await holding).rows).toEqual([{ org_id: orgA, relations: ['lessor'] }]);
    await end(writer, 'ROLLBACK');
  });

  it('許多次讀取和一次移除同時進行：每一次讀取要嘛在移除之前（讀得到），要嘛在之後（讀不到），移除之後不會再讀到', async () => {
    const read = () => withTx({ kind: 'party', partyId: staff.partyId }, async (tx) => (await tx.query('SELECT id FROM org.cases')).rows.length);
    let removedAt = Number.POSITIVE_INFINITY;
    const reads: Array<Promise<{ startedAt: number; n: number }>> = [];
    const removal = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      await withTx({ kind: 'org', orgId: orgA, partyId: admin.partyId, membership: 'managing' }, (tx) => removeMember(tx, { orgId: orgA, userId: admin.userId, role: 'admin' }, { userId: staff.userId }));
      removedAt = performance.now();
    })();
    for (let i = 0; i < 60; i += 1) {
      const startedAt = performance.now();
      reads.push(read().then((n) => ({ startedAt, n })));
      await new Promise((r) => setTimeout(r, 2));
    }
    await removal;
    const results = await Promise.all(reads);
    expect(results.every((r) => r.n === 0 || r.n === 1)).toBe(true);
    // 移除成立之後才開始的讀取，一筆都讀不到
    expect(results.filter((r) => r.startedAt > removedAt).every((r) => r.n === 0)).toBe(true);
    expect(await read()).toBe(0);
  });
});
