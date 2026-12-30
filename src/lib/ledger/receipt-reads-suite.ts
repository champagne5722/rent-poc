import { SET_MEMBER_NAME_SQL } from '../pg/test-parties';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openCaseLedger } from '@/lib/case-ledger';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { signCaseContract } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { confirmReceipt } from './confirm-receipt';
import { reverseJournal } from './post';
import { listPeriodViews, listReceipts, type ReceiptListItem } from './receipt-reads';

// 屋主（案件的出租人）讀業者登錄的入帳（#1591，migration 0516）。PGlite 與真實 PostgreSQL 共用這份測試本體。
// 屋主讀到的和主辦組織相同，只差兩處：收款帳戶名稱是空值，以及與讀不到的證明檔重複使用（evidenceReuseOf）依讀的人調整。收款帳戶的讀取權限不變：屋主只多知道「是不是現金收取」。

export function describeOwnerReceiptReads(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    let tenant: Actor;
    let bankAccount: string;
    let cashAccount: string;

    const read = (actor: Actor, caseId: string) => env.as(actor, (tx) => listReceipts(tx, caseId));
    const ownerView = (receipts: ReceiptListItem[]) => receipts.map((r) => ({ ...r, accountName: null }));

    /** 業者主辦、已開帳務的案件。成員的關係由呼叫端給。 */
    async function openedCase(caseKind: 'master_lease' | 'lease' | 'sublease', members: Array<[Actor, string]>): Promise<string> {
      const { unitId } = await env.ownerUnit();
      // 包租案件來自已接受的申請：出租人才是屋主本人（migration 0610）。沒有來源申請的包租案件，出租人照員工關係處理
      const requestId = caseKind === 'master_lease' ? await env.kit.seedRequest('accepted', [unitId], { kind: 'master_lease' }) : null;
      const caseId = await env.kit.seedCase(requestId, unitId, { caseKind, state: 'active' });
      for (const [actor, relation] of members) {
        await env.ownerQuery('INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)', [newUlid(), env.practice.orgId, caseId, actor.partyId, relation], env.practice.orgId);
      }
      await env.as(env.practice, async (tx) => {
        await signCaseContract(tx, caseId, { kind: caseKind });
        await openCaseLedger(tx, caseId, { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 });
      });
      return caseId;
    }

    /** 業者登錄一筆租金入帳。帶 file 時附證明檔，file 相同就是同一份檔案。回傳入帳確認。 */
    async function record(caseId: string, amount: number, paymentAccountId = bankAccount, file?: string) {
      const evidence = file === undefined ? undefined : {
        objectKey: `org/${env.practice.orgId}/ledger/receipt-evidence/${newUlid()}.pdf`,
        sha256: createHash('sha256').update(file).digest('hex'),
        fileName: '匯款單.pdf',
        contentType: 'application/pdf',
      };
      const result = await env.as(env.practice, (tx) =>
        confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount, valueDate: '2026-11-08', paymentAccountId, recordedByPartyId: env.practice.partyId, onBehalf: false, evidence }),
      );
      if (!result.ok) throw new Error(`入帳失敗：${JSON.stringify(result.failure)}`);
      return result.confirmation;
    }

    beforeAll(async () => {
      env = await open();
      tenant = await env.newOrg();
      const registered = await env.as(env.practice, (tx) =>
        registerPaymentAccount(tx, { name: '業者的收租帳戶', holderKind: 'manager', holderName: '安心代管', method: 'bank', bankCode: '812', accountLast4: '0123' }, env.practice.partyId),
      );
      if (!registered.ok || !registered.cashAccountId) throw new Error('登錄收款帳戶失敗');
      bankAccount = registered.id;
      cashAccount = registered.cashAccountId;
    }, 120_000);
    afterAll(() => env?.close());

    describe.each([
      ['包租案件', 'master_lease'],
      ['代管的租賃案件', 'lease'],
    ] as const)('%s', (_label, caseKind) => {
      it('屋主讀得到每一筆，合計和應收期別的已入帳金額一致', async () => {
        const caseId = await openedCase(caseKind, [[env.owner, 'lessor']]);
        await record(caseId, 30000);
        await record(caseId, 12000, cashAccount);
        const receipts = await read(env.owner, caseId);
        expect(receipts.map((r) => [r.amount, r.valueDate, r.purpose, r.accountName])).toEqual([
          [12000, '2026-11-08', 'rent', null],
          [30000, '2026-11-08', 'rent', null],
        ]);
        const periods = await env.as(env.owner, (tx) => listPeriodViews(tx, caseId));
        expect(periods.reduce((sum, p) => sum + p.allocated, 0)).toBe(42000);
      });

      it('來源：業者登錄的現金收取，屋主讀到的也是現金收取', async () => {
        const caseId = await openedCase(caseKind, [[env.owner, 'lessor']]);
        await record(caseId, 30000);
        await record(caseId, 12000, cashAccount);
        expect((await read(env.owner, caseId)).map((r) => [r.amount, r.source, r.isCash])).toEqual([
          [12000, 'manual', true],
          [30000, 'manual', false],
        ]);
      });

      it('登錄者：屋主讀到業者登錄者的顯示名稱，和主辦組織讀到的相同', async () => {
        const caseId = await openedCase(caseKind, [[env.owner, 'lessor']]);
        await record(caseId, 30000);
        const [{ display_name: practiceName }] = await env.ownerQuery<{ display_name: string }>('SELECT display_name FROM control.parties WHERE id = $1', [env.practice.partyId]);
        for (const actor of [env.practice, env.owner]) {
          expect(await read(actor, caseId)).toEqual([expect.objectContaining({ recordedByPartyId: env.practice.partyId, recordedByName: practiceName })]);
        }
      });

      it('登錄者也是案件成員、主辦組織替他填了姓名：主辦組織與屋主讀到的登錄者相同，都是他的帳號名稱（#1783）', async () => {
        const caseId = await openedCase(caseKind, [[env.owner, 'lessor'], [env.practice, 'mandatary']]);
        const [{ id: memberId }] = await env.ownerQuery<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'mandatary'`, [caseId], env.practice.orgId);
        await env.ownerQuery(SET_MEMBER_NAME_SQL, [memberId, '主辦填的姓名'], env.practice.orgId);
        await record(caseId, 30000);
        const [{ display_name: accountName }] = await env.ownerQuery<{ display_name: string }>('SELECT display_name FROM control.parties WHERE id = $1', [env.practice.partyId]);
        expect((await read(env.practice, caseId))[0].recordedByName).toBe(accountName);
        expect((await read(env.owner, caseId))[0].recordedByName).toBe(accountName);
      });

      it('沖銷：業者沖銷其中一筆之後，屋主讀到同一筆已沖銷，其他欄位也和主辦組織相同', async () => {
        const caseId = await openedCase(caseKind, [[env.owner, 'lessor']]);
        const wrong = await record(caseId, 30000);
        await record(caseId, 12000, cashAccount);
        const reversed = await env.as(env.practice, (tx) => reverseJournal(tx, { journalId: wrong.journalId, eventId: newUlid(), reason: '金額登錄錯誤', effectiveDate: '2026-11-09', caseId }));
        expect(reversed.ok).toBe(true);
        const host = await read(env.practice, caseId);
        expect(host.map((r) => [r.amount, r.reversed, r.accountName])).toEqual([
          [12000, false, expect.any(String)],
          [30000, true, '業者的收租帳戶'],
        ]);
        expect(await read(env.owner, caseId)).toEqual(ownerView(host));
      });
    });

    describe('證明檔重複使用：屋主不得從入帳明細得知別件案件的入帳', () => {
      const reuse = async (actor: Actor, caseId: string) => (await read(actor, caseId)).map((r) => [r.id, r.evidenceReuseOf]);

      it('同一份證明檔先用在別件案件：屋主讀到空值，主辦組織照舊讀到那一筆', async () => {
        const otherCase = await openedCase('lease', []);
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const file = newUlid();
        const other = await record(otherCase, 30000, bankAccount, file);
        const own = await record(caseId, 30000, bankAccount, file);
        expect(await reuse(env.practice, caseId)).toEqual([[own.id, other.id]]);
        const seen = await read(env.owner, caseId);
        expect(seen.map((r) => [r.id, r.hasEvidence, r.evidenceReuseOf])).toEqual([[own.id, true, null]]);
        expect(JSON.stringify(seen)).not.toContain(other.id);
      });

      it('同一位屋主是兩件案件的出租人，業者用同一份證明檔登錄兩件：屋主讀得到另一件的入帳編號', async () => {
        const otherCase = await openedCase('lease', [[env.owner, 'lessor']]);
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const file = newUlid();
        const other = await record(otherCase, 30000, bankAccount, file);
        const own = await record(caseId, 30000, bankAccount, file);
        for (const actor of [env.practice, env.owner]) expect(await reuse(actor, caseId)).toEqual([[own.id, other.id]]);
      });

      it('同一件案件內重複使用：屋主照舊讀到同一件案件的那一筆', async () => {
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const file = newUlid();
        const first = await record(caseId, 30000, bankAccount, file);
        const second = await record(caseId, 12000, bankAccount, file);
        for (const actor of [env.practice, env.owner]) expect(await reuse(actor, caseId)).toEqual([[second.id, first.id], [first.id, null]]);
      });

      it('先用在別件案件，之後在這件案件用了兩次：屋主讀到這件案件裡最早的那一筆，讀不到別件案件的', async () => {
        const otherCase = await openedCase('lease', []);
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const file = newUlid();
        const other = await record(otherCase, 30000, bankAccount, file);
        const first = await record(caseId, 30000, bankAccount, file);
        const second = await record(caseId, 12000, bankAccount, file);
        expect(await reuse(env.practice, caseId)).toEqual([[second.id, other.id], [first.id, other.id]]);
        expect(await reuse(env.owner, caseId)).toEqual([[second.id, first.id], [first.id, null]]);
      });
    });

    it('入帳對不到是不是現金：讀取失敗，不當成使用者登錄', async () => {
      const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
      await record(caseId, 12000, cashAccount);
      // 正常情況不會發生（入帳與收款帳戶有外鍵）。把函式暫時換成不回任何列，模擬對不到
      const [{ definition }] = await env.ownerQuery<{ definition: string }>(`SELECT pg_get_functiondef('registry.case_receipt_cash(text)'::regprocedure) AS definition`);
      await env.ownerQuery(
        `CREATE OR REPLACE FUNCTION registry.case_receipt_cash(p_case_id text) RETURNS TABLE (receipt_confirmation_id text, is_cash boolean)
         LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, registry, pg_temp AS $$ SELECT NULL::text, NULL::boolean WHERE false $$`,
      );
      try {
        for (const actor of [env.practice, env.owner]) await expect(read(actor, caseId)).rejects.toThrow(`入帳對不到是不是現金收取（案件 ${caseId}）`);
      } finally {
        await env.ownerQuery(definition);
      }
      expect((await read(env.owner, caseId)).map((r) => r.isCash)).toEqual([true]);
    });

    describe('收款帳戶與入帳的讀取權限不變', () => {
      it('關係已結束的出租人：結束前讀得到，結束後入帳與是不是現金都是零列', async () => {
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        await record(caseId, 30000);
        expect(await read(env.owner, caseId), '對照：結束前').toHaveLength(1);
        await env.ownerQuery(
          `UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE case_id = $1 AND party_id = $2`,
          [caseId, env.owner.partyId],
          env.practice.orgId,
        );
        expect(await read(env.owner, caseId)).toEqual([]);
        expect(await env.as(env.owner, async (tx) => (await tx.query('SELECT * FROM registry.case_receipt_cash($1)', [caseId])).rows)).toEqual([]);
        expect(await read(env.practice, caseId), '主辦組織照舊').toHaveLength(1);
      });

      it('屋主直接讀收款帳戶是零列；registry.case_receipt_cash 只回入帳的編號與是不是現金收取', async () => {
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const receipt = await record(caseId, 12000, cashAccount);
        const seen = await env.as(env.owner, async (tx) => ({
          accounts: (await tx.query('SELECT * FROM org.payment_accounts WHERE id = ANY ($1)', [[bankAccount, cashAccount]])).rows,
          cash: (await tx.query('SELECT * FROM registry.case_receipt_cash($1)', [caseId])).rows,
        }));
        expect(seen).toEqual({ accounts: [], cash: [{ receipt_confirmation_id: receipt.id, is_cash: true }] });
      });

      it('讀完之後呼叫者的組織脈絡還原', async () => {
        const caseId = await openedCase('master_lease', [[env.owner, 'lessor']]);
        await record(caseId, 30000);
        const org = await env.as(env.owner, async (tx) => {
          expect(await listReceipts(tx, caseId)).toHaveLength(1);
          return (await tx.query<{ org: string }>(`SELECT current_setting('app.org_id', true) AS org`)).rows[0].org;
        });
        expect(org).toBe(env.owner.orgId);
      });

      it('承租人、轉租案件的屋主、別的組織與不存在的案件：入帳與是不是現金都是零列', async () => {
        const masterCase = await openedCase('master_lease', [[env.owner, 'lessor']]);
        const leaseCase = await openedCase('lease', [[env.owner, 'lessor'], [tenant, 'lessee']]);
        const subCase = await openedCase('sublease', [[env.owner, 'owner'], [tenant, 'lessee']]);
        for (const caseId of [masterCase, leaseCase, subCase]) {
          await record(caseId, 30000);
          expect(await read(env.practice, caseId), '對照：主辦組織讀得到').toHaveLength(1);
        }
        for (const [name, actor, caseId] of [
          ['代管租賃案件的承租人', tenant, leaseCase],
          ['轉租案件的承租人', tenant, subCase],
          ['轉租案件的屋主', env.owner, subCase],
          ['別的組織', env.stranger, masterCase],
          ['不存在的案件', env.owner, newUlid()],
        ] as const) {
          expect(await read(actor, caseId), name).toEqual([]);
          expect(await env.as(actor, async (tx) => (await tx.query('SELECT * FROM registry.case_receipt_cash($1)', [caseId])).rows), name).toEqual([]);
        }
      });
    });
  });
}
