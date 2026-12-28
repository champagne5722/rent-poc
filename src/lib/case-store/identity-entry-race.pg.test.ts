import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postAbandon } from '@/app/api/cases/[id]/abandon/route';
import { GET as getCaseRoute } from '@/app/api/cases/[id]/route';
import { PUT as putSocialHousing } from '@/app/api/cases/[id]/social-housing/route';
import { GET as getContractFiles } from '@/app/api/contracts/[id]/files/route';
import { DELETE as removeMemberRoute, PATCH as changeRoleRoute } from '@/app/api/org/members/[userId]/route';
import { POST as postTenantRepair } from '@/app/api/tenant/cases/[id]/repairs/route';
import { createContract } from '../contracts';
import { pausableDriver, type PausableDriver, type PausedQuery } from '../pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { asCallerOf } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgRole, RequestContext } from '../request-context';
import type { ContractFields } from '../types';
import { insertCaseMember } from './index';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 人員身分動資料的交易，和移除成員、改角色同時發生（議題 #1789 第二次退回後的定案）。
// 請求身分在另一個交易先查過，這裡的身分固定是查過的樣子；只看動資料的交易自己怎麼確認。
// 只在真實 PostgreSQL 執行：要兩條以上的連線才分得出先後。讀寫、移除與改角色一律是正式的 route。

const adminUrl = process.env.TEST_DATABASE_URL;
type OrgRc = Extract<RequestContext, { kind: 'org' }>;
type PartyRc = Extract<RequestContext, { kind: 'party' }>;
interface Reply {
  status: number;
  body: string;
}

describe.skipIf(!adminUrl)('人員身分的讀寫和移除成員、改角色同時發生', () => {
  let dbh: PgTestDatabase;
  let pausable: PausableDriver;
  let orgA: string;
  let orgB: string;
  let admin: OrgRc;
  let staff: OrgRc;
  const pauses: PausedQuery[] = [];
  /** 下一條符合的查詢執行完之後停在交易裡。測試失敗時也會放行，連線才收得掉。 */
  const pauseAfter = (sql: RegExp): PausedQuery => {
    const paused = pausable.pauseAfter(sql);
    pauses.push(paused);
    return paused;
  };
  afterEach(() => {
    for (const paused of pauses.splice(0)) paused.resume();
  });

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 10);
    pausable = pausableDriver(pgDriver(dbh.pool));
    installTxDriver(pausable.driver);
  }, 120_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
  });

  async function person(name: string): Promise<{ userId: string; partyId: string }> {
    const [userId, partyId] = [newUlid(), newUlid()];
    await dbh.owner.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, name]);
    await dbh.owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    return { userId, partyId };
  }
  async function join(who: { userId: string; partyId: string }, orgId: string, role: OrgRole): Promise<OrgRc> {
    await dbh.owner.query('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), orgId, who.userId, role]);
    return { kind: 'org', orgId, hasPracticeEntity: false, userId: who.userId, partyId: who.partyId, role, requestId: 't' };
  }
  const member = async (name: string, role: OrgRole, orgId = orgA): Promise<OrgRc> => join(await person(name), orgId, role);

  beforeEach(async () => {
    [orgA, orgB] = [newUlid(), newUlid()];
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [orgA, orgB]);
    admin = await member('管理員', 'admin');
    staff = await member('員工', 'staff');
  });

  /** 直接準備一件案件。`lessor`、`lessee` 是成員列的當事人。 */
  async function seedCase(input: { kind: 'lease' | 'sublease' | 'master_lease'; state?: string; lessor?: string; lessee?: string }): Promise<string> {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
         VALUES ($1, $2, $3, $4, '並行測試', '2026-01-01', '2026-12-31', 20000, $5)`,
        [caseId, orgA, input.state ?? 'active', input.kind === 'lease' ? 'self_managed' : null, input.kind],
      );
      if (input.lessor) await insertCaseMember(tx, caseId, { partyId: input.lessor, relation: 'lessor' }, new Date());
      if (input.lessee) await insertCaseMember(tx, caseId, { partyId: input.lessee, relation: 'lessee' }, new Date());
    });
    return caseId;
  }

  const jsonRequest = (method: string, body?: unknown) => new NextRequest('http://localhost/api/x', { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
  const reply = async (res: Response): Promise<Reply> => ({ status: res.status, body: await res.text() });
  const call = (as: RequestContext, run: () => Promise<Response>): Promise<Reply> => asCallerOf(as, async () => reply(await run()));

  const readCase = (as: RequestContext, caseId: string) => call(as, () => getCaseRoute(jsonRequest('GET'), { params: Promise.resolve({ id: caseId }) }));
  const readFiles = (as: RequestContext, contractId: string) => call(as, () => getContractFiles(jsonRequest('GET'), { params: Promise.resolve({ id: contractId }) }));
  const setFlag = (as: OrgRc, caseId: string, value: boolean) => call(as, () => putSocialHousing(jsonRequest('PUT', { value, reason: '並行測試' }), { params: Promise.resolve({ id: caseId }) }));
  const abandon = (as: OrgRc, caseId: string) => call(as, () => postAbandon(jsonRequest('POST', {}), { params: Promise.resolve({ id: caseId }) }));
  const reportRepair = (as: PartyRc, caseId: string) => call(as, () => postTenantRepair(jsonRequest('POST', { description: '水龍頭漏水' }), { params: Promise.resolve({ id: caseId }) }));
  const remove = (as: OrgRc, target: { userId: string }) => call(as, () => removeMemberRoute(jsonRequest('DELETE'), { params: Promise.resolve({ userId: target.userId }) }));
  const changeRole = (as: OrgRc, target: { userId: string }, role: OrgRole) => call(as, () => changeRoleRoute(jsonRequest('PATCH', { role }), { params: Promise.resolve({ userId: target.userId }) }));

  const roleOf = async (who: { userId: string }, orgId = orgA) => (await dbh.owner.query<{ role: string }>('SELECT role FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgId, who.userId])).rows[0]?.role ?? null;
  const flagOf = async (caseId: string) => (await dbh.owner.query<{ v: boolean }>('SELECT social_housing AS v FROM org.cases WHERE id = $1', [caseId])).rows[0].v;
  const stateOf = async (caseId: string) => (await dbh.owner.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId])).rows[0].state;
  const repairsOf = async (caseId: string) => Number((await dbh.owner.query<{ n: string }>('SELECT count(*) AS n FROM org.repair_records WHERE case_id = $1', [caseId])).rows[0].n);

  /** 這個動作過了一段時間還沒有結果（在等鎖）。 */
  async function stillWaiting(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    return !settled;
  }
  /** 另一條連線做一件事，停在提交之前。 */
  async function uncommitted(sql: string, params: unknown[]): Promise<{ finish(how: 'COMMIT' | 'ROLLBACK'): Promise<void> }> {
    const c = await dbh.pool.connect();
    await c.query('BEGIN');
    expect((await c.query(sql, params)).rowCount).toBe(1);
    return {
      async finish(how) {
        await c.query(how);
        c.release();
      },
    };
  }
  const beginRemoval = (target: { userId: string }) => uncommitted('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgA, target.userId]);
  const beginDemotion = (target: { userId: string }) => uncommitted(`UPDATE control.org_memberships SET role = 'viewer' WHERE org_id = $1 AND user_id = $2`, [orgA, target.userId]);

  describe('讀取途中被移出組織', () => {
    it('以別的組織身分讀原組織的案件，讀到一半原組織移除他：移除等這次讀取結束，讀到的是完整的結果；之後和案件不存在相同', async () => {
      // 這個人同時是 A 與 B 的成員，用 B 的身分讀；案件在 A，他是自管租賃的出租人（靠 A 的在職身分）
      const asB = await join(staff, orgB, 'admin');
      const caseId = await seedCase({ kind: 'lease', lessor: staff.partyId });
      const whole = await readCase(asB, caseId);
      expect(whole.status).toBe(200);

      const paused = pauseAfter(/SELECT 1 FROM org\.cases WHERE id = \$1/);
      const reading = readCase(asB, caseId);
      await paused.reached;
      const removing = remove(admin, staff);
      const waited = await stillWaiting(removing);
      paused.resume();
      const read = await reading;
      expect((await removing).status).toBe(200);
      expect(waited).toBe(true);
      expect(read).toEqual(whole);

      const missing = await readCase(asB, newUlid());
      expect(missing.status).toBe(404);
      expect(await readCase(asB, caseId)).toEqual(missing);
    });

    it('讀合約的文件清單：第一段讀取通過之後被移除，回應不是完整的結果就是一般的拒絕，不會是伺服器錯誤', async () => {
      const contractId = await withTx({ kind: 'org', orgId: orgA }, (tx) =>
        createContract(tx, {
          property_id: null,
          contract_type: 'sublease',
          fields: { routing: { caseKind: 'sublease', brokerMediated: false }, landlordName: '', landlordEmail: '', tenantName: '王租客', tenantEmail: 'tenant@example.com' } as unknown as ContractFields,
        }),
      );
      expect(await readFiles(staff, contractId)).toEqual({ status: 200, body: JSON.stringify({ data: [] }) });

      const paused = pauseAfter(/FROM org\.contracts WHERE id = \$1 AND org_id = \$2/);
      const reading = readFiles(staff, contractId);
      await paused.reached;
      const removing = remove(admin, staff);
      expect(await stillWaiting(removing)).toBe(true);
      paused.resume();
      const read = await reading;
      expect((await removing).status).toBe(200);
      expect(read).toEqual({ status: 200, body: JSON.stringify({ data: [] }) });
      expect((await readFiles(staff, contractId)).status).toBe(401);
    });
  });

  describe('角色和請求當下不同', () => {
    let caseId: string;
    beforeEach(async () => {
      caseId = await seedCase({ kind: 'sublease', lessor: staff.partyId });
    });

    it('請求當下是業務人員，動資料之前被改成唯讀：寫入被拒絕，什麼都沒留下', async () => {
      expect((await changeRole(admin, staff, 'viewer')).status).toBe(200);
      expect((await setFlag(staff, caseId, true)).status).toBe(401);
      expect(await flagOf(caseId)).toBe(false);
    });

    it('管理員被改成唯讀之後，他手上那個移除別人的請求被拒絕，對方還在', async () => {
      const admin2 = await member('第二位管理員', 'admin');
      const third = await member('第三位成員', 'staff');
      expect((await changeRole(admin, admin2, 'viewer')).status).toBe(200);
      expect((await remove(admin2, third)).status).toBe(401);
      expect((await changeRole(admin2, third, 'admin')).status).toBe(401);
      expect(await roleOf(third)).toBe('staff');
    });

    it('兩位管理員同時把對方改成唯讀：剛好一個成立，另一個被拒絕', async () => {
      for (let round = 0; round < 5; round += 1) {
        const [x, y] = [await member('甲', 'admin'), await member('乙', 'admin')];
        const results = await Promise.all([changeRole(x, y, 'viewer'), changeRole(y, x, 'viewer')]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
        expect([await roleOf(x), await roleOf(y)].sort()).toEqual(['admin', 'viewer']);
      }
    });

    it('改角色先開始：寫入等它提交，然後被拒絕；改角色被取消時寫入照常完成', async () => {
      const demotion = await beginDemotion(staff);
      const writing = setFlag(staff, caseId, true);
      expect(await stillWaiting(writing)).toBe(true);
      await demotion.finish('COMMIT');
      expect((await writing).status).toBe(401);
      expect(await flagOf(caseId)).toBe(false);

      const other = await member('另一位員工', 'staff');
      const cancelled = await beginDemotion(other);
      const kept = setFlag(other, caseId, true);
      expect(await stillWaiting(kept)).toBe(true);
      await cancelled.finish('ROLLBACK');
      expect((await kept).status).toBe(200);
      expect(await flagOf(caseId)).toBe(true);
    });

    it('寫入先開始：改角色等它結束，寫入算數；之後用舊角色的寫入被拒絕', async () => {
      const paused = pauseAfter(/UPDATE org\.cases SET social_housing/);
      const writing = setFlag(staff, caseId, true);
      await paused.reached;
      const demoting = changeRole(admin, staff, 'viewer');
      expect(await stillWaiting(demoting)).toBe(true);
      expect(await roleOf(staff)).toBe('staff');
      paused.resume();
      expect((await writing).status).toBe(200);
      expect((await demoting).status).toBe(200);
      expect(await flagOf(caseId)).toBe(true);
      expect((await setFlag(staff, caseId, false)).status).toBe(401);
      expect(await flagOf(caseId)).toBe(true);
    });
  });

  describe('經手的組織寫入案件（放棄案件）', () => {
    let caseId: string;
    beforeEach(async () => {
      caseId = await seedCase({ kind: 'sublease', state: 'draft' });
    });

    it('移除先開始：放棄等它提交，然後被拒絕，案件不變', async () => {
      const removal = await beginRemoval(staff);
      const writing = abandon(staff, caseId);
      expect(await stillWaiting(writing)).toBe(true);
      await removal.finish('COMMIT');
      expect((await writing).status).toBe(401);
      expect(await stateOf(caseId)).toBe('draft');
    });

    it('放棄先開始：移除等它結束，放棄算數；之後的寫入被拒絕', async () => {
      const other = await seedCase({ kind: 'sublease', state: 'draft' });
      const paused = pauseAfter(/UPDATE org\.cases SET state/);
      const writing = abandon(staff, caseId);
      await paused.reached;
      const removing = remove(admin, staff);
      expect(await stillWaiting(removing)).toBe(true);
      paused.resume();
      expect((await writing).status).toBe(200);
      expect((await removing).status).toBe(200);
      expect(await stateOf(caseId)).toBe('aborted');
      expect((await abandon(staff, other)).status).toBe(401);
      expect(await stateOf(other)).toBe('draft');
    });
  });

  describe('案件成員寫入別的組織的資料（包租業者的簽署人以承租人身分報修）', () => {
    let caseId: string;
    let tenant: PartyRc;
    beforeEach(async () => {
      // 包租案件的承租人是業者的簽署人，靠 A 的在職身分
      caseId = await seedCase({ kind: 'master_lease', lessee: staff.partyId });
      tenant = { kind: 'party', userId: staff.userId, partyId: staff.partyId, requestId: 't' };
    });

    it('移除先開始：報修等它提交，然後和案件不存在相同，沒有留下紀錄', async () => {
      expect((await reportRepair(tenant, caseId)).status).toBe(201);
      const removal = await beginRemoval(staff);
      const writing = reportRepair(tenant, caseId);
      expect(await stillWaiting(writing)).toBe(true);
      await removal.finish('COMMIT');
      expect(await writing).toEqual(await reportRepair(tenant, newUlid()));
      expect(await repairsOf(caseId)).toBe(1);
    });

    it('報修先開始：移除等它結束，報修算數；之後的報修和案件不存在相同', async () => {
      const paused = pauseAfter(/INSERT INTO org\.repair_records/);
      const writing = reportRepair(tenant, caseId);
      await paused.reached;
      const removing = remove(admin, staff);
      expect(await stillWaiting(removing)).toBe(true);
      paused.resume();
      expect((await writing).status).toBe(201);
      expect((await removing).status).toBe(200);
      expect(await repairsOf(caseId)).toBe(1);
      expect(await reportRepair(tenant, caseId)).toEqual(await reportRepair(tenant, newUlid()));
      expect(await repairsOf(caseId)).toBe(1);
    });
  });
});
