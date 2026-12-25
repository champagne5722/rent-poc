import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit } from '../audit';
import { handOver, type CaseCustodiesEnv } from '../case-store/case-custodies-suite';
import { insertCaseMember, withCaseMemberTx } from '../case-store';
import { runScanTimers } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { createMockMailer } from '../mailer/mock-mailer';
import { dispatchNotificationEmail, notify } from '../notifications';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { createMockProvider } from '../signing-module/mock-adapter';
import { createSigningModule } from '../signing-module/module';
import type { SigningSubscriber } from '../signing-module/subscriber';
import type { FileStore } from '../file-store';

// 換手之後，承租人、排程、簽署回報與寄信做的事記在現在的經手方，前一手的稽核紀錄與站內通知沒有新的一筆（#1593）。
// PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是各個入口的公開介面：withCaseMemberTx、runScanTimers、簽署模組、dispatchNotificationEmail。

export function describeActorOfActions(label: string, open: () => Promise<CaseCustodiesEnv>): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    const lessee = newUlid();
    beforeAll(async () => {
      env = await open();
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'lessee@example.com', 'x')`, [lessee]));
    }, 120_000);
    afterAll(() => env?.close());

    const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA }, fn);
    const toB = (caseId: string) => env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
    async function newCase(columns: Record<string, string | null> = {}): Promise<string> {
      const row = { id: newUlid(), org_id: env.orgA, case_kind: 'lease', state: 'active', business_type: 'self_managed', title: '案件', ...columns };
      const names = Object.keys(row);
      await inA((tx) => tx.query(`INSERT INTO org.cases (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row)));
      return row.id;
    }
    /** 一個組織看得到的稽核與站內通知，只算和這件案件有關的。 */
    const seenBy = (orgId: string, caseId: string) =>
      env.withTx({ kind: 'org', orgId }, async (tx) => ({
        audit: (
          await tx.query<{ action: string; case_id: string | null }>(
            `SELECT action, payload ->> 'caseId' AS case_id FROM audit.events WHERE payload ->> 'caseId' = $1 OR object_id = $1 ORDER BY seq`,
            [caseId],
          )
        ).rows,
        notices: (await tx.query<{ kind: string }>(`SELECT kind FROM org.notifications WHERE link_path = $1 ORDER BY id`, [`/cases/${caseId}`])).rows.map((r) => r.kind),
      }));
    const NOTHING = { audit: [], notices: [] };
    /** 一個動作留下一筆稽核與一則站內通知。 */
    const act = async (tx: OrgTx, caseId: string, kind: string) => {
      await appendAudit(tx, { action: 'case_member.end', object: { type: 'case', id: caseId }, payload: { reason: 'test' } });
      await notify(tx, { kind, title: '通知', body: '內文', linkPath: `/cases/${caseId}` });
    };

    it('承租人的動作：換手前在原來的組織，換手後在現在的經手方並帶案件編號', async () => {
      const caseId = await newCase();
      await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, new Date()));
      const rc: Extract<RequestContext, { kind: 'party' }> = { kind: 'party', userId: newUlid(), partyId: lessee, requestId: 't' };
      const byLessee = (kind: string) => withCaseMemberTx(rc, { caseId, action: 'inspection.confirm' }, (tx) => act(tx, caseId, kind));

      await byLessee('test.before');
      const before = { audit: [{ action: 'case_member.end', case_id: null }], notices: ['test.before'] };
      expect(await seenBy(env.orgA, caseId)).toEqual(before);
      expect(await seenBy(env.orgB, caseId)).toEqual(NOTHING);

      await toB(caseId);
      await byLessee('test.after');
      expect(await seenBy(env.orgA, caseId)).toEqual(before);
      expect(await seenBy(env.orgB, caseId)).toEqual({ audit: [{ action: 'case_member.end', case_id: caseId }], notices: ['test.after'] });
    });

    it('排程：換手之後仍處理得到，委託到期的稽核與包租到期的通知都在現在的經手方', async () => {
      const mandate = await newCase({ case_kind: 'management', business_type: null, term_end: '2026-01-31' });
      const master = await newCase({ case_kind: 'master_lease', business_type: null, term_end: '2026-01-31' });
      await toB(mandate);
      await toB(master);
      const result = await runScanTimers(timerRegistry, { today: '2026-12-31', limit: 100 });
      expect(result.failures).toEqual([]);

      expect(await seenBy(env.orgA, mandate)).toEqual(NOTHING);
      expect((await seenBy(env.orgB, mandate)).audit).toEqual([{ action: 'case.mandate_end', case_id: mandate }]);
      expect(await seenBy(env.orgA, master)).toEqual(NOTHING);
      expect((await seenBy(env.orgB, master)).notices).toEqual(['master_lease.expiry']);
    });

    it('簽署回報：換手之後仍套用，結果與提交後的處理都記在現在的經手方', async () => {
      const caseId = await newCase({ state: 'signing' });
      const contractId = newUlid();
      await inA((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, env.orgA, caseId]));
      const subscriber: SigningSubscriber = {
        label: '合約',
        exists: async (tx, subject) => (await tx.query('SELECT 1 FROM org.contracts WHERE id = $1', [subject.id])).rows.length === 1,
        currentStatus: async () => 'signing',
        isCompleted: async () => false,
        onSent: async () => {},
        onOutcome: (tx, _subject, outcome) => act(tx, caseId, `test.${outcome.type}`),
        voidWithoutTask: async () => {},
        afterCompleted: async () => {},
        afterOutcome: async (_subject, outcome, { inOrg }) => {
          if (outcome.type === 'signer_signed') await inOrg((tx) => act(tx, caseId, 'test.after_commit'));
        },
      };
      const signing = createSigningModule({
        provider: { ...createMockProvider(), directEvents: ['signed', 'declined'], createTask: async () => ({ taskRef: 'ref-1' }) },
        subscribers: { contract: subscriber },
        files: {} as FileStore,
        db: {
          requestOrg: async () => ({ kind: 'org', orgId: env.orgA }),
          inOrg: (ctx, fn) => env.withTx(ctx, fn),
          inControl: (fn) => env.withTx({ kind: 'control' }, fn),
        },
      });
      await signing.send({ type: 'contract', id: contractId }, { fileName: 'x', pdf: new Uint8Array([1]), pageSize: { width: 1, height: 1 } }, [
        { role: 'party_b', name: '乙方', email: 'b@example.com', signatureFields: [] },
        { role: 'party_a', name: '甲方', email: 'a@example.com', signatureFields: [] },
      ]);
      await toB(caseId);
      const event = (type: 'signed' | 'declined', email: string) =>
        signing.ingestDirectEvent({ provider: 'mock', taskRef: 'ref-1', event: { type, email }, dedupKey: `${type}-${email}` });
      expect(await event('signed', 'b@example.com')).toEqual({ kind: 'done' });
      expect(await event('declined', 'a@example.com')).toEqual({ kind: 'done' });
      expect(await seenBy(env.orgA, caseId)).toEqual(NOTHING);
      const seen = await seenBy(env.orgB, caseId);
      expect(seen.notices).toEqual(['test.signer_signed', 'test.after_commit', 'test.declined']);
      expect(seen.audit).toEqual(Array(3).fill({ action: 'case_member.end', case_id: caseId }));
    });

    it('換手之後排的信：照樣寄出，前一手看不到收件人與內容', async () => {
      const caseId = await newCase();
      await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, new Date()));
      await toB(caseId);
      const rc: Extract<RequestContext, { kind: 'party' }> = { kind: 'party', userId: newUlid(), partyId: lessee, requestId: 't' };
      const receipt = await withCaseMemberTx(rc, { caseId, action: 'inspection.confirm' }, (tx) =>
        notify(tx, { kind: 'test.mail', title: '通知', body: '內文', linkPath: `/cases/${caseId}`, email: { to: 'new-tenant@example.com', from: '租務通知' } }),
      );
      const mailer = createMockMailer();
      expect(await dispatchNotificationEmail(env.orgA, receipt.outboxId, { mailer: () => mailer })).toMatchObject({ kind: 'sent' });
      const mails = (orgId: string) =>
        env.withTx({ kind: 'org', orgId }, async (tx) => [
          (await tx.query('SELECT 1 FROM org.notification_emails WHERE id = $1', [receipt.emailId])).rows.length,
          (await tx.query('SELECT 1 FROM org.outbox WHERE id = $1', [receipt.outboxId])).rows.length,
        ]);
      expect(await mails(env.orgA)).toEqual([0, 0]);
      expect(await seenBy(env.orgA, caseId)).toEqual(NOTHING);
      expect((await seenBy(env.orgB, caseId)).notices).toEqual(['test.mail']);
    });
  });
}
