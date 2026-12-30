import type { Pool, PoolClient } from 'pg';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postMember } from '@/app/api/cases/[id]/members/route';
import { addCaseMember, findOrCreateParty } from '../case-store';
import { lockCase } from '../case-store/case-lock';
import { submitInspection } from '../inspection-records';
import { beforeStartCancellationExpiryTimer } from '../jobs/timers/before-start-cancellation-expiry';
import { confirmReceipt } from '../ledger/receipts';
import { registerPaymentAccount } from '../payment-accounts';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { asCallerOf, TEST_USER_ID } from '../pg/route-test-kit';
import { seedOrgMember } from '../pg/test-parties';
import { useTxDriver as installTxDriver } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { Unauthenticated } from '../request-context';
import { day, outcomeOf, seedMoveInDraft, seedUpcomingLease, type UpcomingLease } from './test-kit';
import { endCancellation, proposeCancellation, recordPaperConsent } from './record';

// 起租前解除，真實 PostgreSQL 的併發（#1561）。PGlite 只有一條連線，測不到。只在有 TEST_DATABASE_URL 時執行。
//
// 每一組都測三種先後：同時開始、同意先拿到鎖、對方先拿到鎖。先後用另一條連線佔住對方要等的鎖來排，
// 並確認後到的那一方真的在等鎖，所以不是剛好沒有撞在一起。
// 每一次都只有一個成功，而且案件的狀態、應收與這一份解除的結果互相吻合。

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('起租前解除：真實 PostgreSQL 併發', () => {
  let db: PgTestDatabase;
  let pool: Pool;
  let withTx: WithTx;
  const orgId = newUlid();
  let partyId = '';
  let accountId = '';

  beforeAll(async () => {
    db = await createPgTestDatabase(adminUrl!, 6);
    pool = db.pool;
    withTx = createWithTx(pgDriver(pool));
    installTxDriver(pgDriver(pool));
    await db.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲')`, [orgId]);
    partyId = await seedOrgMember(withTx, orgId);
    const account = await inOrg((tx) => registerPaymentAccount(tx, { name: '帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, partyId));
    if (!account.ok) throw new Error('登錄帳戶失敗');
    accountId = account.id;
  });
  afterAll(async () => {
    installTxDriver(undefined);
    await db.close();
  });

  const inOrg = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);

  interface Pending extends UpcomingLease {
    cancellationId: string;
    inspectionId: string;
  }
  async function pendingLease(): Promise<Pending> {
    const lease = await seedUpcomingLease(withTx, { orgId, lessorPartyId: partyId });
    const inspectionId = await inOrg((tx) => seedMoveInDraft(tx, { orgId, caseId: lease.caseId, partyId }));
    const sent = await inOrg((tx) => proposeCancellation(tx, { caseId: lease.caseId, reason: '改變計畫', actorPartyId: partyId }));
    if (!sent.ok) throw new Error(`送出失敗：${sent.failure.reason}`);
    return { ...lease, inspectionId, cancellationId: sent.cancellation.id };
  }

  /** 每個動作回 true（成功）或 false（被擋下）。丟錯是測試失敗：同時發生時不得以死結或例外收場。 */
  type Action = (c: Pending) => Promise<boolean>;
  const agreeIn = async (tx: OrgTx, c: Pending, actorPartyId: string): Promise<boolean> => {
    const result = await recordPaperConsent(tx, {
      caseId: c.caseId,
      cancellationId: c.cancellationId,
      signerPartyIds: c.tenants,
      signedOn: day(0),
      evidence: { objectKey: `org/${orgId}/before-start-cancellation/test.pdf`, sha256: 'a'.repeat(64), fileName: '同意書.pdf', contentType: 'application/pdf' },
      actorPartyId,
    });
    return result.ok;
  };
  const agree: Action = (c) => inOrg((tx) => agreeIn(tx, c, partyId));
  const receipt: Action = (c) =>
    inOrg((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: c.caseId, purpose: 'rent', amount: 20000, valueDate: day(0), paymentAccountId: accountId, recordedByPartyId: partyId, onBehalf: false }),
    ).then((r) => r.ok);
  const submit: Action = (c) => inOrg((tx) => submitInspection(tx, { caseId: c.caseId, recordId: c.inspectionId, actorPartyId: partyId })).then((r) => r.ok);
  const withdraw: Action = (c) => inOrg((tx) => endCancellation(tx, { caseId: c.caseId, cancellationId: c.cancellationId, status: 'withdrawn', actorPartyId: partyId })).then((r) => r.ok);
  /** 每日排程。日期用期限的隔天，等於排程在午夜剛過時執行，而同意的交易在午夜前開始。 */
  const expire: Action = async (c) => {
    await withTx({ kind: 'org', orgId }, (tx) => beforeStartCancellationExpiryTimer.fire(tx, { subjectId: c.cancellationId, event: 'expired', date: day(8) }));
    return (await cancellationOf(c)).status === 'expired';
  };

  const cancellationOf = async (c: Pending) =>
    (await db.owner.query<{ status: string; interrupted_by: string | null; consents: number }>(
      `SELECT s.status, s.interrupted_by, (SELECT count(*)::int FROM org.before_start_cancellation_consents k WHERE k.cancellation_id = s.id) AS consents
         FROM org.before_start_cancellations s WHERE s.id = $1`,
      [c.cancellationId],
    )).rows[0];

  /** 有幾條連線正在等鎖。 */
  const waiting = async () => (await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n;
  async function untilWaiting(n: number): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      if ((await waiting()) >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`沒有等到 ${n} 條連線在等鎖`);
  }

  /** 用另一條連線先鎖住這一份解除，first 走到那裡停下，再放 second 進來，兩邊都在等鎖之後才放開。 */
  async function inOrder(c: Pending, first: Action, second: Action): Promise<[boolean, boolean]> {
    const gate: PoolClient = await pool.connect();
    try {
      await gate.query('BEGIN');
      await gate.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      const held = await gate.query('SELECT 1 FROM org.before_start_cancellations WHERE id = $1 FOR UPDATE', [c.cancellationId]);
      expect(held.rowCount).toBe(1);
      const a = first(c);
      a.catch(() => undefined);
      await untilWaiting(1);
      const b = second(c);
      b.catch(() => undefined);
      await untilWaiting(2);
      await gate.query('COMMIT');
      return await Promise.all([a, b]);
    } finally {
      gate.release();
    }
  }

  async function expectAgreed(c: Pending) {
    expect(await cancellationOf(c)).toEqual({ status: 'agreed', interrupted_by: null, consents: 2 });
    expect(await inOrg((tx) => outcomeOf(tx, c.caseId))).toEqual({ state: 'closed', activePeriods: 0, endSource: 'before_start_cancellation' });
    const other = await db.owner.query<{ journals: number; submitted: number }>(
      `SELECT (SELECT count(*)::int FROM org.ledger_journals WHERE case_id = $1) AS journals,
              (SELECT count(*)::int FROM org.inspection_records WHERE case_id = $1 AND state <> 'draft') AS submitted`,
      [c.caseId],
    );
    expect(other.rows).toEqual([{ journals: 0, submitted: 0 }]);
  }
  async function expectKept(c: Pending, status: string, interruptedBy: string | null) {
    expect(await cancellationOf(c)).toEqual({ status, interrupted_by: interruptedBy, consents: 0 });
    const outcome = await inOrg((tx) => outcomeOf(tx, c.caseId));
    expect(outcome).toMatchObject({ state: 'active', endSource: null });
    expect(outcome.activePeriods).toBeGreaterThanOrEqual(12);
  }

  describe.each([
    ['每日排程', expire, 'expired', null],
    ['登錄入帳', receipt, 'interrupted', 'receipt'],
    ['送出入住點交', submit, 'interrupted', 'move_in_submitted'],
    ['屋主收回', withdraw, 'withdrawn', null],
  ] as const)('同意與%s', (_label, other, status, interruptedBy) => {
    it('同意先到：同意成功，對方被擋下', async () => {
      const c = await pendingLease();
      expect(await inOrder(c, agree, other)).toEqual([true, false]);
      await expectAgreed(c);
    });

    it('對方先到：對方成功，同意被擋下，契約不變', async () => {
      const c = await pendingLease();
      expect(await inOrder(c, other, agree)).toEqual([true, false]);
      await expectKept(c, status, interruptedBy);
    });

    it('同時開始：每一次都只有一個成功', async () => {
      for (let i = 0; i < 6; i += 1) {
        const c = await pendingLease();
        const [agreed, others] = i % 2 === 0 ? await Promise.all([agree(c), other(c)]) : (await Promise.all([other(c), agree(c)])).reverse();
        expect([agreed, others].filter(Boolean)).toHaveLength(1);
        await (agreed ? expectAgreed(c) : expectKept(c, status, interruptedBy));
      }
    });
  });

  // 加入共同承租人先拿到案件的鎖，同意的交易在它提交之前就開始、停在等鎖。
  // now() 停在交易開始的時間，新成員的起點比它晚，所以用 now() 判斷「現任」會看不到剛加入的人。
  describe('同意與加入共同承租人', () => {
    interface Joining {
      c: Pending;
      /** 剛加入的共同承租人。 */
      added: string;
    }
    /** run 的交易先開始並等鎖，之後共同承租人才加入並提交。回傳 run 的結果。 */
    async function whileJoining<T>({ c, added }: Joining, run: (tx: OrgTx) => Promise<T>): Promise<T> {
      let lockHeld!: () => void;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (lockHeld = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      const join = inOrg(async (tx) => {
        await lockCase(tx, c.caseId);
        lockHeld();
        await released;
        return addCaseMember(tx, c.caseId, { partyId: added, relation: 'co_lessee' }, { actor: { partyId } });
      });
      join.catch(() => undefined);
      await held;
      const result = inOrg(run);
      result.catch(() => undefined);
      try {
        await untilWaiting(1);
      } finally {
        release();
      }
      expect(await join).toBe(true);
      return result;
    }
    async function joining(): Promise<Joining> {
      const c = await pendingLease();
      return { c, added: await inOrg((tx) => findOrCreateParty(tx, `late-${newUlid().toLowerCase()}@example.com`, '後來加的人')) };
    }
    const consentInput = (c: Pending, signerPartyIds: string[]) => ({
      caseId: c.caseId,
      cancellationId: c.cancellationId,
      signerPartyIds,
      signedOn: day(0),
      evidence: { objectKey: `org/${orgId}/before-start-cancellation/test.pdf`, sha256: 'a'.repeat(64), fileName: '同意書.pdf', contentType: 'application/pdf' },
      actorPartyId: partyId,
    });

    it('等鎖期間有人加入：少他一位就不結案，回報少了誰，契約不變', async () => {
      const j = await joining();
      const result = await whileJoining(j, (tx) => recordPaperConsent(tx, consentInput(j.c, j.c.tenants)));
      expect(result).toEqual({ ok: false, failure: { reason: 'signature_missing', missingPartyIds: [j.added] } });
      await expectKept(j.c, 'pending', null);
    });

    it('資料庫自己守住：不經過程式的檢查，等鎖期間有人加入時也不得轉成已同意', async () => {
      const j = await joining();
      const { c } = j;
      await expect(
        whileJoining(j, async (tx) => {
          await lockCase(tx, c.caseId);
          for (const tenant of c.tenants) {
            await tx.query(
              `INSERT INTO org.before_start_cancellation_consents
                 (id, org_id, case_id, cancellation_id, party_id, method, signed_on, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
               VALUES ($1, $2, $3, $4, $5, 'paper', $6::date, 'org/' || $2 || '/before-start-cancellation/test.pdf', repeat('a', 64), '同意書.pdf', 'application/pdf', $7)`,
              [newUlid(), orgId, c.caseId, c.cancellationId, tenant, day(0), partyId],
            );
          }
          await tx.query(`UPDATE org.before_start_cancellations SET status = 'agreed', ended_at = now(), ended_by_party_id = $2 WHERE id = $1`, [c.cancellationId, partyId]);
        }),
      ).rejects.toThrow(/每一位承租人與共同承租人都必須同意/);
      await expectKept(c, 'pending', null);
    });

    it('等鎖期間加入的人也簽了：每一位都有一筆同意才結案', async () => {
      const j = await joining();
      const result = await whileJoining(j, (tx) => recordPaperConsent(tx, consentInput(j.c, [...j.c.tenants, j.added])));
      expect(result.ok ? 'ok' : result.failure).toBe('ok');
      expect(await cancellationOf(j.c)).toEqual({ status: 'agreed', interrupted_by: null, consents: 3 });
    });

    it('同意先到：之後的加入被擋下，不會留下已結案卻有人沒同意', async () => {
      const c = await pendingLease();
      // 角色必須和成員列相同：不同時測試的身分會先改成員列，停在成員資格鎖，走不到要測的案件鎖
      const caller = { kind: 'org' as const, orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role: 'staff' as const, requestId: 't' };
      let response: Response | undefined;
      const join: Action = async () => {
        const request = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ email: `late-${newUlid().toLowerCase()}@example.com`, name: '後來加的人' }) });
        response = await asCallerOf(caller, () => postMember(request, { params: Promise.resolve({ id: c.caseId }) }));
        return response.ok;
      };
      expect(await inOrder(c, agree, join)).toEqual([true, false]);
      expect(response!.status).toBe(409);
      expect((await response!.json()).code).toBe('case_cancelled');
      await expectAgreed(c);
      const tenants = await db.owner.query(`SELECT 1 FROM org.case_members WHERE case_id = $1 AND relation IN ('lessee', 'co_lessee')`, [c.caseId]);
      expect(tenants.rowCount).toBe(2);
    });
  });

  it('同意先開始，同時移除登記的人：移除等同意結束才成立，同意算數，不會互等', async () => {
    const actor = await seedOrgMember(withTx, orgId, '離職的人');
    const c = await pendingLease();
    const agreeAs: Action = (p) => withTx({ kind: 'org', orgId, partyId: actor, role: 'staff' }, (tx) => agreeIn(tx, p, actor));
    const remove: Action = async () => {
      // 另一條連線：db.owner 只有一條，拿來等鎖就數不了誰在等
      await withTx({ kind: 'org', orgId }, (tx) => tx.query('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = (SELECT id FROM control.users WHERE party_id = $2)', [orgId, actor]));
      return true;
    };
    expect(await inOrder(c, agreeAs, remove)).toEqual([true, true]);
    await expectAgreed(c);
    // 移除成立之後，同一個人的下一個動作在交易開頭就被拒絕
    const next = await pendingLease();
    await expect(agreeAs(next)).rejects.toThrow(Unauthenticated);
    expect(await cancellationOf(next)).toEqual({ status: 'pending', interrupted_by: null, consents: 0 });
  });

  it('同一份同意同時送兩次：只有一次成功，同意只記一次，只有一筆結案事件', async () => {
    const c = await pendingLease();
    expect((await Promise.all([agree(c), agree(c)])).filter(Boolean)).toHaveLength(1);
    await expectAgreed(c);
    expect((await db.owner.query(`SELECT 1 FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [c.caseId])).rowCount).toBe(1);
  });

  it('同時送出兩份：只有一份成立', async () => {
    const lease = await seedUpcomingLease(withTx, { orgId, lessorPartyId: partyId });
    const send = () => inOrg((tx) => proposeCancellation(tx, { caseId: lease.caseId, reason: '改變計畫', actorPartyId: partyId }));
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => (r.ok ? 'sent' : r.failure.reason)).sort()).toEqual(['already_pending', 'sent']);
  });

  // src/lib/ledger/lock-order.guard.test.ts 登記的執行測試（#1784）：先等案件，等到之前不得碰押金台帳，否則會和入帳互等
  it.each([
    ['送出', async () => ({ ...(await seedUpcomingLease(withTx, { orgId, lessorPartyId: partyId })), inspectionId: '', cancellationId: '' }), ((c) => inOrg((tx) => proposeCancellation(tx, { caseId: c.caseId, reason: '改變計畫', actorPartyId: partyId })).then((r) => r.ok)) as Action],
    ['同意', pendingLease, agree],
  ] as const)('上鎖順序：案件被別的交易鎖住時，解除在案件這一關等，還沒有鎖押金台帳（%s）', async (_label, seed, action) => {
    const c = await seed();
    const gate: PoolClient = await pool.connect();
    try {
      await gate.query('BEGIN');
      await gate.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      expect((await gate.query('SELECT 1 FROM org.cases WHERE id = $1 FOR NO KEY UPDATE', [c.caseId])).rowCount).toBe(1);
      const done = action(c);
      done.catch(() => undefined);
      await untilWaiting(1);
      const ledger = await inOrg((tx) => tx.query('SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE NOWAIT', [c.caseId]));
      expect(ledger.rows).toHaveLength(1);
      await gate.query('COMMIT');
      expect(await done).toBe(true);
    } finally {
      gate.release();
    }
  });

  it('送出與登錄入帳同時發生：不會留下「已有入帳而仍在等同意」', async () => {
    for (let i = 0; i < 6; i += 1) {
      const lease = await seedUpcomingLease(withTx, { orgId, lessorPartyId: partyId });
      const c = { ...lease, inspectionId: '', cancellationId: '' };
      const [sent, paid] = await Promise.all([inOrg((tx) => proposeCancellation(tx, { caseId: lease.caseId, reason: '改變計畫', actorPartyId: partyId })), receipt(c)]);
      expect(paid).toBe(true);
      expect(sent.ok ? await cancellationOf({ ...c, cancellationId: sent.cancellation.id }) : sent.failure.reason).toEqual(
        sent.ok ? { status: 'interrupted', interrupted_by: 'receipt', consents: 0 } : 'has_receipts',
      );
    }
  });
});
