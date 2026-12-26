import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit } from '../audit';
import { authorize, bindAccessContext, checkAccess, Forbidden } from '../authorize';
import { openCaseLedger, setDefaultAccounts } from '../case-ledger';
import { attachContract, insertCaseMember, withCaseHandlerTx, withCaseMemberTx } from '../case-store';
import { handOver } from '../case-store/case-custodies-suite';
import { onContractOutcomeForCase } from '../case-store/contract-subscription';
import { openConsentFile, withdrawConsent } from '../co-owner-consent/repository';
import { confirmInspection } from '../inspection-records/repository';
import { confirmReceipt } from '../ledger/receipts';
import type { Mailer } from '../mailer';
import { createMockMailer } from '../mailer/mock-mailer';
import { dispatchNotificationEmail, notify } from '../notifications';
import { assertPaymentAccountsInOrg, deactivatePaymentAccount, listPaymentAccounts, registerPaymentAccount } from '../payment-accounts';
import { ORG_TABLE_CASES } from '../pg/rls-cases';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { recordConsentMailSent } from '../sublease-consent-delivery/mail';
import { applySigningResult } from '../transitions';
import { asRowOwner } from './boundary-suite';
import { getHandedOverCase } from './index';
import { openPgEnv, type CustodyRecordEnv } from './test-env';

// 換手與寫入同時發生（#1594，ADR-0122 決議 4）。要兩條連線同時開著交易，PGlite 只有一條，所以只有真實 PostgreSQL 版。
// 接縫是寫入的入口：authorize()、withCaseHandlerTx、withCaseMemberTx、系統工作的交易。換手由擁有者的連線直接寫經手紀錄。
//
// 兩個方向都要對：
// - 寫入先開始：換手等它提交，寫的內容屬於前一手的紀錄。
// - 換手先開始：寫入等它提交。前一手的寫入被拒，和案件不存在相同；成員與系統的動作記在現在的經手方。
const adminUrl = process.env.TEST_DATABASE_URL;

/** 讓另一條連線有時間走到等鎖的地方。 */
const pause = () => new Promise((resolve) => setTimeout(resolve, 500));

describe.skipIf(!adminUrl)('換手與寫入同時發生（真實 PostgreSQL）', () => {
  let env: CustodyRecordEnv;
  const [party, lessee] = [newUlid(), newUlid()];
  beforeAll(async () => {
    env = await openPgEnv(adminUrl!);
    await env.asOwner((query) =>
      query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'concurrent-staff@example.com', 'x'), ($2, 'concurrent-lessee@example.com', 'y')`, [party, lessee]),
    );
  }, 120_000);
  afterAll(() => env?.close());

  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA, partyId: party }, fn);
  const rcOf = (orgId: string): Extract<RequestContext, { kind: 'org' }> => ({ kind: 'org', orgId, hasPracticeEntity: false, userId: newUlid(), partyId: party, role: 'admin', requestId: 't' });
  /** 甲的 route：綁定身分、授權，再做事。 */
  const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) =>
    inA((tx) => {
      bindAccessContext(tx, rcOf(env.orgA));
      return fn(tx);
    });
  const toB = (caseId: string) => env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));

  async function newCase(state = 'active'): Promise<string> {
    const id = newUlid();
    await inA(async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '案件')`, [id, env.orgA, state]);
      await insertCaseMember(tx, id, { partyId: lessee, relation: 'lessee' }, new Date());
      await openCaseLedger(tx, id, { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 });
    });
    return id;
  }
  const newAccount = () =>
    inA(async (tx) => {
      const result = await registerPaymentAccount(tx, { name: '帳戶', holderKind: 'other', holderName: newUlid(), method: 'bank', bankCode: '812', accountLast4: '0123' }, null);
      if (!result.ok) throw new Error(result.error);
      return result.id;
    });
  /** 登錄收款的 route：先授權，再入帳。 */
  const receive = async (tx: OrgTx, caseId: string, paymentAccountId: string) => {
    await authorize(tx, 'ledger.record_payment', { type: 'case', id: caseId });
    return confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 1000, valueDate: '2026-11-08', paymentAccountId, recordedByPartyId: null, onBehalf: false });
  };

  /** 寫入的交易還開著時開始換手。回換手有沒有等它。 */
  async function handOverDuring(caseId: string, write: (then: () => Promise<void>) => Promise<unknown>): Promise<{ waited: boolean }> {
    let done = false;
    let waited = false;
    let handing: Promise<void> | undefined;
    const start = async () => {
      handing = toB(caseId);
      handing.then(() => (done = true), () => (done = true));
      await pause();
      waited = !done;
    };
    await write(start);
    await handing;
    return { waited };
  }
  /** 換手寫了還沒提交時開始寫入。回寫入的結果，與它有沒有等換手。 */
  async function writeDuringHandOver<T>(caseId: string, write: () => Promise<T>): Promise<{ result: Promise<T>; waited: boolean }> {
    let done = false;
    let waited = false;
    let result!: Promise<T>;
    await env.asOwner(async (query) => {
      await handOver(query, { orgId: env.orgA, caseId, to: env.orgB });
      result = write();
      result.then(() => (done = true), () => (done = true));
      await pause();
      waited = !done;
    });
    return { result, waited };
  }
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => '允許',
      (error: unknown) => {
        if (error instanceof Forbidden) return error.reason;
        throw error;
      },
    );
  const audits = (orgId: string, caseId: string) =>
    env.withTx({ kind: 'org', orgId }, async (tx) =>
      (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE object_id = $1 ORDER BY seq`, [caseId])).rows.map((r) => r.action),
    );
  /** 案件真正的入帳筆數，由擁有者查。 */
  const storedReceipts = (caseId: string) =>
    env.asOwner(async (query) => {
      await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
      return (await query('SELECT 1 FROM org.receipt_confirmations WHERE case_id = $1', [caseId])).rows.length;
    });

  describe('業者入帳', () => {
    it('入帳寫了還沒提交時換手：換手等它，前一手的紀錄有那一筆', async () => {
      const [caseId, account] = [await newCase(), await newAccount()];
      const { waited } = await handOverDuring(caseId, (handOverNow) =>
        asA(async (tx) => {
          expect(await receive(tx, caseId, account)).toMatchObject({ ok: true });
          await handOverNow();
        }),
      );
      expect(waited).toBe(true);
      expect((await inA((tx) => getHandedOverCase(tx, caseId)))!.receipts.map((r) => r.amount)).toEqual([1000]);
    });

    it('換手寫了還沒提交時入帳：入帳等它，之後和案件不存在相同，沒有留下入帳', async () => {
      const [caseId, account] = [await newCase(), await newAccount()];
      const { result, waited } = await writeDuringHandOver(caseId, () => outcome(asA((tx) => receive(tx, caseId, account))));
      expect([await result, waited]).toEqual(['object_not_found', true]);
      expect(await storedReceipts(caseId)).toBe(0);
    });
  });

  it('withCaseHandlerTx 在換手寫了還沒提交時開始：等到之後和案件不存在相同', async () => {
    const caseId = await newCase();
    let result!: Promise<string>;
    await env.asOwner(async (query) => {
      await handOver(query, { orgId: env.orgA, caseId, to: env.orgB });
      result = outcome(withCaseHandlerTx(rcOf(env.orgA), { caseId, action: 'case_member.manage' }, async () => undefined));
      await pause();
    });
    expect(await result).toBe('object_not_found');
  });

  it('只讀的請求不等換手：讀案件，與為了顯示按鈕而算的寫入權限', async () => {
    const caseId = await newCase();
    const { result, waited } = await writeDuringHandOver(caseId, () =>
      asA(async (tx) => {
        await authorize(tx, 'case.read_summary', { type: 'case', id: caseId });
        return (await checkAccess(tx, 'ledger.record_payment', { type: 'case', id: caseId })).allowed;
      }),
    );
    // 換手還沒提交，讀到的是換手前的樣子
    expect([await result, waited]).toEqual([true, false]);
  });

  /** 一個組織的稽核鏈上，和這件案件有關的動作。換手之後記在接手的組織的那幾筆帶案件編號。 */
  const about = (orgId: string, caseId: string, objectId: string) =>
    env.withTx({ kind: 'org', orgId }, async (tx) =>
      (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE (object_id IN ($1, $2) OR payload ->> 'caseId' = $1) AND action <> 'case_ledger.open' ORDER BY seq`, [caseId, objectId])).rows.map((r) => r.action),
    );
  /** 擁有者看到的現況，不受換手影響。 */
  const stateOf = (table: 'cases' | 'contracts' | 'inspection_records', column: 'state' | 'status', id: string) =>
    env.asOwner(async (query) => {
      await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
      return (await query<{ now: string }>(`SELECT ${column} AS now FROM org.${table} WHERE id = $1`, [id])).rows[0].now;
    });

  describe('承租人確認退租點交', () => {
    const rc: Extract<RequestContext, { kind: 'party' }> = { kind: 'party', userId: newUlid(), partyId: lessee, requestId: 't' };
    /** 退租中的自管案件，退租點交已送出，等承租人確認。 */
    async function movingOut(): Promise<{ caseId: string; recordId: string }> {
      const [caseId, recordId] = [await newCase('move_out'), newUlid()];
      await inA(async (tx) => {
        await tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id) VALUES ($1, $2, $3, 'move_out', '[]'::jsonb, $4)`, [recordId, env.orgA, caseId, party]);
        await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [recordId, party]);
      });
      return { caseId, recordId };
    }
    const confirm = ({ caseId, recordId }: { caseId: string; recordId: string }, then: () => Promise<void> = async () => {}) =>
      withCaseMemberTx(rc, { caseId, action: 'inspection.confirm' }, async (tx) => {
        expect(await confirmInspection(tx, recordId)).toMatchObject({ ok: true, completed: true, advance: { advanced: true } });
        await then();
      });
    const states = async ({ caseId, recordId }: { caseId: string; recordId: string }) => [await stateOf('inspection_records', 'state', recordId), await stateOf('cases', 'state', caseId)];
    const CONFIRMED = ['inspection.confirm', 'inspection.complete'];

    it('承租人先開始：換手等它，點交完成、案件進到結算，稽核在原來的組織', async () => {
      const at = await movingOut();
      expect(await handOverDuring(at.caseId, (handOverNow) => confirm(at, handOverNow))).toEqual({ waited: true });
      expect(await states(at)).toEqual(['confirmed', 'settling']);
      expect(await about(env.orgA, at.caseId, at.recordId)).toEqual(expect.arrayContaining(CONFIRMED));
      expect(await about(env.orgB, at.caseId, at.recordId)).toEqual([]);
    });

    it('換手先開始：承租人的確認等它，點交照樣完成、案件不會卡在退租中，稽核在現在的經手方，前一手沒有', async () => {
      const at = await movingOut();
      const before = await about(env.orgA, at.caseId, at.recordId);
      const { result, waited } = await writeDuringHandOver(at.caseId, () => confirm(at));
      await result;
      expect(waited).toBe(true);
      expect(await states(at)).toEqual(['confirmed', 'settling']);
      expect(await about(env.orgA, at.caseId, at.recordId)).toEqual(before);
      expect(await about(env.orgB, at.caseId, at.recordId)).toEqual(expect.arrayContaining(CONFIRMED));
    });
  });

  describe('簽署回報（系統工作）', () => {
    /** 簽署中的案件，合約等承租人簽。 */
    async function signing(): Promise<{ caseId: string; contractId: string }> {
      const [caseId, contractId] = [await newCase('signing'), newUlid()];
      await inA(async (tx) => {
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status) VALUES ($1, $2, $3, 'awaiting_tenant')`, [contractId, env.orgA, caseId]);
        await attachContract(tx, caseId, contractId);
      });
      return { caseId, contractId };
    }
    /** 和簽署模組同一個順序：合約先轉移，再通知案件，同一個交易（src/lib/contract-signing.ts）。 */
    const report = ({ caseId, contractId }: { caseId: string; contractId: string }, then: () => Promise<void> = async () => {}) =>
      env.withTx({ kind: 'org', orgId: env.orgA, system: true, record: { kind: 'case', id: caseId } }, async (tx) => {
        const declined = { type: 'declined', signer: { role: 'party_b', name: '承租人', email: 'concurrent-lessee@example.com' } } as const;
        expect(await applySigningResult(tx, contractId, declined)).toBe('declined');
        await onContractOutcomeForCase(tx, contractId, declined);
        await appendAudit(tx, { action: 'case_member.end', object: { type: 'case', id: caseId }, payload: { reason: 'test' } });
        await then();
      });
    const states = async ({ caseId, contractId }: { caseId: string; contractId: string }) => [await stateOf('contracts', 'status', contractId), await stateOf('cases', 'state', caseId)];

    it('回報先開始：換手等它，合約與案件都轉移，稽核在原來的組織', async () => {
      const at = await signing();
      expect(await handOverDuring(at.caseId, (handOverNow) => report(at, handOverNow))).toEqual({ waited: true });
      expect(await states(at)).toEqual(['declined', 'draft']);
      expect(await about(env.orgA, at.caseId, at.contractId)).toContain('case_member.end');
      expect(await about(env.orgB, at.caseId, at.contractId)).toEqual([]);
    });

    it('換手先開始：回報等它，合約與案件照樣轉移，稽核在現在的經手方，前一手沒有', async () => {
      const at = await signing();
      const before = await about(env.orgA, at.caseId, at.contractId);
      const { result, waited } = await writeDuringHandOver(at.caseId, () => report(at));
      await result;
      expect(waited).toBe(true);
      expect(await states(at)).toEqual(['declined', 'draft']);
      expect(await about(env.orgA, at.caseId, at.contractId)).toEqual(before);
      expect(await about(env.orgB, at.caseId, at.contractId)).toContain('case_member.end');
    });
  });

  it('撤下共有人同意書與開啟原檔，在換手寫了還沒提交時開始：等它，之後和同意書不存在相同', async () => {
    const [caseId, consentId] = [await newCase(), await inA((tx) => ORG_TABLE_CASES['org.co_owner_consents'].seed(tx, env.orgA))];
    await env.asOwner((query) =>
      asRowOwner(query, env.orgA, 'contracts', () => query('UPDATE org.contracts SET case_id = $1 WHERE id = (SELECT contract_id FROM org.co_owner_consents WHERE id = $2)', [caseId, consentId])),
    );
    const { result, waited } = await writeDuringHandOver(caseId, () => inA(async (tx) => [await withdrawConsent(tx, consentId), await openConsentFile(tx, consentId)]));
    expect([await result, waited]).toEqual([[{ outcome: 'not_found' }, null], true]);
  });

  describe('轉租同意書的信寄出之後的回寫（系統工作，先切經手方再鎖案件）', () => {
    /** 已簽約的轉租案件，附件二的交付信已排入。 */
    async function queued(): Promise<{ caseId: string; emailId: string }> {
      return inA(async (tx) => {
        const linkId = await ORG_TABLE_CASES['org.sublease_consent_deliveries'].seed(tx, env.orgA);
        const { rows } = await tx.query<{ case_id: string; contract_id: string; document_id: string }>('SELECT case_id, contract_id, document_id FROM org.sublease_consent_deliveries WHERE id = $1', [linkId]);
        const [{ case_id: caseId, contract_id, document_id }] = rows;
        await insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, new Date());
        const emailId = newUlid();
        await tx.query(
          `INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.consent_delivery', 'concurrent-lessee@example.com', '業者', '主旨', '內文')`,
          [emailId, env.orgA],
        );
        await tx.query(
          `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, recipient_email, notification_email_id)
           VALUES ($1, $2, $3, $4, $5, 'case_activated', $6, 'concurrent-lessee@example.com', $7)`,
          [newUlid(), env.orgA, caseId, contract_id, document_id, lessee, emailId],
        );
        return { caseId, emailId };
      });
    }
    const markSent = (emailId: string) => env.withTx({ kind: 'org', orgId: env.orgA, system: true }, (tx) => recordConsentMailSent(tx, emailId));

    it('換手寫了還沒提交時回寫：回寫等它，稽核在現在的經手方，前一手沒有', async () => {
      const { caseId, emailId } = await queued();
      const { result, waited } = await writeDuringHandOver(caseId, () => markSent(emailId));
      await result;
      expect([waited, await audits(env.orgA, caseId), await audits(env.orgB, caseId)]).toEqual([true, [], ['sublease_consent_delivery.send']]);
    });

    it('從佇列寄出，寄信途中換手：換手不必等，信只寄一次、記成已寄出，前一手查不到派送狀態', async () => {
      const caseId = await newCase();
      const receipt = await inA((tx) => notify(tx, { kind: 'test.mail', title: '通知', body: '內文', inApp: false, email: { to: 'concurrent-lessee@example.com', from: '業者', caseId } }));
      const mailer = createMockMailer();
      let release!: () => void;
      const sending = new Promise<void>((resolve) => (release = resolve));
      const slow: Mailer = { ...mailer, send: async (message) => (await sending, mailer.send(message)) };
      const result = dispatchNotificationEmail(env.orgA, receipt.outboxId, { mailer: () => slow });
      await pause();
      // 對外寄信時沒有開著的交易，所以換手不必等寄信
      await toB(caseId);
      release();
      expect(await result).toMatchObject({ kind: 'sent' });
      const seen = await inA(async (tx) => (await tx.query('SELECT 1 FROM org.outbox WHERE id = $1', [receipt.outboxId])).rows.length);
      const stored = await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        return (await query<{ status: string }>('SELECT status FROM org.outbox WHERE id = $1', [receipt.outboxId])).rows;
      });
      expect([mailer.sent.length, seen, stored]).toEqual([1, 0, [{ status: 'done' }]]);
    });
  });

  describe('收款帳戶', () => {
    const lockedOf = async (id: string) => (await inA(listPaymentAccounts)).find((a) => a.id === id)?.locked;

    it('設定預設帳戶寫了還沒提交時換手：換手等它，那個帳戶鎖定', async () => {
      const [caseId, account] = [await newCase(), await newAccount()];
      const { waited } = await handOverDuring(caseId, (handOverNow) =>
        asA(async (tx) => {
          await authorize(tx, 'ledger.configure_case', { type: 'case', id: caseId });
          expect(await setDefaultAccounts(tx, caseId, { rentAccountId: account })).toEqual({ ok: true });
          await handOverNow();
        }),
      );
      expect([waited, await lockedOf(account)]).toEqual([true, true]);
    });

    it('換手寫了還沒提交時設定預設帳戶：設定被拒，案件的預設帳戶沒有被改', async () => {
      const [caseId, account] = [await newCase(), await newAccount()];
      const { result } = await writeDuringHandOver(caseId, () =>
        outcome(
          asA(async (tx) => {
            await authorize(tx, 'ledger.configure_case', { type: 'case', id: caseId });
            await setDefaultAccounts(tx, caseId, { rentAccountId: account });
          }),
        ),
      );
      expect(await result).toBe('object_not_found');
      const stored = await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        return (await query<{ id: string | null }>('SELECT default_rent_account_id AS id FROM org.cases WHERE id = $1', [caseId])).rows[0].id;
      });
      expect(stored).toBeNull();
    });

    it('停用帳戶與換手同時發生：兩邊都完成，不互等', async () => {
      const [caseId, account] = [await newCase(), await newAccount()];
      const { waited } = await handOverDuring(caseId, (handOverNow) =>
        inA(async (tx) => {
          expect(await deactivatePaymentAccount(tx, account)).toEqual({ ok: true });
          await handOverNow();
        }),
      );
      expect(waited).toBe(true);
      expect(await inA((tx) => getHandedOverCase(tx, caseId))).not.toBeNull();
    });

    // 換手依編號的順序鎖帳戶。這裡讓資料列的實際順序和編號相反，沒有排序時兩邊會互等
    it('同時檢查兩個帳戶：依編號的順序鎖，和換手的順序相同，不互等', async () => {
      const [small, large] = [newUlid(), newUlid()].sort();
      await inA(async (tx) => {
        for (const id of [large, small]) {
          await tx.query(
            `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4) VALUES ($1, $2, '帳戶', 'other', $1, 'general', '812', '0123')`,
            [id, env.orgA],
          );
        }
      });
      let checking!: Promise<unknown>;
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        const lock = (id: string) => query('SELECT 1 FROM org.payment_accounts WHERE id = $1 FOR NO KEY UPDATE', [id]);
        await lock(small);
        checking = inA(async (tx) => {
          await tx.query('SET LOCAL enable_indexscan = off');
          await tx.query('SET LOCAL enable_bitmapscan = off');
          return assertPaymentAccountsInOrg(tx, [large, small]);
        });
        checking.catch(() => undefined);
        await pause();
        await lock(large);
      });
      expect(await checking).toEqual({ ok: true });
    });
  });
});
