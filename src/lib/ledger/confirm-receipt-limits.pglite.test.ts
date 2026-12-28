import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDepositBalance } from '../case-ledger';
import { pgliteDriver } from '../pg/drivers';
import { databaseDay, insertDepositTransferIn, seedLedgerCase, seedLedgerOrg, type LedgerCaseOptions, type LedgerTestOrg } from '../pg/receipt-limits-test-kit';
import { signCaseContract } from '../pg/signed-contract-test-kit';
import { setSeedClock } from '../pg/seed-clock';
import { asSeed, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { confirmReceipt } from './confirm-receipt';
import { postJournal } from './post';
import type { ReceiptCandidate } from './receipt-types';

// #1721：入帳日期與押金金額填錯時擋下。
// 接縫是 confirmReceipt 的回傳值，加上押金餘額與分錄筆數。期望值是手算的字面值。
// 過去的簽約時間用種子的身分寫：網站的身分只能寫現在的時間。

describe('入帳日期與押金金額的界線（#1721）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 120_000);
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  const candidate = (caseId: string, over: Partial<ReceiptCandidate> = {}): ReceiptCandidate => ({
    source: 'manual',
    externalId: newUlid(),
    caseId,
    purpose: 'security_deposit',
    amount: 60000,
    valueDate: '2026-11-08',
    paymentAccountId: org.accountId,
    recordedByPartyId: org.partyId,
    onBehalf: false,
    ...over,
  });
  const confirm = (caseId: string, over: Partial<ReceiptCandidate> = {}) => inOrg((tx) => confirmReceipt(tx, candidate(caseId, over)));
  /** 登錄 100 元租金，只看入帳日有沒有被擋。 */
  const on = (caseId: string, valueDate: string) => confirm(caseId, { purpose: 'rent', amount: 100, valueDate });
  const balance = (caseId: string) => inOrg((tx) => getDepositBalance(tx, caseId));
  const journalCount = async (caseId: string) =>
    (await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]))).rows[0].n;
  const day = (offset = 0) => inOrg((tx) => databaseDay(tx, offset));
  const newCase = (options: LedgerCaseOptions = {}) => inOrg((tx) => seedLedgerCase(tx, org.orgId, options));
  /** 簽約時間在過去的案件。 */
  const pastCase = (options: LedgerCaseOptions) => asSeed(db, () => newCase(options));
  const beforeLease = (earliest: string, basis: 'signed_on' | 'term_start') => ({ ok: false, failure: { code: 'value_date_before_lease', earliest, basis } });

  describe('入帳日不得晚於今天', () => {
    it('今天可以；明天擋下，回報最晚能填哪一天，不寫分錄', async () => {
      const caseId = await newCase();
      const latest = await day();
      expect(await on(caseId, await day(1))).toEqual({ ok: false, failure: { code: 'value_date_in_future', latest } });
      expect(await on(caseId, '2099-01-01')).toEqual({ ok: false, failure: { code: 'value_date_in_future', latest } });
      expect(await journalCount(caseId)).toBe(0);
      expect((await on(caseId, latest)).ok).toBe(true);
    });

    it('換日看台北時間：台北 23:59 時隔天擋下，台北 00:00 時同一個日期可以', async () => {
      // 台北 2026-12-10 23:59:59 是 UTC 15:59:59，一秒之後台北換日，UTC 還是同一天
      const caseId = await pastCase({ signing: { createdAt: new Date('2026-10-01T00:00:00Z'), seats: bothSignedAt('2026-10-15T02:00:00Z') } });
      const at = (clock: string, valueDate: string) =>
        asSeed(db, () =>
          inOrg(async (tx) => {
            await setSeedClock(tx, new Date(clock));
            return confirmReceipt(tx, candidate(caseId, { purpose: 'rent', amount: 100, valueDate }));
          }),
        );
      expect(await at('2026-12-10T15:59:59Z', '2026-12-11')).toEqual({ ok: false, failure: { code: 'value_date_in_future', latest: '2026-12-10' } });
      expect((await at('2026-12-10T15:59:59Z', '2026-12-10')).ok).toBe(true);
      expect((await at('2026-12-10T16:00:00Z', '2026-12-11')).ok).toBe(true);
    });
  });

  describe('新租約：最早是簽約日', () => {
    it('線上簽：簽約日前一天擋下；簽約日、簽約到起租之間、起租後都可以', async () => {
      const caseId = await pastCase({ signing: { createdAt: new Date('2026-10-01T00:00:00Z'), seats: bothSignedAt('2026-10-20T02:00:00Z') } });
      expect(await on(caseId, '2026-10-19')).toEqual(beforeLease('2026-10-20', 'signed_on'));
      expect(await on(caseId, '1900-01-01')).toEqual(beforeLease('2026-10-20', 'signed_on'));
      expect(await journalCount(caseId)).toBe(0);
      // 起租日是 2026-11-01，押金在簽約當天與起租前收
      expect((await confirm(caseId, { amount: 30000, valueDate: '2026-10-20' })).ok).toBe(true);
      expect((await confirm(caseId, { amount: 30000, valueDate: '2026-10-25' })).ok).toBe(true);
      expect((await on(caseId, '2026-11-05')).ok).toBe(true);
    });

    it('線上簽：兩方不同天簽，以後簽的一方為準；換日看台北時間', async () => {
      const caseId = await pastCase({
        signing: {
          createdAt: new Date('2026-10-01T00:00:00Z'),
          seats: [
            { role: 'party_a', signedAt: new Date('2026-10-18T02:00:00Z') },
            // 台北 2026-10-21 00:30
            { role: 'party_b', signedAt: new Date('2026-10-20T16:30:00Z') },
          ],
        },
      });
      expect(await on(caseId, '2026-10-20')).toEqual(beforeLease('2026-10-21', 'signed_on'));
      expect((await on(caseId, '2026-10-21')).ok).toBe(true);
    });

    it('線上簽：執業人員比較晚簽，不影響簽約日；兼任一方的執業人員算那一方', async () => {
      const later = await pastCase({
        signing: {
          createdAt: new Date('2026-10-01T00:00:00Z'),
          seats: [...bothSignedAt('2026-10-20T02:00:00Z'), { role: 'practitioner', signedAt: new Date('2026-10-28T02:00:00Z') }],
        },
      });
      expect((await on(later, '2026-10-20')).ok).toBe(true);
      const concurrent = await pastCase({
        signing: {
          createdAt: new Date('2026-10-01T00:00:00Z'),
          seats: [
            { role: 'practitioner', signedAt: new Date('2026-10-28T02:00:00Z'), concurrentRoles: ['party_a'] },
            { role: 'party_b', signedAt: new Date('2026-10-20T02:00:00Z') },
          ],
        },
      });
      expect(await on(concurrent, '2026-10-27')).toEqual(beforeLease('2026-10-28', 'signed_on'));
      expect((await on(concurrent, '2026-10-28')).ok).toBe(true);
    });

    it('點點簽：看當事人自己的簽署事件，不看完成事件頂替的時間；換日看台北時間（#1793 第二次盲審必改 3）', async () => {
      // 雙方在台北 2026-10-20 簽完。第二方的事件晚到，修正前的程式在 10-21 收到全部完成時，把完成時間填成他的簽署時間
      const signing = (second: { ownEventAt?: Date; eventRefused?: boolean }) => ({
        provider: 'dottedsign' as const,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        seats: [
          { role: 'party_a' as const, signedAt: new Date('2026-10-20T02:00:00Z'), ownEventAt: new Date('2026-10-20T02:00:00Z') },
          { role: 'party_b' as const, signedAt: new Date('2026-10-21T02:00:00Z'), ...second },
        ],
      });
      const late = await pastCase({ signing: signing({ ownEventAt: new Date('2026-10-20T15:59:00Z') }) });
      expect(await on(late, '2026-10-19')).toEqual(beforeLease('2026-10-20', 'signed_on'));
      expect((await on(late, '2026-10-20')).ok).toBe(true);
      // 一直沒收到他自己的事件：不拿完成時間當簽約日，請人補
      const never = await pastCase({ signing: signing({}) });
      expect(await on(never, '2026-11-08')).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
      // 收到了但系統沒有接受（時間不合理）：一樣當作沒有
      const refused = await pastCase({ signing: signing({ ownEventAt: new Date('2026-09-01T00:00:00Z'), eventRefused: true }) });
      expect(await on(refused, '2026-11-08')).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
    });

    it('紙本簽：以登記的簽署日為準，不是上傳或對方確認的那一天', async () => {
      const caseId = await newCase({ signing: { method: 'paper', signedOn: '2026-10-20', partyId: org.partyId } });
      expect(await on(caseId, '2026-10-19')).toEqual(beforeLease('2026-10-20', 'signed_on'));
      expect((await on(caseId, '2026-10-20')).ok).toBe(true);
    });
  });

  describe('補登的舊約：最早是原租約開始日', () => {
    it('租約先開始、之後才在這裡簽：開始日當天可以，前一天擋下', async () => {
      // 現在才在線上簽完，租約三年前就開始
      const caseId = await newCase({ terms: { startDate: '2023-03-01', endDate: '2024-02-29' }, term: { start: '2023-03-01', end: '2024-02-29' } });
      expect(await on(caseId, '2023-02-28')).toEqual(beforeLease('2023-03-01', 'term_start'));
      expect((await confirm(caseId, { valueDate: '2023-03-01' })).ok).toBe(true);
      expect((await confirm(caseId, { purpose: 'rent', amount: 30000, valueDate: '2023-03-05' })).ok).toBe(true);
      expect((await confirm(caseId, { purpose: 'rent', amount: 30000, valueDate: '2024-02-05' })).ok).toBe(true);
    });

    it('案件沒有租期時，以最早的應收期別起日為準', async () => {
      const caseId = await newCase();
      expect(await on(caseId, '2026-10-31')).toEqual(beforeLease('2026-11-01', 'term_start'));
      expect((await on(caseId, '2026-11-01')).ok).toBe(true);
    });

    it('紙本舊約：登記的簽署日早於開始日時，以簽署日為準', async () => {
      const caseId = await newCase({
        terms: { startDate: '2023-03-01', endDate: '2024-02-29' },
        term: { start: '2023-03-01', end: '2024-02-29' },
        signing: { method: 'paper', signedOn: '2023-02-20', partyId: org.partyId },
      });
      expect(await on(caseId, '2023-02-19')).toEqual(beforeLease('2023-02-20', 'signed_on'));
      expect((await confirm(caseId, { valueDate: '2023-02-20' })).ok).toBe(true);
    });
  });

  describe('沒有簽約日的紀錄：擋下並請人補，不猜一個日期', () => {
    it('沒有合約：擋下，不寫分錄', async () => {
      const caseId = await newCase({ signing: null });
      expect(await on(caseId, '2026-11-08')).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
      expect(await journalCount(caseId)).toBe(0);
    });

    it('有一方沒有簽署時間：擋下', async () => {
      const caseId = await newCase({ signing: { seats: [{ role: 'party_a' }, { role: 'party_b', signedAt: null }] } });
      expect(await on(caseId, '2026-11-08')).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
      const oneSided = await newCase({ signing: { seats: [{ role: 'party_a' }] } });
      expect(await on(oneSided, '2026-11-08')).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
    });
  });

  describe('有簽約日、沒有租約開始日也沒有應收期別：分得清的照收，分不清的請人補（#1793 盲審必改 2）', () => {
    // 缺付款日時期別不會建立，台帳照開（src/lib/case-ledger/open.ts）。簽約日是登記的 2026-11-10
    const noTermStart = () => newCase({ terms: { payDay: null }, signing: { method: 'paper', signedOn: '2026-11-10', partyId: org.partyId } });

    it('簽約日當天或之後：一定在界線內，可以登錄', async () => {
      const caseId = await noTermStart();
      expect((await on(caseId, '2026-11-10')).ok).toBe(true);
    });

    it('早於簽約日：可能是晚簽的舊約，不說日期填錯，回報缺租約開始日；不寫分錄', async () => {
      const caseId = await noTermStart();
      expect(await on(caseId, '2026-11-05')).toEqual({ ok: false, failure: { code: 'term_start_missing', signedOn: '2026-11-10' } });
      expect(await journalCount(caseId)).toBe(0);
    });

    it('補上租約開始日之後，同一張表單能登錄；仍早於開始日的照舊擋下', async () => {
      const caseId = await noTermStart();
      const form = candidate(caseId, { purpose: 'rent', amount: 100, valueDate: '2026-11-05' });
      expect((await inOrg((tx) => confirmReceipt(tx, form))).ok).toBe(false);
      await inOrg((tx) => tx.query(`UPDATE org.cases SET term_start = '2026-11-01', term_end = '2027-10-31' WHERE id = $1`, [caseId]));
      expect(await inOrg((tx) => confirmReceipt(tx, form))).toMatchObject({ ok: true, duplicate: false });
      expect(await on(caseId, '2026-10-31')).toEqual(beforeLease('2026-11-01', 'term_start'));
    });

    it('缺的是簽約日：補上簽署紀錄之後，同一張表單能登錄', async () => {
      const caseId = await newCase({ signing: null });
      const form = candidate(caseId);
      expect(await inOrg((tx) => confirmReceipt(tx, form))).toEqual({ ok: false, failure: { code: 'signing_date_missing' } });
      await inOrg((tx) => signCaseContract(tx, caseId, { method: 'paper', signedOn: '2026-10-20', partyId: org.partyId }));
      expect(await inOrg((tx) => confirmReceipt(tx, form))).toMatchObject({ ok: true, duplicate: false });
    });
  });

  describe('押金不得超過約定金額', () => {
    const over = (expectedAmount: number, current: number) => ({
      ok: false,
      failure: { code: 'deposit_exceeds_expected', expectedAmount, balance: current, acceptable: Math.max(0, expectedAmount - current) },
    });

    it('約定 6 萬，已收 6 萬後再登錄 6 萬：擋下，餘額仍是 6 萬，沒有多寫分錄', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId)).ok).toBe(true);
      expect(await confirm(caseId)).toEqual(over(60000, 60000));
      expect(await balance(caseId)).toBe(60000);
      expect(await journalCount(caseId)).toBe(1);
    });

    it('一筆就超過 1 元：擋下，回報還能登錄多少', async () => {
      const caseId = await newCase();
      expect(await confirm(caseId, { amount: 60001 })).toEqual(over(60000, 0));
      expect(await balance(caseId)).toBe(0);
    });

    it('分次收與補差額：2 萬加 3 萬，差額 1 萬能登錄，多 1 元擋下', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId, { amount: 20000 })).ok).toBe(true);
      expect((await confirm(caseId, { amount: 30000 })).ok).toBe(true);
      expect(await confirm(caseId, { amount: 10001 })).toEqual(over(60000, 50000));
      expect((await confirm(caseId, { amount: 10000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(60000);
    });

    it('扣抵或返還之後再收：看目前餘額，不看累計已收；補回差額能登錄，多 1 元擋下', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId, { amount: 60000 })).ok).toBe(true);
      const post = async (eventType: string, payload: Record<string, unknown>) =>
        expect((await inOrg(async (tx) => postJournal(tx, { eventType, eventId: newUlid(), caseId, effectiveDate: await databaseDay(tx, 0), payload }))).ok).toBe(true);

      await post('deposit_deducted', { amount: 8000 });
      expect(await confirm(caseId, { amount: 8001 })).toEqual(over(60000, 52000));
      expect((await confirm(caseId, { amount: 8000 })).ok).toBe(true);

      await post('deposit_returned', { paymentAccountId: org.accountId, amount: 5000 });
      expect(await confirm(caseId, { amount: 5001 })).toEqual(over(60000, 55000));
      expect((await confirm(caseId, { amount: 5000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(60000);
    });

    it('調高押金的續約：約定 8 萬，上一件轉入 6 萬後，補收 2 萬能登錄，2 萬零 1 元擋下', async () => {
      const caseId = await newCase({ terms: { deposit: 80000 } });
      await inOrg((tx) => insertDepositTransferIn(tx, { caseId, accountId: org.accountId, amount: 60000 }));
      expect(await confirm(caseId, { amount: 20001 })).toEqual(over(80000, 60000));
      expect((await confirm(caseId, { amount: 20000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(80000);
    });

    it('調低押金的續約：轉入 6 萬本身不受限制，之後不得再登錄押金', async () => {
      const caseId = await newCase({ terms: { deposit: 40000 } });
      await inOrg((tx) => insertDepositTransferIn(tx, { caseId, accountId: org.accountId, amount: 60000 }));
      expect(await balance(caseId)).toBe(60000);
      expect(await confirm(caseId, { amount: 1 })).toEqual(over(40000, 60000));
    });

    it('合約沒有約定押金：押金一律擋下，租金照常', async () => {
      const caseId = await newCase({ terms: { deposit: null } });
      expect(await confirm(caseId, { amount: 1 })).toEqual(over(0, 0));
      expect((await confirm(caseId, { purpose: 'rent', amount: 200000 })).ok).toBe(true);
    });

    it('重送已成功的押金入帳：回原本那筆，不當成超收', async () => {
      const caseId = await newCase();
      const same = candidate(caseId);
      expect((await inOrg((tx) => confirmReceipt(tx, same))).ok).toBe(true);
      expect(await inOrg((tx) => confirmReceipt(tx, same))).toMatchObject({ ok: true, duplicate: true });
      expect(await balance(caseId)).toBe(60000);
    });

    it('被擋下的那一張表單改成可收的金額再送：同一個去重鍵能登錄', async () => {
      const caseId = await newCase();
      const form = candidate(caseId, { amount: 60001 });
      expect((await inOrg((tx) => confirmReceipt(tx, form))).ok).toBe(false);
      expect(await inOrg((tx) => confirmReceipt(tx, { ...form, amount: 60000 }))).toMatchObject({ ok: true, duplicate: false });
    });
  });

  const bothSignedAt = (iso: string) => [
    { role: 'party_a' as const, signedAt: new Date(iso) },
    { role: 'party_b' as const, signedAt: new Date(iso) },
  ];
});
