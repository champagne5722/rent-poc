import { NextRequest } from 'next/server';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/test-tx';
import { pgDriver } from '@/lib/pg/drivers';
import { insertRawJournal, LEDGER_TEST_TERMS, seedLedgerCase, seedLedgerMember, setCaseState } from '@/lib/pg/ledger-test-kit';
import { closeTestPool, createPgTestDatabase, createTestPool, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { ensureMember, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { RequestContext } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postRelease } from './[id]/release/route';
import { POST as postSettlement } from './[id]/settlement/route';

// 案件結束後不會再有新的帳（#1781）：真實 PostgreSQL，兩邊都走正式的 route，連線身分是 app_rw。
// PGlite 只有一條連線，測不到並行。只在有 TEST_DATABASE_URL 時執行。
//
// 怎麼固定先後：用第三條連線先鎖住一列，讓其中一個請求停在半路，等另一個也送到（或做完）才放開。程式裡沒有為測試開的洞。
// - 鎖押金台帳：入帳已通過權限檢查，還沒寫分錄。
// - 鎖稽核鏈：結案已把案件改成已結案，還沒提交。
// 判斷不靠時間：稽核鏈的鎖從寫入持有到提交，所以同一條鏈的序號就是提交的順序。

const actors = await vi.hoisted(async () => new (await import('node:async_hooks')).AsyncLocalStorage<unknown>());
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    const rc = actors.getStore();
    if (!rc) throw new Error('測試沒有指定是誰送出的');
    return rc;
  },
}));

const adminUrl = process.env.TEST_DATABASE_URL;
const ROUNDS = 20;

describe.skipIf(!adminUrl)('案件結束後不會再有新的帳：真實 PostgreSQL，走正式的 route', () => {
  let dbh: PgTestDatabase;
  let gateDb: ReturnType<typeof createTestPool>;
  const orgA = newUlid(); // 自管的屋主，也是包租業者
  const orgB = newUlid(); // 把房子包租給 orgA 的屋主
  const owner = newUlid();
  let partyId = '';
  let accountId = '';
  let kit: RouteDb;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    installTxDriver(pgDriver(dbh.pool));
    const { user, password, host, port, database } = dbh.owner;
    gateDb = createTestPool({ user, password, host, port, database, max: 2 });
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '測試帳號'), ($2, 'owner-wang@example.com', '王大明')`, [TEST_PARTY_ID, owner]);
    ({ partyId, accountId } = await seedLedgerMember(withTx, orgA));
    kit = { orgA, orgB, asOwner: (fn: (db: Client) => unknown) => fn(dbh.owner) } as unknown as RouteDb;
    await seedPracticeOrg(kit, { orgId: orgA });
    // 送出請求的人都是真的成員，角色先寫好：交易開頭會確認，改角色要等這位成員進行中的交易結束（#1789）
    for (const [orgId, who] of [[orgA, partyId], [orgA, TEST_PARTY_ID], [orgB, owner]]) await ensureMember({ orgId, partyId: who, role: 'admin' });
  });
  afterAll(async () => {
    installTxDriver(undefined);
    await closeTestPool(gateDb);
    await dbh.close();
  });

  // ---------------------------------------------------------------- 誰送出、送什麼
  const orgAdmin = (orgId: string, who: string, hasPracticeEntity = false): RequestContext =>
    ({ kind: 'org', orgId, hasPracticeEntity, userId: TEST_USER_ID, partyId: who, role: 'admin', requestId: 't' });
  const as = <T>(rc: RequestContext, fn: () => Promise<T>): Promise<T> => actors.run(rc, fn);
  const req = (payload: unknown) =>
    new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  interface Reply {
    status: number;
    code?: string;
    error?: string;
  }
  const reply = async (res: Response): Promise<Reply> => {
    const body = (await res.json()) as { code?: string; error?: string };
    return { status: res.status, ...(body.code ? { code: body.code } : {}), ...(body.error ? { error: body.error } : {}) };
  };
  const sendReceipt = (caseId: string, purpose: 'security_deposit' | 'rent' = 'security_deposit') =>
    as(orgAdmin(orgA, partyId), async () =>
      reply(await postReceipt(req({ idempotencyKey: `form-${newUlid()}`, purpose, amount: 30000, valueDate: '2026-11-08', paymentAccountId: accountId }), ctx(caseId))),
    );
  /** 沒有填未結原因：押金餘額是 0 才會成立。 */
  const sendSettlement = (caseId: string) =>
    as(orgAdmin(orgA, partyId), async () => reply(await postSettlement(req({ settledOn: '2026-01-15', note: '已在系統外結清' }), ctx(caseId))));
  const sendRelease = (caseId: string) => as(orgAdmin(orgB, owner), async () => reply(await postRelease(req({}), ctx(caseId))));

  // ---------------------------------------------------------------- 案件
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA, partyId }, fn);
  const settlingCase = () => inA((tx) => seedLedgerCase(tx, orgA, { state: 'settling' }));
  /** 屋主包租給業者、租期昨天到期的案件，已開帳：業者能登錄入帳，屋主能結束它。 */
  const endedMasterLease = async (): Promise<string> => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: orgA, kind: 'master_lease', submittedByPartyId: owner });
    const res = await as(orgAdmin(orgA, TEST_PARTY_ID, true), () =>
      createContract(req({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId })),
    );
    expect(res.status).toBe(201);
    const caseId = ((await res.json()) as { data: { case_id: string } }).data.case_id;
    await dbh.owner.query(`UPDATE org.cases SET state = 'active', term_end = ((now() AT TIME ZONE 'Asia/Taipei')::date - 1) WHERE id = $1`, [caseId]);
    await inA((tx) => openSignedCaseLedger(tx, caseId, LEDGER_TEST_TERMS));
    return caseId;
  };

  // ---------------------------------------------------------------- 先後
  /** 用管理連線鎖住一列，回傳放開的函式。 */
  const hold = async (sql: string, params: unknown[]): Promise<() => Promise<void>> => {
    const client = await gateDb.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(sql, params);
    expect(rows, '要鎖的列必須存在').toHaveLength(1);
    return async () => {
      await client.query('COMMIT');
      client.release();
    };
  };
  const holdDepositLedger = (caseId: string) => hold(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
  const holdAuditChain = () => hold(`SELECT 1 FROM audit.chain_heads WHERE chain_id = $1 FOR UPDATE`, [orgA]);
  /** 等到有 n 條連線在等鎖，或 done 先做完。 */
  const untilWaiting = async (n: number, done?: Promise<unknown>): Promise<void> => {
    let finished = false;
    void done?.then(
      () => (finished = true),
      () => (finished = true),
    );
    for (let i = 0; i < 500 && !finished; i += 1) {
      const { rows } = await dbh.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (rows[0].n >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!finished) throw new Error(`沒有等到 ${n} 條連線在等鎖`);
  };

  // ---------------------------------------------------------------- 結果
  const stateOf = async (caseId: string) => (await dbh.owner.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state;
  const journalCount = async (caseId: string) => (await dbh.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId])).rows[0].n;
  /** 結案提交之後才提交的分錄有幾筆：比較稽核鏈的序號。 */
  const journalsAfterClose = async (caseId: string) =>
    (
      await dbh.owner.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM org.ledger_journals j
           JOIN audit.events e ON e.action = 'ledger.entry' AND e.payload ->> 'journal_id' = j.id
           JOIN audit.events c ON c.chain_id = e.chain_id AND c.object_id = j.case_id AND c.action IN ('case.settlement_record', 'case.release')
          WHERE j.case_id = $1 AND e.seq > c.seq`,
        [caseId],
      )
    ).rows[0].n;

  describe('登錄入帳與系統外結算', () => {
    it('入帳已通過權限檢查、還沒寫分錄時送出結算：入帳先成立，結算照最新的押金餘額判斷', async () => {
      const caseId = await settlingCase();
      const release = await holdDepositLedger(caseId);
      const receipt = sendReceipt(caseId);
      await untilWaiting(1);
      const settlement = sendSettlement(caseId);
      await untilWaiting(2, settlement);
      await release();
      expect([(await receipt).status, await settlement]).toEqual([201, expect.objectContaining({ status: 422, code: 'unsettled_reason_required' })]);
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(['settling', 1]);
    });

    it('結算已把案件改成已結案、還沒提交時送出入帳：入帳等它提交，之後被擋下，沒有多出分錄', async () => {
      const caseId = await settlingCase();
      const release = await holdAuditChain();
      const settlement = sendSettlement(caseId);
      await untilWaiting(1);
      const receipt = sendReceipt(caseId);
      await untilWaiting(2, receipt);
      await release();
      expect((await settlement).status).toBe(201);
      expect(await receipt).toMatchObject({ status: 409, code: 'case_ended' });
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(['closed', 0]);
    });

    it('上鎖順序：案件被別的交易鎖住時，入帳在案件這一關等，還沒有鎖押金台帳', async () => {
      const caseId = await settlingCase();
      const release = await hold(`SELECT 1 FROM org.cases WHERE id = $1 FOR NO KEY UPDATE`, [caseId]);
      const receipt = sendReceipt(caseId);
      await untilWaiting(1);
      // 別的交易拿得到押金台帳的鎖。順序反過來（先鎖押金台帳、再等案件）的話，這裡會以 55P03 失敗
      await inA((tx) => tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE NOWAIT`, [caseId]));
      await release();
      expect((await receipt).status).toBe(201);
    });

    it(`不控制先後，同時送出 ${ROUNDS} 回：每一回恰好一個成立`, async () => {
      for (let round = 1; round <= ROUNDS; round += 1) {
        const caseId = await settlingCase();
        const [receipt, settlement] = await Promise.all([sendReceipt(caseId), sendSettlement(caseId)]);
        // 看代碼，不只看 409：入帳還有別的 409（例如持有人確認），那不是被結案擋下
        expect(['201/unsettled_reason_required', 'case_ended/201'], `第 ${round} 回`).toContain(`${receipt.code ?? receipt.status}/${settlement.code ?? settlement.status}`);
        expect([await stateOf(caseId), await journalCount(caseId)], `第 ${round} 回`).toEqual(settlement.status === 201 ? ['closed', 0] : ['settling', 1]);
      }
    });
  });

  describe('登錄入帳與獨立的「結束這件案件」', () => {
    it('入帳已通過權限檢查、還沒寫分錄時送出結束：入帳先提交，案件之後才結束', async () => {
      const caseId = await endedMasterLease();
      const release = await holdDepositLedger(caseId);
      const receipt = sendReceipt(caseId, 'rent');
      await untilWaiting(1);
      const ending = sendRelease(caseId);
      await untilWaiting(2, ending);
      await release();
      expect([(await receipt).status, (await ending).status]).toEqual([201, 200]);
      expect([await stateOf(caseId), await journalCount(caseId), await journalsAfterClose(caseId)]).toEqual(['closed', 1, 0]);
    });

    it('案件已改成已結案、還沒提交時送出入帳：入帳等它提交，之後被擋下，沒有多出分錄', async () => {
      const caseId = await endedMasterLease();
      const release = await holdAuditChain();
      const ending = sendRelease(caseId);
      await untilWaiting(1);
      const receipt = sendReceipt(caseId, 'rent');
      await untilWaiting(2, receipt);
      await release();
      expect((await ending).status).toBe(200);
      expect(await receipt).toMatchObject({ status: 409, code: 'case_ended' });
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(['closed', 0]);
    });

    it(`不控制先後，同時送出 ${ROUNDS} 回：沒有任何分錄在結案之後才提交`, async () => {
      for (let round = 1; round <= ROUNDS; round += 1) {
        const caseId = await endedMasterLease();
        const [receipt, ending] = await Promise.all([sendReceipt(caseId, 'rent'), sendRelease(caseId)]);
        expect(ending.status, `第 ${round} 回`).toBe(200);
        expect(['201', 'case_ended'], `第 ${round} 回`).toContain(receipt.code ?? String(receipt.status));
        expect([await journalCount(caseId), await journalsAfterClose(caseId)], `第 ${round} 回`).toEqual([receipt.status === 201 ? 1 : 0, 0]);
      }
    });
  });

  describe('資料庫自己守住：程式沒有先鎖案件，直接寫分錄', () => {
    const NOT_ENDED = { code: '23514', constraint: 'ledger_journals_case_not_ended' };
    const writeJournal = (tx: OrgTx, caseId: string) => insertRawJournal(tx, { orgId: orgA, caseId, accountId, audit: true });

    it('結算還沒提交：寫分錄的交易等它，提交後被擋下', async () => {
      const caseId = await settlingCase();
      const release = await holdAuditChain();
      const settlement = sendSettlement(caseId);
      await untilWaiting(1);
      const journal = inA((tx) => writeJournal(tx, caseId)).then(
        () => 'written',
        (error: unknown) => error,
      );
      await untilWaiting(2, journal);
      await release();
      expect((await settlement).status).toBe(201);
      expect(await journal).toMatchObject(NOT_ENDED);
      expect(await journalCount(caseId)).toBe(0);
    });

    it('分錄還沒提交：結算等它，兩個都成立時分錄一定在結案之前', async () => {
      const caseId = await settlingCase();
      let mayCommit!: () => void;
      let written!: () => void;
      const commit = new Promise<void>((resolve) => (mayCommit = resolve));
      const wrote = new Promise<void>((resolve) => (written = resolve));
      const journal = inA(async (tx) => {
        await writeJournal(tx, caseId);
        written();
        await commit;
      });
      await wrote;
      const settlement = sendSettlement(caseId);
      await untilWaiting(1);
      expect(await stateOf(caseId)).toBe('settling');
      mayCommit();
      await journal;
      expect((await settlement).status).toBe(201);
      expect(await journalsAfterClose(caseId)).toBe(0);
    });

    it('較高的交易隔離：讀的是結案之前的快照，寫分錄仍然失敗', async () => {
      const caseId = await settlingCase();
      const client = await dbh.pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
        expect((await client.query(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows).toEqual([{ state: 'settling' }]);
        expect((await sendSettlement(caseId)).status).toBe(201);
        const insert = client.query(
          `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, posted_at, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $4, now(), current_date)`,
          [newUlid(), orgA, caseId, newUlid()],
        );
        // 40001：這個交易看到的案件已被別人改過，資料庫要求整個重來，不會照舊快照放行
        await expect(insert).rejects.toMatchObject({ code: '40001' });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('同一個交易內結案並寫分錄（續約轉押金）：先後都可以；別的交易結束的案件不算', async () => {
      const [first, second, third] = [await settlingCase(), await settlingCase(), await settlingCase()];
      await inA(async (tx) => {
        await writeJournal(tx, first);
        await setCaseState(tx, first, 'closed');
        await setCaseState(tx, second, 'closed');
        await writeJournal(tx, second);
      });
      expect([await journalCount(first), await journalCount(second)]).toEqual([1, 1]);
      // 別的交易結束的案件，這個交易的記號不算數
      await inA((tx) => setCaseState(tx, third, 'closed'));
      await expect(
        inA(async (tx) => {
          const other = await seedLedgerCase(tx, orgA, { state: 'settling' });
          await setCaseState(tx, other, 'closed');
          await writeJournal(tx, third);
        }),
      ).rejects.toMatchObject(NOT_ENDED);
    });
  });
});
