import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDepositBalance, terminateCasePeriods } from '../case-ledger';
import { recordSettlement } from '../case-settlement/record';
import { lockCase } from '../case-store/case-lock';
import { pgDriver } from '../pg/drivers';
import { fromPgClient } from '../pg/executor';
import { ledgerFacts, moveToSettling, seedLedgerCase, seedLedgerMember, setCaseState } from '../pg/ledger-test-kit';
import { migrate } from '../pg/migrate';
import { closeTestPool, createTestPool, dropTestDatabase } from '../pg/pg-database-kit';
import { withClusterLock } from '../pg/pg-test-support';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { confirmReceipt } from './confirm-receipt';
import type { ReceiptCandidate } from './receipt-types';

// #1721 第 2 項在真實 PostgreSQL 的驗證：入帳與系統外結算同時送出時，只會有一個先成立，另一個照最新的狀態判斷。
// PGlite 只有單一連線，測不到。只在有 TEST_DATABASE_URL 時執行，說明見 src/lib/pg/pg-integration.test.ts。
// 固定先後的測試用閘門控制兩個交易的順序；最後一個測試不控制順序，重複多次，檢查不變的結果。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('入帳與系統外結算同時送出：真實 PostgreSQL', () => {
  const dbName = `receipt_race_${Math.random().toString(36).slice(2, 10)}`;
  const urlFor = (user: string, password: string, db: string) => {
    const u = new URL(adminUrl!);
    u.username = user;
    u.password = password;
    u.pathname = `/${db}`;
    return u.toString();
  };
  let admin: Client;
  let pool: Pool;
  let withTx: WithTx;
  const orgA = newUlid();
  let accountId = '';
  let partyId = '';

  beforeAll(async () => {
    const root = new Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`CREATE DATABASE ${dbName}`);
    await root.end();
    const { username, password } = new URL(adminUrl!);
    admin = new Client({ connectionString: urlFor(decodeURIComponent(username), decodeURIComponent(password), dbName) });
    await admin.connect();
    await withClusterLock(adminUrl!, async () => {
      await migrate(fromPgClient(admin), { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
      await admin.query(`ALTER ROLE app_rw PASSWORD 'rw-test'`);
    });
    await admin.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [orgA]);
    pool = createTestPool({ connectionString: urlFor('app_rw', 'rw-test', dbName), max: 8 });
    withTx = createWithTx(pgDriver(pool));
    ({ partyId, accountId } = await seedLedgerMember(withTx, orgA));
  });
  afterAll(async () => {
    await closeTestPool(pool);
    await admin.end();
    await dropTestDatabase(adminUrl!, dbName);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA, partyId }, fn);
  const settlingCase = () =>
    inOrg(async (tx) => {
      const caseId = await seedLedgerCase(tx, orgA);
      await setCaseState(tx, caseId, 'settling');
      return caseId;
    });
  const candidate = (caseId: string, over: Partial<ReceiptCandidate> = {}): ReceiptCandidate => ({
    source: 'manual',
    externalId: newUlid(),
    caseId,
    purpose: 'security_deposit',
    amount: 60000,
    valueDate: '2026-11-08',
    paymentAccountId: accountId,
    recordedByPartyId: partyId,
    onBehalf: false,
    ...over,
  });
  /** 沒有填未結原因的結算：押金餘額是 0 才會成立。 */
  const settle = (tx: OrgTx, caseId: string) =>
    recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: partyId, path: 'host_org' });
  const stateOf = async (caseId: string) => (await admin.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state;
  const journalCount = async (caseId: string) => (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId])).rows[0].n;
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, closed };
  };
  const pause = (ms: number) => new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms));

  it('入帳的交易已經通過權限檢查，結算先提交：入帳照最新的狀態判斷，被擋下，已結案的案件沒有分錄', async () => {
    const caseId = await settlingCase();
    const passedCheck = gate();
    const settled = gate();
    const receipt = inOrg(async (tx) => {
      // route 在交易一開始先過權限，那時案件還在結算中
      const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]);
      expect(rows[0].state).toBe('settling');
      passedCheck.open();
      await settled.closed;
      return confirmReceipt(tx, candidate(caseId));
    });
    await passedCheck.closed;
    expect(await inOrg((tx) => settle(tx, caseId))).toMatchObject({ ok: true, unsettledDeposit: false });
    settled.open();

    expect(await receipt).toEqual({ ok: false, failure: { code: 'wrong_state' } });
    expect(await stateOf(caseId)).toBe('closed');
    expect(await journalCount(caseId)).toBe(0);
  });

  it('入帳還沒提交時送出結算：結算等入帳提交，再照最新的押金餘額判斷', async () => {
    const caseId = await settlingCase();
    const written = gate();
    const mayCommit = gate();
    const receipt = inOrg(async (tx) => {
      const result = await confirmReceipt(tx, candidate(caseId));
      written.open();
      await mayCommit.closed;
      return result;
    });
    await written.closed;
    const settlement = inOrg((tx) => settle(tx, caseId));
    // 入帳還沒提交，結算不得先成立
    expect(await Promise.race([settlement.then(() => 'done'), pause(500)])).toBe('waiting');
    mayCommit.open();

    expect((await receipt).ok).toBe(true);
    // 押金餘額是 6 萬，沒有填未結原因的結算不成立
    expect(await settlement).toEqual({ ok: false, failure: { reason: 'unsettled_reason_required' } });
    expect(await stateOf(caseId)).toBe('settling');
    expect(await inOrg((tx) => getDepositBalance(tx, caseId))).toBe(60000);
  });

  it('上鎖順序：案件被別的交易鎖住時，入帳確認在案件這一關等，還沒有鎖押金台帳', async () => {
    const caseId = await settlingCase();
    const caseLocked = gate();
    const release = gate();
    const holder = inOrg(async (tx) => {
      await lockCase(tx, caseId);
      caseLocked.open();
      await release.closed;
    });
    await caseLocked.closed;
    const receipt = inOrg((tx) => confirmReceipt(tx, candidate(caseId, { purpose: 'rent', amount: 100 })));
    expect(await Promise.race([receipt.then(() => 'done'), pause(500)])).toBe('waiting');
    // 第三個交易鎖得到押金台帳：入帳確認還沒碰它。順序反過來（先鎖押金台帳、再等案件）的話，這裡會拿不到鎖
    await expect(inOrg((tx) => tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE NOWAIT`, [caseId]))).resolves.toBeTruthy();
    release.open();
    await holder;
    expect((await receipt).ok).toBe(true);
  });

  it('預繳後提前終止，取消應收期別與結算同時送出 20 回：取消一定成立，帳都是租金 3 萬、預收 6 萬；結算不是在取消之後成立，就是被擋下', async () => {
    const seen = new Set<string>();
    for (let round = 0; round < 20; round += 1) {
      const caseId = await inOrg(async (tx) => {
        const id = await seedLedgerCase(tx, orgA);
        const received = await confirmReceipt(tx, candidate(id, { purpose: 'rent', amount: 90000 }));
        if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
        await moveToSettling(tx, id, '2026-11-20');
        return id;
      });
      const [cancel, settlement] = await Promise.all([inOrg((tx) => terminateCasePeriods(tx, caseId, '2026-11-20')), inOrg((tx) => settle(tx, caseId))]);
      // 兩邊鎖同一列。取消先到：兩個都成立，案件結案。結算先到：它看到待取消的期別而被擋下，取消接著成立，案件留在結算中
      expect(cancel.ok, `第 ${round + 1} 回`).toBe(true);
      const outcome = settlement.ok ? 'closed' : settlement.failure.reason;
      expect(['closed', 'periods_pending_cancellation'], `第 ${round + 1} 回`).toContain(outcome);
      expect(await stateOf(caseId)).toBe(settlement.ok ? 'closed' : 'settling');
      seen.add(outcome);
      // 不論哪一種，帳相同：沒有租金留在已取消的期別上
      expect(await inOrg((tx) => ledgerFacts(tx, caseId)), `第 ${round + 1} 回`).toEqual({
        balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
        activeAllocations: [['2026-11', 30000]],
        periods: [
          ['2026-11', 'active'],
          ['2026-12', 'cancelled'],
          ['2027-01', 'cancelled'],
        ],
      });
      // 被擋下的那一回，再送一次結算就成立
      if (!settlement.ok) expect((await inOrg((tx) => settle(tx, caseId))).ok).toBe(true);
    }
    expect([...seen].every((o) => o === 'closed' || o === 'periods_pending_cancellation')).toBe(true);
  });

  it('不控制先後，同時送出 20 回：每一回恰好一個成立，不會兩個都成立', async () => {
    for (let round = 0; round < 20; round += 1) {
      const caseId = await settlingCase();
      const [receipt, settlement] = await Promise.all([inOrg((tx) => confirmReceipt(tx, candidate(caseId))), inOrg((tx) => settle(tx, caseId))]);
      const outcome = `入帳 ${receipt.ok ? '成立' : receipt.failure.code}，結算 ${settlement.ok ? '成立' : settlement.failure.reason}`;
      expect(['入帳 成立，結算 unsettled_reason_required', '入帳 wrong_state，結算 成立'], `第 ${round + 1} 回`).toContain(outcome);
      // 已結案的案件沒有押金入帳；沒結案的案件押金在帳上
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(settlement.ok ? ['closed', 0] : ['settling', 1]);
    }
  });
});
