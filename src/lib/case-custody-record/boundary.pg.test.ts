import { describe, expect, it } from 'vitest';
import { openCaseLedger } from '../case-ledger';
import { insertCaseEvent } from '../case-store';
import { handOver } from '../case-store/case-custodies-suite';
import { buildCaseEvent } from '../cases';
import { confirmReceipt } from '../ledger/receipts';
import { registerPaymentAccount, updatePaymentAccount } from '../payment-accounts';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { describeActorOfActions } from './actor-suite';
import { describeCustodyBoundary } from './boundary-suite';
import { getHandedOverCase } from './index';
import { describeHandedOverRecord } from './record-suite';
import { openPgEnv } from './test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCustodyBoundary('前一手的讀取界線', () => openPgEnv(adminUrl!));
  describeActorOfActions('換手之後的動作記在誰那裡', () => openPgEnv(adminUrl!));
  describeHandedOverRecord('前一手讀得到的紀錄', () => openPgEnv(adminUrl!));

  // 要兩條連線同時開著交易，PGlite 只有一條，所以只在這裡測
  it('換手前開始、換手後才提交的交易：換手前寫的屬於前一手的紀錄；換手後再寫就被拒，整個交易都不算數', async () => {
    const env = await openPgEnv(adminUrl!);
    try {
      const newCase = async () => {
        const id = newUlid();
        await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) =>
          tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [id, env.orgA]),
        );
        return id;
      };
      const add = (tx: OrgTx, caseId: string, note: string) => insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note }), actorPartyId: null });
      // 換手走擁有者的連線，在應用程式的交易還開著時就提交
      const toB = (caseId: string) => env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
      const notes = async (caseId: string) => (await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) => getHandedOverCase(tx, caseId)))!.events.map((e) => e.note);

      const kept = await newCase();
      await env.withTx({ kind: 'org', orgId: env.orgA }, async (tx) => {
        await add(tx, kept, '換手前寫的');
        await toB(kept);
      });
      expect(await notes(kept)).toEqual(['換手前寫的']);

      const refused = await newCase();
      const late = env.withTx({ kind: 'org', orgId: env.orgA }, async (tx) => {
        await add(tx, refused, '換手前寫的');
        await toB(refused);
        await add(tx, refused, '換手後寫的');
      });
      await expect(late).rejects.toMatchObject({ code: '42501' });
      expect(await notes(refused)).toEqual([]);
    } finally {
      await env.close();
    }
  });
  it('入帳還沒提交時換手：換手等入帳的交易結束，那個帳戶一樣鎖定', async () => {
    const env = await openPgEnv(adminUrl!);
    try {
      const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA }, fn);
      const caseId = newUlid();
      const account = { name: '帳戶', holderKind: 'other' as const, holderName: '持有人', method: 'bank' as const, bankCode: '812', accountLast4: '0123' };
      const paymentAccountId = await inA(async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [caseId, env.orgA]);
        await openCaseLedger(tx, caseId, { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 });
        const registered = await registerPaymentAccount(tx, account, null);
        if (!registered.ok) throw new Error(registered.error);
        return registered.id;
      });
      let handing: Promise<void> | undefined;
      await inA(async (tx) => {
        const received = await confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 1000, valueDate: '2026-11-08', paymentAccountId, recordedByPartyId: null, onBehalf: false });
        expect(received).toMatchObject({ ok: true });
        // 換手走擁有者的連線，這時還看不到上面的分錄
        handing = env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      await handing;
      expect(await inA((tx) => updatePaymentAccount(tx, paymentAccountId, { ...account, holderName: '改成別人' }))).toEqual({ ok: false, error: 'locked' });
    } finally {
      await env.close();
    }
  });
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
