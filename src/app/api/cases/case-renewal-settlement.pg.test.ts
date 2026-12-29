import fs from 'node:fs';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { pgDriver } from '@/lib/pg/drivers';
import { closeTestPool, createPgTestDatabase, createTestPool, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { actAs, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { DEPOSIT, ids, json, renewalRouteKit, req, today, type Seeded } from './case-renewal-settlement-test-kit';

// 續約結束上一件並轉入押金的並行（#1557）：真實 PostgreSQL，兩邊都走正式的入口，連線身分是 app_rw。
// PGlite 只有一條連線，測不到並行。只在有 TEST_DATABASE_URL 時執行。
//
// 入口：
//   每日排程         正式的計時器註冊處配 runScanTimers（/api/internal/jobs/scan-timers 驗證身分之後呼叫的同一個函式）
//   續約簽完         POST /api/mock/advance（mock 模式的簽署回報，和真的 webhook 走同一套轉移）
//   登錄入帳         POST /api/cases/[id]/receipts
//   發起退租         POST /api/cases/[id]/move-out
//
// 怎麼固定先後：用另一條管理連線先鎖住稽核鏈，讓先送出的那一個停在「已經拿到自己的鎖、寫到稽核之前」，等另一個也送到才放開。
// 程式裡沒有為測試開的洞。判斷不靠時間：等到資料庫回報有幾條連線在等鎖。
// 沒有互等：互等時資料庫會中止其中一個交易，那個請求會是 500 或排程回報失敗，下面每一項都檢查兩邊的結果。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-renewal-settlement-pg-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;
const ROUNDS = 6;

describe.skipIf(!adminUrl)('續約結束上一件的並行：真實 PostgreSQL，走正式的入口', () => {
  let dbh: PgTestDatabase;
  let gateDb: ReturnType<typeof createTestPool>;
  const orgA = newUlid();
  const orgB = newUlid();
  const kit = { orgA, orgB, asOwner: (fn: (db: Client) => unknown) => fn(dbh.owner) } as unknown as RouteDb;
  const { seed, sendForSigning, advance, sign, shiftEarlier, daily } = renewalRouteKit(() => kit);

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    installTxDriver(pgDriver(dbh.pool));
    const { user, password, host, port, database } = dbh.owner;
    gateDb = createTestPool({ user, password, host, port, database, max: 2 });
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [orgA, orgB]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號')`, [TEST_PARTY_ID]);
    actAs(orgA);
  }, 120_000);
  afterAll(async () => {
    installTxDriver(undefined);
    if (gateDb) await closeTestPool(gateDb);
    await dbh?.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------- 資料
  /** 續約已簽完、新約起租日今天到了、上一件還沒被結束的一對。簽完時起租日還沒到，所以簽完的當下不會結束。 */
  async function duePair(options: { rentShort?: number } = {}): Promise<Seeded> {
    const s = await seed(5, options);
    await sign(s);
    await shiftEarlier(s, 5);
    return { ...s, start: today() };
  }

  // ---------------------------------------------------------------- 送出
  interface Reply {
    status: number;
    code?: string;
  }
  const reply = async (res: Response): Promise<Reply> => {
    const body = await json(res);
    return { status: res.status, ...(body.code ? { code: body.code as string } : {}) };
  };
  const sendReceipt = async (s: Seeded, caseId: string, purpose: 'rent' | 'security_deposit', amount: number) =>
    reply(await postReceipt(req('POST', { idempotencyKey: `form-${newUlid()}`, purpose, amount, valueDate: today(), paymentAccountId: s.accountId }), ids(caseId)));
  const sendMoveOut = async (caseId: string) => reply(await postMoveOut(req('POST', { endReason: 'expiry' }), ids(caseId)));

  // ---------------------------------------------------------------- 先後
  /** 用管理連線鎖住稽核鏈，回傳放開的函式。稽核鏈排在上鎖順序的最後，所以被擋住的那一個已經拿到它要的其他鎖。 */
  const holdAuditChain = async (): Promise<() => Promise<void>> => {
    const client = await gateDb.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(`SELECT 1 FROM audit.chain_heads WHERE chain_id = $1 FOR UPDATE`, [orgA]);
    expect(rows, '稽核鏈必須已經存在').toHaveLength(1);
    return async () => {
      await client.query('COMMIT');
      client.release();
    };
  };
  /** 等到有 n 條連線在等鎖。done 先做完代表它沒有被擋住，照樣往下走，由後面的斷言判斷。 */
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
  const one = async <T,>(sql: string, params: unknown[]) => (await dbh.owner.query(sql, params)).rows[0] as T;
  const stateOf = async (caseId: string) => (await one<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).state;
  const depositOf = async (caseId: string) =>
    Number((await one<{ n: string }>(`SELECT coalesce(sum(credit - debit), 0)::text AS n FROM org.ledger_entries WHERE account = 'liability.deposit.' || $1`, [caseId])).n);
  const countOf = async (from: string, params: unknown[]) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`, params)).n;
  /** 結案事件、轉出、轉入、結束通知各有幾筆，與兩件案件的押金餘額。 */
  async function outcome(s: Seeded) {
    return {
      source: await stateOf(s.sourceId),
      closed: await countOf(`org.case_events WHERE case_id = $1 AND type = 'closed'`, [s.sourceId]),
      out: await countOf(`org.deposit_transfers WHERE case_id = $1 AND direction = 'out'`, [s.sourceId]),
      in: await countOf(`org.deposit_transfers WHERE case_id = $1 AND direction = 'in'`, [s.renewalId]),
      notices: await countOf(`org.notifications WHERE kind = 'case.renewal_settled' AND link_path = '/cases/' || $1`, [s.renewalId]),
      deposits: [await depositOf(s.sourceId), await depositOf(s.renewalId)],
    };
  }
  const SETTLED = { source: 'closed', closed: 1, out: 1, in: 1, notices: 1, deposits: [0, DEPOSIT] };
  const UNTOUCHED = { closed: 0, out: 0, in: 0, notices: 0, deposits: [DEPOSIT, 0] };

  describe('上鎖順序', () => {
    // src/lib/ledger/lock-order.guard.test.ts 登記的執行測試：原始碼的掃描只比文字先後，這一項確認執行時真的先在案件這一關等
    it('上鎖順序：上一件案件被別的交易鎖住時，每日排程在案件這一關等，還沒有鎖兩件的押金台帳', async () => {
      const s = await duePair();
      const holder = await gateDb.connect();
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM org.cases WHERE id = $1 FOR UPDATE`, [s.sourceId]);
      const run = daily();
      try {
        await untilWaiting(1, run);
        // 另一條連線鎖得到兩件的押金台帳：排程還沒碰它們。順序反過來（先鎖押金台帳、再等案件）的話，這裡會拿不到鎖
        const probe = await gateDb.connect();
        try {
          await probe.query('BEGIN');
          const { rows } = await probe.query(`SELECT case_id FROM org.deposit_ledgers WHERE case_id = ANY($1::text[]) FOR UPDATE NOWAIT`, [[s.sourceId, s.renewalId]]);
          expect(rows.map((r) => r.case_id)).toContain(s.sourceId);
          await probe.query('ROLLBACK');
        } finally {
          probe.release();
        }
        expect(await outcome(s)).toEqual({ source: 'active', ...UNTOUCHED });
      } finally {
        await holder.query('COMMIT');
        holder.release();
      }
      expect((await run).failures).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
    });
  });

  describe('兩次每日排程', () => {
    it('同時執行：結案、押金移轉與通知都只有一筆，兩次都沒有失敗', async () => {
      const s = await duePair();
      const runs = await Promise.all([daily(), daily()]);
      expect(runs.flatMap((r) => r.failures)).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it('第一次已經結束上一件、還沒提交時第二次開始：第二次等它提交，之後什麼都不做', async () => {
      const s = await duePair();
      const release = await holdAuditChain();
      const first = daily();
      await untilWaiting(1);
      const second = daily();
      await untilWaiting(2, second);
      await release();
      expect([...(await first).failures, ...(await second).failures]).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
    });
  });

  describe('每日排程與登錄入帳（上一件）', () => {
    it('排程已經結束上一件、還沒提交時送出押金：入帳等它提交，之後被擋下，兩件加總不變', async () => {
      const s = await duePair();
      const release = await holdAuditChain();
      const run = daily();
      await untilWaiting(1);
      const receipt = sendReceipt(s, s.sourceId, 'security_deposit', 5_000);
      await untilWaiting(2, receipt);
      await release();
      expect((await run).failures).toEqual([]);
      // 現在擋下的原因是押金台帳已結清；「結案後不得新增分錄」（#1781）併入後，先擋下的是案件已結束。兩種都是沒有記進去
      const refused = await receipt;
      expect(refused.status).toBe(409);
      expect(['deposit_settled', 'case_ended']).toContain(refused.code);
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it('最後一筆租金已經送出、還沒提交時排程開始：排程等入帳提交，看到收足就結束，不發「還有欠款」的通知', async () => {
      const s = await duePair({ rentShort: 3_000 });
      const release = await holdAuditChain();
      const receipt = sendReceipt(s, s.sourceId, 'rent', 3_000);
      await untilWaiting(1);
      const run = daily();
      await untilWaiting(2, run);
      await release();
      expect((await receipt).status).toBe(201);
      expect((await run).failures).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
      expect(await countOf(`org.notifications WHERE kind = 'case.renewal_on_hold' AND link_path = '/cases/' || $1`, [s.renewalId])).toBe(0);
    });

    it('還有欠款時排程先跑完：不結束、押金不動，通知屋主一次；之後收足，下一次排程就結束', async () => {
      const s = await duePair({ rentShort: 3_000 });
      expect((await daily()).failures).toEqual([]);
      expect(await outcome(s)).toMatchObject({ source: 'active', ...UNTOUCHED });
      expect(await countOf(`org.notifications WHERE kind = 'case.renewal_on_hold' AND link_path = '/cases/' || $1`, [s.renewalId])).toBe(1);
      expect((await sendReceipt(s, s.sourceId, 'rent', 3_000)).status).toBe(201);
      expect((await daily()).failures).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it('多收的租金（預收）已經送出、還沒提交時排程開始：排程等它提交，看到預收就不結束、押金不動', async () => {
      const s = await duePair();
      const release = await holdAuditChain();
      const receipt = sendReceipt(s, s.sourceId, 'rent', 5_000);
      await untilWaiting(1);
      const run = daily();
      await untilWaiting(2, run);
      await release();
      expect((await receipt).status).toBe(201);
      expect((await run).failures).toEqual([]);
      expect(await outcome(s)).toMatchObject({ source: 'active', ...UNTOUCHED });
    });
  });

  describe('續約簽完的當下（起租日已過）與登錄入帳（上一件）', () => {
    /** 起租日 3 天前、續約已送簽且一方已簽，只差最後的「全部簽完」。 */
    async function awaitingCompletion(options: { rentShort?: number } = {}): Promise<Seeded> {
      const s = await seed(-3, options);
      await sendForSigning(s);
      expect(await advance(s, 'signed')).toBe(200);
      return s;
    }

    it('最後一筆租金已經送出、還沒提交時簽完：簽完等入帳提交，兩邊都成功，上一件當下結束，押金轉入', async () => {
      const s = await awaitingCompletion({ rentShort: 3_000 });
      const release = await holdAuditChain();
      const receipt = sendReceipt(s, s.sourceId, 'rent', 3_000);
      await untilWaiting(1);
      const completed = advance(s, 'completed');
      await untilWaiting(2, completed);
      await release();
      expect([(await receipt).status, await completed]).toEqual([201, 200]);
      expect(await stateOf(s.renewalId)).toBe('active');
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it('簽完已經鎖住上一件、還沒提交時送出最後一筆租金：入帳等它提交，兩邊都成功；簽完當下還有欠款所以沒結束，下一次排程結束', async () => {
      const s = await awaitingCompletion({ rentShort: 3_000 });
      const release = await holdAuditChain();
      const completed = advance(s, 'completed');
      await untilWaiting(1);
      const receipt = sendReceipt(s, s.sourceId, 'rent', 3_000);
      await untilWaiting(2, receipt);
      await release();
      expect([await completed, (await receipt).status]).toEqual([200, 201]);
      expect(await stateOf(s.renewalId)).toBe('active');
      expect(await outcome(s)).toMatchObject({ source: 'active', ...UNTOUCHED });
      expect((await daily()).failures).toEqual([]);
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it(`不控制先後，同時送出 ${ROUNDS} 回：兩邊都成功，沒有互等；最後押金只轉一次`, async () => {
      for (let round = 1; round <= ROUNDS; round += 1) {
        const s = await awaitingCompletion({ rentShort: 3_000 });
        const [completed, receipt] = await Promise.all([advance(s, 'completed'), sendReceipt(s, s.sourceId, 'rent', 3_000)]);
        expect([completed, receipt.status], `第 ${round} 回`).toEqual([200, 201]);
        expect((await daily()).failures, `第 ${round} 回`).toEqual([]);
        expect(await outcome(s), `第 ${round} 回`).toEqual(SETTLED);
      }
    });
  });

  describe('每日排程與發起退租（上一件）', () => {
    it('排程已經結束上一件、還沒提交時發起退租：退租等它提交，之後被擋下（案件已結案）', async () => {
      const s = await duePair();
      const release = await holdAuditChain();
      const run = daily();
      await untilWaiting(1);
      const moveOut = sendMoveOut(s.sourceId);
      await untilWaiting(2, moveOut);
      await release();
      expect((await run).failures).toEqual([]);
      expect(await moveOut).toEqual({ status: 409, code: 'wrong_state' });
      expect(await outcome(s)).toEqual(SETTLED);
    });

    it('退租已經送出、還沒提交時排程開始：排程等它提交，看到退租中就不處理，押金留在上一件', async () => {
      const s = await duePair();
      const release = await holdAuditChain();
      const moveOut = sendMoveOut(s.sourceId);
      await untilWaiting(1);
      const run = daily();
      await untilWaiting(2, run);
      await release();
      expect((await moveOut).status).toBe(200);
      expect((await run).failures).toEqual([]);
      expect(await outcome(s)).toMatchObject({ source: 'move_out', ...UNTOUCHED });
      // 退租中的案件之後也不會被這裡結束
      expect((await daily()).failures).toEqual([]);
      expect(await outcome(s)).toMatchObject({ source: 'move_out', ...UNTOUCHED });
    });

    // 寫給併入 #1786（雙方同意提前終止）的人：它在發起退租時登記，本文是 { endReason: 'mutual_termination', terminationDate, agreedOn }。
    // 案件一樣進退租中，所以規則不用改；併入後把上面兩項各加一個用這個本文的案例。
    // 待辦登記在 case-renewal-settlement.route.test.ts：這個檔是真實 PostgreSQL 的測試檔，不得有跳過或待辦的測試。

    it(`不控制先後，同時送出 ${ROUNDS} 回：每一回恰好一個成立，不會既退租又轉走押金`, async () => {
      for (let round = 1; round <= ROUNDS; round += 1) {
        const s = await duePair();
        const [run, moveOut] = await Promise.all([daily(), sendMoveOut(s.sourceId)]);
        expect(run.failures, `第 ${round} 回`).toEqual([]);
        const result = await outcome(s);
        if (moveOut.status === 200) expect(result, `第 ${round} 回`).toMatchObject({ source: 'move_out', ...UNTOUCHED });
        else {
          expect(moveOut, `第 ${round} 回`).toEqual({ status: 409, code: 'wrong_state' });
          expect(result, `第 ${round} 回`).toEqual(SETTLED);
        }
      }
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
