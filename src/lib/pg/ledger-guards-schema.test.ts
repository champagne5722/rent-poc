import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALL_STATES, TERMINAL_CASE_STATES } from '../access/actions/rules';
import { LEASE_CASE_STATES } from '../cases';
import { pgliteDriver } from './drivers';
import { seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from './ledger-test-kit';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：migration 0620（盤點）與 0621（第一階段的防線）。寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的規則，不經應用程式的檢查。
// 第一階段必須和 #1721 之前的程式並存（migration 在流量切換之前執行），「舊版程式的寫法仍然能用」也在這裡驗。
// 第二階段（db/staged/ledger_guards_phase2.sql）在 ledger-guards-phase2.test.ts，並行的行為在 ledger-guards.pg.test.ts。

describe('帳務的資料庫防線，第一階段（migration 0620、0621）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  const newCase = (state = 'active') => inOrg((tx) => seedLedgerCase(tx, org.orgId, { state }));

  /** 寫一筆借貸相等的分錄。 */
  async function writeJournal(tx: OrgTx, caseId: string, amount = 100): Promise<string> {
    const journalId = newUlid();
    await tx.query(
      `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
       VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`,
      [journalId, org.orgId, caseId],
    );
    await tx.query(
      `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
         ($1, $2, $3, $4, 1, $5, $7, 0), ($6, $2, $3, $4, 2, 'income.rent.' || $3, 0, $7)`,
      [newUlid(), org.orgId, caseId, journalId, `asset.bank.${org.accountId}`, newUlid(), amount],
    );
    return journalId;
  }
  const journalCount = async (caseId: string) =>
    (await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]))).rows[0].n;
  const periodId = async (caseId: string, key: string) =>
    (await inOrg((tx) => tx.query<{ id: string }>(`SELECT id FROM org.receivable_periods WHERE case_id = $1 AND period_key = $2`, [caseId, key]))).rows[0].id;
  const allocate = (tx: OrgTx, caseId: string, period: string, amount: number) => {
    const id = newUlid();
    return tx
      .query(`INSERT INTO org.receipt_allocations (id, org_id, case_id, period_id, source, source_id, amount) VALUES ($1, $2, $3, $4, 'receipt', $1, $5)`, [id, org.orgId, caseId, period, amount])
      .then(() => id);
  };
  const invalidate = (tx: OrgTx, allocationId: string) => tx.query(`UPDATE org.receipt_allocations SET active = false, invalidated_at = now() WHERE id = $1`, [allocationId]);
  const cancelPeriod = (tx: OrgTx, period: string) => tx.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1`, [period]);

  it('控制組：測試連線是 app_rw', async () => {
    expect((await db.query<{ u: string }>('SELECT current_user AS u')).rows[0].u).toBe('app_rw');
  });

  describe('已結束的案件不得新增分錄', () => {
    it('別的交易結束案件之後：分錄被擋下', async () => {
      const caseId = await newCase('settling');
      await inOrg((tx) => setCaseState(tx, caseId, 'closed'));
      await expect(inOrg((tx) => writeJournal(tx, caseId))).rejects.toThrow(/案件已結束，不得新增分錄/);
      expect(await journalCount(caseId)).toBe(0);
    });

    it('建立時就是已結束的案件：之後的交易寫分錄被擋下', async () => {
      const caseId = await newCase('closed');
      await expect(inOrg((tx) => writeJournal(tx, caseId))).rejects.toThrow(/案件已結束，不得新增分錄/);
    });

    it('終態的清單和動作表的 TERMINAL_CASE_STATES 相同：每一種租賃案件狀態，終態擋下，其餘放行', async () => {
      for (const state of LEASE_CASE_STATES) {
        const caseId = await newCase(state);
        const attempt = inOrg((tx) => writeJournal(tx, caseId));
        if (TERMINAL_CASE_STATES.includes(state)) await expect(attempt, state).rejects.toThrow(/案件已結束/);
        else await expect(attempt, state).resolves.toBeTruthy();
      }
    });

    it('委託管理案件的終態（terminated、expired）也擋下', async () => {
      for (const state of ALL_STATES.filter((s) => !(LEASE_CASE_STATES as readonly string[]).includes(s))) {
        const caseId = newUlid();
        await inOrg((tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`, [caseId, org.orgId, state]));
        expect(TERMINAL_CASE_STATES, state).toContain(state);
        await expect(inOrg((tx) => writeJournal(tx, caseId)), state).rejects.toThrow(/案件已結束/);
      }
    });

    it('同一個交易先寫分錄再結束案件：不擋（PR #1715 續約結束的順序）', async () => {
      const caseId = await newCase('active');
      await inOrg(async (tx) => {
        await writeJournal(tx, caseId);
        await setCaseState(tx, caseId, 'closed');
      });
      expect(await journalCount(caseId)).toBe(1);
    });

    it('同一個交易先結束案件再寫分錄：不擋；交易結束後再寫就擋下', async () => {
      const caseId = await newCase('active');
      await inOrg(async (tx) => {
        await setCaseState(tx, caseId, 'closed');
        await writeJournal(tx, caseId);
        await writeJournal(tx, caseId);
      });
      expect(await journalCount(caseId)).toBe(2);
      await expect(inOrg((tx) => writeJournal(tx, caseId))).rejects.toThrow(/案件已結束/);
    });

    it('同一個交易結束兩件案件：兩件都能寫分錄', async () => {
      const [first, second] = [await newCase(), await newCase()];
      await inOrg(async (tx) => {
        await setCaseState(tx, first, 'closed');
        await setCaseState(tx, second, 'closed');
        await writeJournal(tx, first);
        await writeJournal(tx, second);
      });
      expect([await journalCount(first), await journalCount(second)]).toEqual([1, 1]);
    });

    it('SAVEPOINT 內結束案件並寫分錄，釋放後仍在同一個交易：不擋', async () => {
      const caseId = await newCase();
      await inOrg(async (tx) => {
        await tx.query('SAVEPOINT s');
        await setCaseState(tx, caseId, 'closed');
        await tx.query('RELEASE SAVEPOINT s');
        await writeJournal(tx, caseId);
      });
      expect(await journalCount(caseId)).toBe(1);
    });

    it('SAVEPOINT 內結束案件又回滾：案件沒有結束，記號也跟著消失', async () => {
      const [rolledBack, closedBefore] = [await newCase(), await newCase('closed')];
      await inOrg(async (tx) => {
        await tx.query('SAVEPOINT s');
        await setCaseState(tx, rolledBack, 'closed');
        await tx.query('ROLLBACK TO SAVEPOINT s');
        const { rows } = await tx.query<{ v: string }>(`SELECT coalesce(current_setting('app.ledger_ending', true), '') AS v`);
        expect(rows[0].v).toBe('');
        await writeJournal(tx, rolledBack);
      });
      expect(await journalCount(rolledBack)).toBe(1);
      await expect(inOrg((tx) => writeJournal(tx, closedBefore))).rejects.toThrow(/案件已結束/);
    });

    it('自己設定記號沒有用：記號帶交易編號，對不上就擋下', async () => {
      const caseId = await newCase('closed');
      await expect(
        inOrg(async (tx) => {
          await tx.query(`SELECT set_config('app.ledger_ending', '1:' || $1, true)`, [caseId]);
          await writeJournal(tx, caseId);
        }),
      ).rejects.toThrow(/案件已結束/);
    });

    it('案件在終態之間不會再被當成「這個交易結束的」：已結束的案件改別的欄位，不留記號', async () => {
      const caseId = await newCase('closed');
      await expect(
        inOrg(async (tx) => {
          await tx.query(`UPDATE org.cases SET state = 'closed', title = '改標題' WHERE id = $1`, [caseId]);
          await writeJournal(tx, caseId);
        }),
      ).rejects.toThrow(/案件已結束/);
    });

    it('案件不存在時仍由外鍵擋下', async () => {
      await expect(inOrg((tx) => writeJournal(tx, newUlid()))).rejects.toThrow(/foreign key/i);
    });
  });

  describe('配置寫入時期別必須生效', () => {
    it('期別已取消：配置被擋下', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => cancelPeriod(tx, period));
      await expect(inOrg((tx) => allocate(tx, caseId, period, 100))).rejects.toThrow(/應收期別已取消，不得再配置/);
    });

    it('已取消的期別改 overdue_at 之類的欄位不受影響', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => cancelPeriod(tx, period));
      await expect(inOrg((tx) => tx.query(`UPDATE org.receivable_periods SET overdue_at = now() WHERE id = $1`, [period]))).resolves.toBeTruthy();
    });
  });

  describe('每一期的有效配置合計不得超過應收金額', () => {
    it('剛好等於應收可以，多 1 元擋下', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      await inOrg((tx) => allocate(tx, caseId, period, 20000));
      await inOrg((tx) => allocate(tx, caseId, period, 10000));
      await expect(inOrg((tx) => allocate(tx, caseId, period, 1))).rejects.toThrow(/配置合計超過應收金額：應收 30000，已配置 30000，這一筆 1/);
    });

    it('一筆就超過應收：擋下', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      await expect(inOrg((tx) => allocate(tx, caseId, period, 30001))).rejects.toThrow(/配置合計超過應收金額/);
    });

    it('失效的配置不計入', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      const first = await inOrg((tx) => allocate(tx, caseId, period, 30000));
      await inOrg((tx) => invalidate(tx, first));
      await expect(inOrg((tx) => allocate(tx, caseId, period, 30000))).resolves.toBeTruthy();
    });

    it('同一個交易內的兩筆也一起算', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      await expect(
        inOrg(async (tx) => {
          await allocate(tx, caseId, period, 20000);
          await allocate(tx, caseId, period, 20000);
        }),
      ).rejects.toThrow(/配置合計超過應收金額/);
    });
  });

  describe('入帳日不得晚於今天', () => {
    const insertReceipt = (tx: OrgTx, caseId: string, journalId: string, dayOffset: number) =>
      tx.query(
        `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
         VALUES ($1, $2, $3, 'rent', 100, (now() AT TIME ZONE 'Asia/Taipei')::date + $6::int, $4, 'manual', $1, $5)`,
        [newUlid(), org.orgId, caseId, org.accountId, journalId, dayOffset],
      );

    it('今天可以，明天擋下', async () => {
      const caseId = await newCase();
      await expect(inOrg(async (tx) => insertReceipt(tx, caseId, await writeJournal(tx, caseId), 0))).resolves.toBeTruthy();
      await expect(inOrg(async (tx) => insertReceipt(tx, caseId, await writeJournal(tx, caseId), 1))).rejects.toThrow(/入帳日不得晚於今天/);
    });

    it('以前的日期可以（補登）', async () => {
      const caseId = await newCase();
      await expect(inOrg(async (tx) => insertReceipt(tx, caseId, await writeJournal(tx, caseId), -3650))).resolves.toBeTruthy();
    });
  });

  describe('舊版程式（#1721 之前）的寫法在第一階段仍然能用', () => {
    it('舊版的取消應收期別：期別上還有有效配置，直接改狀態，不被擋下', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => allocate(tx, caseId, period, 30000));
      // 舊版 src/lib/case-ledger/open.ts 的語句原樣
      await inOrg((tx) => tx.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1 AND state = 'active'`, [period]));
      const { rows } = await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.receivable_periods WHERE id = $1`, [period]));
      expect(rows[0].state).toBe('cancelled');
    });

    it('舊版的入帳確認：只鎖押金台帳、不鎖案件，照舊版的順序寫分錄、入帳確認與配置', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      await inOrg(async (tx) => {
        await tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
        const journalId = await writeJournal(tx, caseId, 30000);
        await tx.query(
          `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
           VALUES ($1, $2, $3, 'rent', 30000, '2026-11-08', $4, 'manual', $1, $5)`,
          [newUlid(), org.orgId, caseId, org.accountId, journalId],
        );
        await allocate(tx, caseId, period, 30000);
      });
      expect(await journalCount(caseId)).toBe(1);
    });
  });

  describe('org.ledger_guard_violations()：既有資料的盤點', () => {
    const violations = async () =>
      Object.fromEntries((await inOrg((tx) => tx.query<{ category: string; n: string }>(`SELECT category, n::text AS n FROM org.ledger_guard_violations()`))).rows.map((r) => [r.category, Number(r.n)]));
    const CLEAN = {
      allocation_on_cancelled_period: 0,
      period_over_allocated: 0,
      receipt_dated_in_future: 0,
      deposit_balance_over_expected: 0,
      journal_after_case_ended: 0,
      journal_near_case_end: 0,
      journal_in_ended_case_without_end_event: 0,
    };
    /** 規則上線前留下的資料：關掉觸發器寫入。只有超級使用者做得到。 */
    const asLegacy = (fn: () => Promise<void>) =>
      asRole(db, 'postgres', async () => {
        await db.exec(`SET session_replication_role = replica`);
        try {
          await fn();
        } finally {
          await db.exec(`SET session_replication_role = origin`);
        }
      });
    /** 押金的分錄：正數是收（貸押金），負數是退（借押金）。 */
    const depositJournal = async (caseId: string, amount: number) => {
      const journalId = newUlid();
      const [debit, credit] = amount > 0 ? [`asset.bank.${org.accountId}`, `liability.deposit.${caseId}`] : [`liability.deposit.${caseId}`, `asset.bank.${org.accountId}`];
      await inOrg(async (tx) => {
        await tx.query(
          `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, $4, $1, '2026-11-08')`,
          [journalId, org.orgId, caseId, amount > 0 ? 'receipt_confirmed' : 'deposit_returned'],
        );
        await tx.query(
          `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, $5, $7, 0), ($6, $2, $3, $4, 2, $8, 0, $7)`,
          [newUlid(), org.orgId, caseId, journalId, debit, newUlid(), Math.abs(amount), credit],
        );
      });
    };
    /** 案件結束的事件，時間是幾秒前。 */
    const endCase = (caseId: string, secondsAgo: number) =>
      asLegacy(async () => {
        await db.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
        await db.query(
          `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, occurred_at, created_at)
           VALUES ($1, $2, $3, 'closed', 'settling', 'closed', now() - $4 * interval '1 second', now() - $4 * interval '1 second')`,
          [newUlid(), org.orgId, caseId, secondsAgo],
        );
      });
    /** 把分錄的登錄時間改成幾秒前（觸發器擋下一般的修改，只有盤點的測試需要）。 */
    const backdateJournals = (caseId: string, secondsAgo: number) =>
      asLegacy(async () => {
        await db.query(`UPDATE org.ledger_journals SET posted_at = now() - $2 * interval '1 second' WHERE case_id = $1`, [caseId, secondsAgo]);
      });

    it('每一類標明數得準或只能估計', async () => {
      const { rows } = await inOrg((tx) => tx.query<{ category: string; certainty: string }>(`SELECT category, certainty FROM org.ledger_guard_violations() ORDER BY category`));
      expect(Object.fromEntries(rows.map((r) => [r.category, r.certainty]))).toEqual({
        allocation_on_cancelled_period: 'exact',
        period_over_allocated: 'exact',
        receipt_dated_in_future: 'exact',
        deposit_balance_over_expected: 'exact',
        journal_after_case_ended: 'exact',
        journal_near_case_end: 'estimate',
        journal_in_ended_case_without_end_event: 'estimate',
      });
    });

    it('乾淨的資料：每一類都是 0', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-11');
      await inOrg((tx) => allocate(tx, caseId, period, 30000));
      await depositJournal(caseId, 60000);
      expect(await violations()).toEqual(CLEAN);
    });

    it('數得出規則上線前留下的不符資料，而且只數自己組織的', async () => {
      const caseId = await newCase();
      const [nov, dec] = [await periodId(caseId, '2026-11'), await periodId(caseId, '2026-12')];
      const journalId = await inOrg((tx) => writeJournal(tx, caseId));
      await inOrg((tx) => allocate(tx, caseId, dec, 30000));
      await asLegacy(async () => {
        // 已取消的期別上還有有效配置（#1721 第 1 項留下的樣子）
        await db.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1`, [dec]);
        // 配置合計超過應收
        await db.query(`INSERT INTO org.receipt_allocations (id, org_id, case_id, period_id, source, source_id, amount) VALUES ($1, $2, $3, $4, 'receipt', 'X', 30001)`, [newUlid(), org.orgId, caseId, nov]);
        // 入帳日在登錄日之後
        await db.query(
          `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
           VALUES ($1, $2, $3, 'rent', 100, '2099-01-01', $4, 'manual', 'legacy', $5)`,
          [newUlid(), org.orgId, caseId, org.accountId, journalId],
        );
      });
      expect(await violations()).toEqual({ ...CLEAN, allocation_on_cancelled_period: 1, period_over_allocated: 1, receipt_dated_in_future: 1 });

      const other = await seedLedgerOrg(db, withTx);
      const seenByOther = await withTx({ kind: 'org', orgId: other.orgId }, (tx) => tx.query<{ n: string }>(`SELECT sum(n)::text AS n FROM org.ledger_guard_violations()`));
      expect(Number(seenByOther.rows[0].n)).toBe(0);
    });

    it('押金看餘額，不看累計已收：收 6 萬、退 1 萬、再補收 1 萬不算超收；餘額 6 萬 1 才算', async () => {
      const caseId = await newCase();
      await depositJournal(caseId, 60000);
      await depositJournal(caseId, -10000);
      await depositJournal(caseId, 10000);
      expect(await violations()).toEqual(CLEAN);
      await depositJournal(caseId, 1);
      expect(await violations()).toEqual({ ...CLEAN, deposit_balance_over_expected: 1 });
    });

    it('分錄與案件結束的先後：晚超過 60 秒數得準；前後 60 秒內只能估計；同一個時間（同一個交易）與早超過 60 秒不算', async () => {
      const cases = { after: await newCase('settling'), justAfter: await newCase('settling'), justBefore: await newCase('settling'), longBefore: await newCase('settling') };
      for (const caseId of Object.values(cases)) await inOrg((tx) => writeJournal(tx, caseId));
      // 案件都在 1 小時前結束；分錄的登錄時間各自不同
      for (const caseId of Object.values(cases)) await endCase(caseId, 3600);
      await backdateJournals(cases.after, 3600 - 61);
      await backdateJournals(cases.justAfter, 3600 - 30);
      await backdateJournals(cases.justBefore, 3600 + 30);
      await backdateJournals(cases.longBefore, 3600 + 61);
      expect(await violations()).toEqual({ ...CLEAN, journal_after_case_ended: 1, journal_near_case_end: 2 });
    });

    it('同一個交易內結束案件並寫分錄（登錄時間和結束事件相同）：不算', async () => {
      const caseId = await newCase('settling');
      await inOrg(async (tx) => {
        await setCaseState(tx, caseId, 'closed');
        await tx.query(
          `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, occurred_at) VALUES ($1, $2, $3, 'closed', 'settling', 'closed', now())`,
          [newUlid(), org.orgId, caseId],
        );
        await writeJournal(tx, caseId);
      });
      expect(await violations()).toEqual(CLEAN);
    });

    it('已結束、找不到結束事件的案件裡的分錄：列在只能估計', async () => {
      const caseId = await newCase('settling');
      await inOrg((tx) => writeJournal(tx, caseId));
      await asLegacy(async () => {
        await db.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
      });
      expect(await violations()).toEqual({ ...CLEAN, journal_in_ended_case_without_end_event: 1 });
    });
  });
});
