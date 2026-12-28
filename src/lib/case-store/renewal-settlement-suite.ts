import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDepositBalance, listDepositAccounts, openCaseLedger } from '../case-ledger';
import { addDays } from '../contracts/renewal-draft';
import { taiwanDate } from '../cases';
import { confirmReceipt, getDepositCollected } from '../ledger/receipts';
import { registerPaymentAccount } from '../payment-accounts';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { actForCurrentHandler } from './acting-handler';
import { handOver, type CaseCustodiesEnv } from './case-custodies-suite';
import { listReadyRenewals, settleRenewal, settleRenewalPair, type RenewalPair } from './renewal-settlement';

// 新約起租日到了，自動結束上一件案件並轉入押金（#1557）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是 settleRenewal 與 listReadyRenewals，看的是案件狀態、分錄、押金移轉、通知與稽核的筆數。連線是 app_rw，RLS、觸發器與延後檢查的限制都生效。
// 日期都相對於今天：資料庫不收離現在太遠的時間（#909）。

const DEPOSIT = 40_000;
const RENT = 20_000;

interface PairOptions {
  /** 新約起租日距離今天幾天。負數是已經過了。 */
  startIn?: number;
  /** 登錄多少押金。0 是沒有登錄過。 */
  deposit?: number;
  /** 上一件的租金有沒有收足。 */
  rentPaid?: boolean;
  /** 上一件的迄日到新約起租日之間空幾天。 */
  gapDays?: number;
  sourceState?: string;
  renewalState?: string;
  /** 續約案件在哪個組織。預設和上一件同一個。不同組織時不建續約連結。 */
  renewalOrg?: string;
}

/** `concurrentConnections`：每個交易各自一條連線。兩個執行真正同時進行的案例只在真實 PostgreSQL 執行。 */
export function describeRenewalSettlement(label: string, open: () => Promise<CaseCustodiesEnv>, options: { concurrentConnections?: boolean } = {}): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    const partyId = newUlid();
    const accounts: string[] = [];
    const today = () => taiwanDate(new Date());

    const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId, system: true }, fn);
    /** 以案件現在經手方的身分讀。SQL 的 $1 是組織，$2 是案件，之後是 extra。 */
    const read = <T,>(orgId: string, caseId: string, sql: string, extra: unknown[] = []) =>
      inOrg(orgId, async (tx) => {
        await actForCurrentHandler(tx, { kind: 'case', id: caseId });
        return (await tx.query<T>(sql, [orgId, caseId, ...extra])).rows;
      });

    beforeAll(async () => {
      env = await open();
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'renewal-settlement@example.com', '測試屋主')`, [partyId]));
      for (const name of ['甲帳戶', '乙帳戶']) {
        const registered = await env.withTx({ kind: 'org', orgId: env.orgA, partyId }, (tx) =>
          registerPaymentAccount(tx, { name, holderKind: 'other', holderName: '測試屋主', method: 'bank', bankCode: '812', accountLast4: accounts.length === 0 ? '0123' : '0456' }, partyId),
        );
        if (!registered.ok) throw new Error('登錄收款帳戶失敗');
        accounts.push(registered.id);
      }
    }, 120_000);
    afterAll(() => env?.close());

    async function receive(caseId: string, purpose: 'security_deposit' | 'rent', amount: number, account = accounts[0]): Promise<void> {
      const result = await env.withTx({ kind: 'org', orgId: env.orgA, partyId }, (tx) =>
        confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose, amount, valueDate: today(), paymentAccountId: account, recordedByPartyId: partyId, onBehalf: false }),
      );
      if (!result.ok) throw new Error(`入帳失敗：${JSON.stringify(result.failure)}`);
    }

    /** 上一件與續約案件，都在生效中、都已開帳務。 */
    async function pair(o: PairOptions = {}): Promise<RenewalPair & { start: string }> {
      const [sourceCaseId, renewalCaseId] = [newUlid(), newUlid()];
      const renewalOrgId = o.renewalOrg ?? env.orgA;
      const start = addDays(today(), o.startIn ?? 0);
      const sourceEnd = addDays(start, -1 - (o.gapDays ?? 0));
      const sourceStart = addDays(sourceEnd, -80);
      const insert = (tx: OrgTx, id: string, state: string, from: string, to: string) =>
        tx.query(
          `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end) VALUES ($1, current_setting('app.org_id', true), 'lease', $2, 'self_managed', '某某路 3 樓', $3, $4)`,
          [id, state, from, to],
        );
      const periods = await inOrg(env.orgA, async (tx) => {
        await insert(tx, sourceCaseId, o.sourceState ?? 'active', sourceStart, sourceEnd);
        const opened = await openCaseLedger(tx, sourceCaseId, { deposit: DEPOSIT, startDate: sourceStart, endDate: sourceEnd, payDay: 5, rent: RENT });
        return opened.opened ? opened.periodCount : 0;
      });
      await inOrg(renewalOrgId, async (tx) => {
        await insert(tx, renewalCaseId, o.renewalState ?? 'active', start, addDays(start, 364));
        await openCaseLedger(tx, renewalCaseId, { deposit: DEPOSIT, startDate: start, endDate: addDays(start, 364), payDay: 5, rent: RENT });
        if (renewalOrgId === env.orgA) await tx.query(`INSERT INTO org.case_renewals (org_id, case_id, source_case_id) VALUES ($1, $2, $3)`, [env.orgA, renewalCaseId, sourceCaseId]);
      });
      if (o.deposit !== 0) await receive(sourceCaseId, 'security_deposit', o.deposit ?? DEPOSIT);
      if (o.rentPaid !== false) await receive(sourceCaseId, 'rent', periods * RENT);
      return { renewalOrgId, renewalCaseId, sourceOrgId: env.orgA, sourceCaseId, start };
    }

    const settle = (p: RenewalPair) => inOrg(p.renewalOrgId, (tx) => settleRenewal(tx, p.renewalCaseId, new Date()));
    const stateOf = async (orgId: string, caseId: string) => (await read<{ state: string }>(orgId, caseId, 'SELECT state FROM org.cases WHERE org_id = $1 AND id = $2'))[0].state;
    const balanceOf = (orgId: string, caseId: string) => inOrg(orgId, (tx) => getDepositBalance(tx, caseId));
    const transfersOf = (orgId: string, caseId: string) =>
      read<{ direction: string; transfer_id: string; amount: string }>(orgId, caseId, 'SELECT direction, transfer_id, amount::text AS amount FROM org.deposit_transfers WHERE org_id = $1 AND case_id = $2');
    const countOf = async (orgId: string, caseId: string, from: string) => Number((await read<{ n: string }>(orgId, caseId, `SELECT count(*)::text AS n FROM ${from}`))[0].n);
    /** 結案、押金移轉、分錄與通知各有幾筆。 */
    async function counts(p: RenewalPair) {
      return {
        closed: await countOf(p.sourceOrgId, p.sourceCaseId, `org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`),
        out: await countOf(p.sourceOrgId, p.sourceCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type = 'deposit_transferred_out'`),
        in: await countOf(p.renewalOrgId, p.renewalCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type = 'deposit_transferred_in'`),
        notices: await countOf(p.renewalOrgId, p.renewalCaseId, `org.notifications WHERE org_id = $1 AND kind = 'case.renewal_settled' AND link_path = '/cases/' || $2`),
      };
    }
    const NOTHING = { closed: 0, out: 0, in: 0, notices: 0 };
    const ONCE = { closed: 1, out: 1, in: 1, notices: 1 };

    describe('什麼時候結束', () => {
      it('起租日前一天不結束，當天結束', async () => {
        const early = await pair({ startIn: 1 });
        expect(await settle(early)).toEqual({ settled: false, hold: 'not_started' });
        expect(await inOrg(env.orgA, (tx) => listReadyRenewals(tx, today()))).not.toContain(early.renewalCaseId);
        expect(await stateOf(env.orgA, early.sourceCaseId)).toBe('active');
        expect(await counts(early)).toEqual(NOTHING);

        const due = await pair({ startIn: 0 });
        expect(await inOrg(env.orgA, (tx) => listReadyRenewals(tx, today()))).toContain(due.renewalCaseId);
        expect(await settle(due)).toMatchObject({ settled: true, sourceCaseId: due.sourceCaseId, transferred: DEPOSIT });
        expect(await stateOf(env.orgA, due.sourceCaseId)).toBe('closed');
        expect(await stateOf(env.orgA, due.renewalCaseId)).toBe('active');
      });

      it('漏跑三天後執行一次：結案事件、分錄的生效日都是新約起租日，結束來源是續約', async () => {
        const p = await pair({ startIn: -3 });
        expect(await settle(p)).toMatchObject({ settled: true, endedOn: p.start });
        const [event] = await read<{ payload: unknown }>(env.orgA, p.sourceCaseId, `SELECT payload FROM org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`);
        expect(event.payload).toEqual({ endSource: 'renewal', endedOn: p.start });
        const journals = await read<{ on: string }>(
          env.orgA,
          p.sourceCaseId,
          `SELECT to_char(effective_date, 'YYYY-MM-DD') AS on FROM org.ledger_journals WHERE org_id = $1 AND business_event_type LIKE 'deposit_transferred_%' AND case_id IN ($2, $3)`,
          [p.renewalCaseId],
        );
        expect(journals).toEqual([{ on: p.start }, { on: p.start }]);
      });

      it('有到期未收足的租金：不結束，上一件仍生效中；收足之後的下一次執行就結束', async () => {
        const p = await pair({ rentPaid: false });
        expect(await settle(p)).toEqual({ settled: false, hold: 'rent_outstanding' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
        expect(await counts(p)).toEqual(NOTHING);
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
        await receive(p.sourceCaseId, 'rent', RENT * 12);
        expect(await settle(p)).toMatchObject({ settled: true });
      });

      it.each(['move_out', 'settling', 'closed'])('上一件是 %s（屋主已發起退租或已結案）：不處理', async (sourceState) => {
        const p = await pair({ sourceState });
        expect(await settle(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe(sourceState);
        expect(await counts(p)).toEqual(NOTHING);
      });

      it.each(['draft', 'signing', 'aborted'])('續約案件是 %s：不結束上一件', async (renewalState) => {
        const p = await pair({ renewalState });
        expect(await settle(p)).toEqual({ settled: false, hold: 'renewal_not_active' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it('上一件到期後到起租前有空檔，而空檔沒有應收期別：先不結束', async () => {
        const p = await pair({ gapDays: 20 });
        expect(await settle(p)).toEqual({ settled: false, hold: 'gap_without_receivables' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it('不是續約的案件：不處理', async () => {
        const p = await pair();
        expect(await settle({ ...p, renewalCaseId: p.sourceCaseId })).toEqual({ settled: false, hold: 'not_a_renewal' });
      });
    });

    describe('押金', () => {
      it('轉入前後兩件加總相同、上一件餘額 0；兩件各一筆分錄，用同一個編號連起來；台帳結清', async () => {
        const p = await pair({ deposit: 35_000 });
        const before = (await balanceOf(env.orgA, p.sourceCaseId)) + (await balanceOf(env.orgA, p.renewalCaseId));
        const result = await settle(p);
        expect(result).toMatchObject({ settled: true, transferred: 35_000 });
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(0);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(before);
        const [out] = await transfersOf(env.orgA, p.sourceCaseId);
        const [into] = await transfersOf(env.orgA, p.renewalCaseId);
        expect(out).toMatchObject({ direction: 'out', amount: '35000' });
        expect(into).toEqual({ direction: 'in', amount: '35000', transfer_id: out.transfer_id });
        expect(await inOrg(env.orgA, (tx) => getDepositCollected(tx, p.renewalCaseId))).toBe(35_000);
        const ledgers = await read<{ case_id: string; status: string }>(env.orgA, p.sourceCaseId, 'SELECT case_id, status FROM org.deposit_ledgers WHERE org_id = $1 AND case_id IN ($2, $3)', [p.renewalCaseId]);
        expect(Object.fromEntries(ledgers.map((l) => [l.case_id, l.status]))).toEqual({ [p.sourceCaseId]: 'settled', [p.renewalCaseId]: 'open' });
      });

      it('每個科目的兩件合計：收款帳戶不變，借貸平衡', async () => {
        const p = await pair({ deposit: 30_000 });
        await receive(p.sourceCaseId, 'security_deposit', 10_000, accounts[1]);
        const bankTotals = () =>
          read<{ account: string; net: string }>(
            env.orgA,
            p.sourceCaseId,
            `SELECT account, sum(debit - credit)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND case_id IN ($2, $3) AND account LIKE 'asset.bank.%' GROUP BY 1 ORDER BY 1`,
            [p.renewalCaseId],
          );
        const before = await bankTotals();
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 40_000 });
        expect(await bankTotals()).toEqual(before);
        // 押金在哪個帳戶，跟著到續約案件：之後的持有人檢查與退還要用
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.renewalCaseId))).toEqual(
          [{ paymentAccountId: accounts[0], amount: 30_000 }, { paymentAccountId: accounts[1], amount: 10_000 }].sort((a, b) => (a.paymentAccountId < b.paymentAccountId ? -1 : 1)),
        );
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.sourceCaseId))).toEqual([]);
        const [{ net }] = await read<{ net: string }>(env.orgA, p.sourceCaseId, 'SELECT sum(debit - credit)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND case_id IN ($2, $3)', [p.renewalCaseId]);
        expect(net).toBe('0');
      });

      it('沒有登錄過押金：照樣結束，不寫分錄與移轉，通知請屋主在續約案件登錄', async () => {
        const p = await pair({ deposit: 0 });
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 0, transferId: null });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('closed');
        expect(await counts(p)).toEqual({ closed: 1, out: 0, in: 0, notices: 1 });
        const [notice] = await read<{ body: string }>(env.orgA, p.renewalCaseId, `SELECT body FROM org.notifications WHERE org_id = $1 AND link_path = '/cases/' || $2`);
        expect(notice.body).toContain('必須在續約案件登錄');
      });

      it('因移轉而餘額 0：結案不帶未結原因，不產出退還證明', async () => {
        const p = await pair();
        await settle(p);
        const [event] = await read<{ payload: Record<string, unknown> }>(env.orgA, p.sourceCaseId, `SELECT payload FROM org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`);
        expect(Object.keys(event.payload).sort()).toEqual(['endSource', 'endedOn']);
        expect(await countOf(env.orgA, p.sourceCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type NOT IN ('receipt_confirmed', 'deposit_transferred_out')`)).toBe(0);
        expect(await countOf(env.orgA, p.sourceCaseId, 'org.case_settlements WHERE org_id = $1 AND case_id = $2')).toBe(0);
      });

      it('設定是「退還後重收」：押金沒退完不結束，沒有押金就結束', async () => {
        const mode = { depositMode: 'return_and_recollect' } as const;
        const held = await pair();
        expect(await inOrg(env.orgA, (tx) => settleRenewal(tx, held.renewalCaseId, new Date(), mode))).toEqual({ settled: false, hold: 'deposit_not_returned' });
        expect(await counts(held)).toEqual(NOTHING);
        const returned = await pair({ deposit: 0 });
        expect(await inOrg(env.orgA, (tx) => settleRenewal(tx, returned.renewalCaseId, new Date(), mode))).toMatchObject({ settled: true, transferId: null });
      });

      it('移轉紀錄只增不改；金額和分錄對不上時資料庫擋下', async () => {
        const p = await pair();
        await settle(p);
        await expect(inOrg(env.orgA, (tx) => tx.query('UPDATE org.deposit_transfers SET amount = 1 WHERE case_id = $1', [p.sourceCaseId]))).rejects.toMatchObject({ code: '42501' });
        const other = await pair();
        const [{ id }] = await read<{ id: string }>(env.orgA, other.sourceCaseId, `SELECT id FROM org.ledger_journals WHERE org_id = $1 AND case_id = $2 LIMIT 1`);
        await expect(
          inOrg(env.orgA, (tx) => tx.query(`INSERT INTO org.deposit_transfers (id, org_id, case_id, direction, transfer_id, amount, journal_id) VALUES ($1, $2, $3, 'out', $4, 1, $5)`, [newUlid(), env.orgA, other.sourceCaseId, newUlid(), id])),
        ).rejects.toMatchObject({ constraint: 'deposit_transfers_match_journal' });
      });
    });

    describe('只做一次', () => {
      it('同一天執行兩次：結案、押金紀錄與通知都只有一筆', async () => {
        const p = await pair();
        expect(await settle(p)).toMatchObject({ settled: true });
        expect(await settle(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT);
      });

      it('中途失敗：全部回滾，之後再執行仍只做一次', async () => {
        const p = await pair();
        await expect(
          inOrg(env.orgA, async (tx) => {
            await settleRenewal(tx, p.renewalCaseId, new Date());
            throw new Error('模擬提交前失敗');
          }),
        ).rejects.toThrow('模擬提交前失敗');
        expect(await counts(p)).toEqual(NOTHING);
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
        expect(await settle(p)).toMatchObject({ settled: true });
        expect(await counts(p)).toEqual(ONCE);
      });

      it.runIf(options.concurrentConnections)('兩個執行同時進行：後到的等先到的提交，結案、押金紀錄與通知都只有一筆', async () => {
        const p = await pair();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let entered!: () => void;
        const first = new Promise<void>((resolve) => (entered = resolve));
        const a = inOrg(env.orgA, async (tx) => {
          const result = await settleRenewal(tx, p.renewalCaseId, new Date());
          entered();
          await gate;
          return result;
        });
        await first;
        let done = false;
        const b = settle(p).finally(() => (done = true));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).toBe(false);
        release();
        expect(await a).toMatchObject({ settled: true });
        expect(await b).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        expect((await balanceOf(env.orgA, p.sourceCaseId)) + (await balanceOf(env.orgA, p.renewalCaseId))).toBe(DEPOSIT);
      });

      it.runIf(options.concurrentConnections)('結束的同時登錄押金：等結束提交後被擋下，兩件加總不變', async () => {
        const p = await pair();
        const settling = inOrg(env.orgA, async (tx) => {
          const result = await settleRenewal(tx, p.renewalCaseId, new Date());
          await new Promise((resolve) => setTimeout(resolve, 300));
          return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        const late = receive(p.sourceCaseId, 'security_deposit', 1_000).then(() => 'accepted', () => 'refused');
        expect(await settling).toMatchObject({ settled: true });
        const accepted = (await late) === 'accepted';
        // 先登錄的跟著轉走，後登錄的被擋下：兩種順序都不會有錢留在已結束的案件
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(0);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT + (accepted ? 1_000 : 0));
      });
    });

    describe('兩件案件在不同組織（#1584 的例外、ADR-0015 決議 9）', () => {
      const settlePair = (p: RenewalPair) => inOrg(p.renewalOrgId, (tx) => settleRenewalPair(tx, p, new Date()));

      it('兩個組織各寫一筆，同一個編號；重複執行只做一次；兩個組織加總不變', async () => {
        const p = await pair({ renewalOrg: env.orgB });
        await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId: p.sourceCaseId, to: env.orgB }));
        expect(await settlePair(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        expect(await settlePair(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        const [out] = await transfersOf(env.orgA, p.sourceCaseId);
        const [into] = await transfersOf(env.orgB, p.renewalCaseId);
        expect([out.direction, into.direction]).toEqual(['out', 'in']);
        expect(into.transfer_id).toBe(out.transfer_id);
        expect(await balanceOf(env.orgB, p.renewalCaseId)).toBe(DEPOSIT);
        const [left] = await read<{ net: string }>(env.orgA, p.sourceCaseId, `SELECT coalesce(sum(credit - debit), 0)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND account = 'liability.deposit.' || $2::text`);
        expect(left.net).toBe('0');
      });

      it('前一手業者讀不到新案件，也讀不到轉出與轉入的紀錄、通知與稽核', async () => {
        const p = await pair({ renewalOrg: env.orgB });
        await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId: p.sourceCaseId, to: env.orgB }));
        await settlePair(p);
        await env.withTx({ kind: 'org', orgId: env.orgA }, async (tx) => {
          const ids = [p.sourceCaseId, p.renewalCaseId];
          for (const table of ['org.deposit_transfers', 'org.ledger_journals', 'org.ledger_entries', 'org.case_events']) {
            expect((await tx.query(`SELECT 1 FROM ${table} WHERE case_id = ANY($1)`, [ids])).rows, table).toEqual([]);
          }
          expect((await tx.query('SELECT 1 FROM org.cases WHERE id = ANY($1)', [ids])).rows).toEqual([]);
          expect((await tx.query('SELECT 1 FROM org.notifications WHERE link_path = $1', [`/cases/${p.renewalCaseId}`])).rows).toEqual([]);
        });
      });
    });

    it('承租人與別的組織讀不到兩件案件的關係：續約連結、移轉編號、結束來源', async () => {
      const p = await pair();
      const tenant = newUlid();
      await env.asOwner(async (query) => {
        await query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [tenant, `${tenant.toLowerCase()}@example.com`, '測試承租人']);
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        for (const caseId of [p.sourceCaseId, p.renewalCaseId]) {
          await query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), env.orgA, caseId, tenant]);
        }
      });
      await settle(p);
      for (const ctx of [{ kind: 'party', partyId: tenant } as const, { kind: 'org', orgId: env.orgB } as const]) {
        await env.withTx(ctx as never, async (tx: OrgTx) => {
          expect((await tx.query('SELECT 1 FROM org.deposit_transfers WHERE case_id IN ($1, $2)', [p.sourceCaseId, p.renewalCaseId])).rows, ctx.kind).toEqual([]);
          expect((await tx.query('SELECT 1 FROM org.case_renewals')).rows, ctx.kind).toEqual([]);
        });
      }
      // 承租人讀得到自己案件的分錄，分錄裡沒有另一件案件的編號，也沒有移轉編號
      const [{ transfer_id }] = await transfersOf(env.orgA, p.sourceCaseId);
      await env.withTx({ kind: 'party', partyId: tenant } as never, async (tx: OrgTx) => {
        const { rows } = await tx.query<{ row: string }>(
          `SELECT row_to_json(j)::text || coalesce((SELECT string_agg(row_to_json(e)::text, '') FROM org.ledger_entries e WHERE e.journal_id = j.id), '') AS row FROM org.ledger_journals j WHERE j.case_id = $1`,
          [p.renewalCaseId],
        );
        expect(rows.length).toBeGreaterThan(0);
        for (const { row } of rows) {
          expect(row).not.toContain(p.sourceCaseId);
          expect(row).not.toContain(transfer_id);
        }
      });
    });
  });
}
