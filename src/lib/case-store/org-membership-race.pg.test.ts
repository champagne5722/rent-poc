import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as putSocialHousing } from '@/app/api/cases/[id]/social-housing/route';
import { DELETE as removeMemberRoute } from '@/app/api/org/members/[userId]/route';
import { appendAudit } from '../audit';
import { buildCaseEvent } from '../cases';
import { useTxDriver as installTxDriver, withTx } from '../pg/test-tx';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { asCallerOf } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';
import { insertCaseEvent, insertCaseMember, withCaseHandlerTx, withCaseMemberTx } from './index';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 組織身分的資格要在真正動資料的那個交易裡確認，並和移除成員分得出先後：移除先成立就拒絕，寫入先成立就算數。
// 請求身分（requestContext）在另一個交易先查過，所以這裡的「身分」固定是查過的樣子，只看動資料的交易自己有沒有再確認。
// 只在真實 PostgreSQL 執行：要兩條以上的連線才分得出先後。寫入一律是正式的動作（社宅旗標的 route、案件寫入入口、移除成員的 route）。

const adminUrl = process.env.TEST_DATABASE_URL;
type OrgRc = Extract<RequestContext, { kind: 'org' }>;

describe.skipIf(!adminUrl)('組織成員的寫入和移除成員同時發生', () => {
  let dbh: PgTestDatabase;
  let orgA: string;
  let caseId: string;
  let admin: OrgRc;
  let admin2: OrgRc;
  let staff: OrgRc;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 10);
    installTxDriver(pgDriver(dbh.pool));
  }, 120_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
  });

  async function member(name: string, role: 'admin' | 'staff'): Promise<OrgRc> {
    const [userId, partyId] = [newUlid(), newUlid()];
    await dbh.owner.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, name]);
    await dbh.owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await dbh.owner.query('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), orgA, userId, role]);
    return { kind: 'org', orgId: orgA, hasPracticeEntity: false, userId, partyId, role, requestId: 't' };
  }

  beforeEach(async () => {
    orgA = newUlid();
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織')`, [orgA]);
    admin = await member('管理員', 'admin');
    admin2 = await member('第二位管理員', 'admin');
    staff = await member('員工', 'staff');
    caseId = newUlid();
    await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, title, term_start, term_end, monthly_rent, case_kind)
         VALUES ($1, $2, 'active', '並行測試', '2026-01-01', '2026-12-31', 20000, 'sublease')`,
        [caseId, orgA],
      );
      await insertCaseMember(tx, caseId, { partyId: staff.partyId, relation: 'lessor' }, new Date());
    });
  });

  const jsonRequest = (method: string, body?: unknown) => new NextRequest('http://localhost/api/x', { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  /** 正式的寫入：改社宅代管旗標。每個呼叫帶自己的身分，所以可以同時發好幾個。 */
  async function setFlag(as: OrgRc, value: boolean): Promise<number> {
    return asCallerOf(as, async () => (await putSocialHousing(jsonRequest('PUT', { value, reason: '並行測試' }), { params: Promise.resolve({ id: caseId }) })).status);
  }
  /** 正式的移除成員。 */
  async function remove(as: OrgRc, target: OrgRc): Promise<number> {
    return asCallerOf(as, async () => (await removeMemberRoute(jsonRequest('DELETE'), { params: Promise.resolve({ userId: target.userId }) })).status);
  }
  const flag = async () => (await dbh.owner.query<{ v: boolean }>('SELECT social_housing AS v FROM org.cases WHERE id = $1', [caseId])).rows[0].v;
  const changes = async () => Number((await dbh.owner.query<{ n: string }>('SELECT count(*) AS n FROM org.case_social_housing_changes WHERE case_id = $1', [caseId])).rows[0].n);
  const isMember = async (who: OrgRc) => (await dbh.owner.query('SELECT 1 FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgA, who.userId])).rows.length === 1;
  /** 這個動作過了一段時間還沒有結果（在等鎖）。 */
  async function stillWaiting(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    return !settled;
  }
  /** 另一條連線握住這件案件，讓寫入停在交易中途。回放開的函式。 */
  async function holdCase(): Promise<() => Promise<void>> {
    const c = await dbh.pool.connect();
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
    await c.query('SELECT 1 FROM org.cases WHERE id = $1 FOR UPDATE', [caseId]);
    return async () => {
      await c.query('ROLLBACK');
      c.release();
    };
  }
  /** 移除成員，停在提交之前。 */
  async function beginRemoval(target: OrgRc): Promise<{ finish(how: 'COMMIT' | 'ROLLBACK'): Promise<void> }> {
    const c = await dbh.pool.connect();
    await c.query('BEGIN');
    expect((await c.query('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgA, target.userId])).rowCount).toBe(1);
    return {
      async finish(how) {
        await c.query(how);
        c.release();
      },
    };
  }

  it('身分查過之後、開交易之前就被移除：寫入被拒絕，什麼都沒留下', async () => {
    expect(await remove(admin, staff)).toBe(200);
    expect(await setFlag(staff, true)).toBe(401);
    expect(await flag()).toBe(false);
    expect(await changes()).toBe(0);
  });

  it('移除先開始：寫入等它提交，然後被拒絕', async () => {
    const removal = await beginRemoval(staff);
    const writing = setFlag(staff, true);
    expect(await stillWaiting(writing)).toBe(true);
    await removal.finish('COMMIT');
    expect(await writing).toBe(401);
    expect(await flag()).toBe(false);
  });

  it('移除先開始但被取消：寫入照常完成', async () => {
    const removal = await beginRemoval(staff);
    const writing = setFlag(staff, true);
    expect(await stillWaiting(writing)).toBe(true);
    await removal.finish('ROLLBACK');
    expect(await writing).toBe(200);
    expect(await flag()).toBe(true);
  });

  it('寫入先開始：移除等它結束，寫入算數；之後的寫入被拒絕', async () => {
    const release = await holdCase();
    const writing = setFlag(staff, true);
    expect(await stillWaiting(writing)).toBe(true);
    const removing = remove(admin, staff);
    expect(await stillWaiting(removing)).toBe(true);
    expect(await isMember(staff)).toBe(true);
    await release();
    expect(await writing).toBe(200);
    expect(await removing).toBe(200);
    expect(await flag()).toBe(true);
    expect(await setFlag(staff, false)).toBe(401);
    expect(await flag()).toBe(true);
    expect(await changes()).toBe(1);
  });

  it('經手的組織寫入案件的入口（withCaseHandlerTx）也一樣', async () => {
    const write = () =>
      withCaseHandlerTx(staff, { caseId, action: 'inspection.record' }, async (tx) => {
        await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { relation: 'co_lessee' }), actorPartyId: staff.partyId });
        await appendAudit(tx, { action: 'case_member.add', object: { type: 'case', id: caseId }, payload: { relation: 'co_lessee' } });
      });
    const events = async () => Number((await dbh.owner.query<{ n: string }>('SELECT count(*) AS n FROM org.case_events WHERE case_id = $1', [caseId])).rows[0].n);
    await write();
    expect(await events()).toBe(1);
    const removal = await beginRemoval(staff);
    const writing = write().then(() => 'wrote', (error: Error) => error.name);
    expect(await stillWaiting(writing)).toBe(true);
    await removal.finish('COMMIT');
    expect(await writing).toBe('Unauthenticated');
    expect(await events()).toBe(1);
  });

  it('案件成員寫入的入口（withCaseMemberTx）進行中，移除成員的動作等它結束；寫入算數，之後再寫入被拒絕', async () => {
    const rc = { kind: 'party', userId: staff.userId, partyId: staff.partyId, requestId: 't' } as const;
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    const write = (wait: boolean) =>
      withCaseMemberTx(rc, { caseId, action: 'inspection.confirm' }, async (tx) => {
        await insertCaseEvent(tx, tx.caseId, { event: buildCaseEvent('member_added', new Date(), { relation: 'co_lessee' }), actorPartyId: rc.partyId });
        if (wait) {
          entered();
          await gate;
        }
        await appendAudit(tx, { action: 'case_member.add', object: { type: 'case', id: tx.caseId }, payload: { relation: 'co_lessee' } });
      });
    const events = async () => Number((await dbh.owner.query<{ n: string }>('SELECT count(*) AS n FROM org.case_events WHERE case_id = $1 AND actor_party_id = $2', [caseId, staff.partyId])).rows[0].n);
    const writing = write(true);
    await inside;
    const removing = remove(admin, staff);
    expect(await stillWaiting(removing)).toBe(true);
    release();
    await writing;
    expect(await removing).toBe(200);
    expect(await events()).toBe(1);
    await expect(write(false)).rejects.toMatchObject({ name: 'Forbidden' });
    expect(await events()).toBe(1);
  });

  it('兩位管理員同時互相移除：剛好一個成立，另一個被拒絕，不會互等也不會兩個都被移除', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [x, y] = [await member('甲', 'admin'), await member('乙', 'admin')];
      const results = await Promise.all([remove(x, y), remove(y, x)]);
      expect([...results].sort()).toEqual([200, 401]);
      expect([await isMember(x), await isMember(y)].filter(Boolean)).toHaveLength(1);
    }
  });

  it('管理員一邊寫入案件、一邊移除別人，同時自己被另一位管理員移除：都有結果，沒有互等', async () => {
    const third = await member('第三位管理員', 'admin');
    const results = await Promise.all([setFlag(admin2, true), remove(admin2, third), remove(admin, admin2), remove(third, staff), setFlag(third, true), setFlag(admin, true)]);
    // 409：旗標已經是這個值；404：對象已經不是成員。500 才是出錯（死結會是 500 或例外）
    for (const status of results) expect([200, 401, 404, 409]).toContain(status);
    expect(await isMember(admin2)).toBe(false);
  });

  it('許多次寫入和一次移除同時進行：移除成立之後才開始的寫入一筆都不成立', async () => {
    const writes: Array<Promise<{ startedAt: number; status: number }>> = [];
    let removedAt = Number.POSITIVE_INFINITY;
    const removal = (async () => {
      await new Promise((r) => setTimeout(r, 60));
      expect(await remove(admin, staff)).toBe(200);
      removedAt = performance.now();
    })();
    // 寫到移除成立之後再多五筆才停。只寫固定筆數的話，機器慢時移除還沒成立就寫完了，沒有「之後才開始」的可以驗
    let late5 = 0;
    for (let i = 0; i < 1000 && (i < 40 || late5 < 5); i += 1) {
      const startedAt = performance.now();
      if (startedAt > removedAt) late5 += 1;
      writes.push(setFlag(staff, i % 2 === 0).then((status) => ({ startedAt, status })));
      await new Promise((r) => setTimeout(r, 5));
    }
    await removal;
    const results = await Promise.all(writes);
    expect(results.every((r) => [200, 401, 409].includes(r.status))).toBe(true);
    expect(results.some((r) => r.status === 200)).toBe(true);
    const late = results.filter((r) => r.startedAt > removedAt);
    expect(late.length).toBeGreaterThan(0);
    expect(late.every((r) => r.status === 401)).toBe(true);
    // 每一筆成立的寫入都留下一筆修改紀錄，沒有多出來的
    expect(await changes()).toBe(results.filter((r) => r.status === 200).length);
  });
});
