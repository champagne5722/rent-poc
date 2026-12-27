import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit } from '../audit';
import { custodyLockedBy, handOver, type CaseCustodiesEnv } from '../case-store/case-custodies-suite';
import { insertCaseMember, withCaseMemberTx } from '../case-store';
import { latestConsent, recordConsent } from '../consent';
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
import { createHash } from 'node:crypto';
import { ORG_TABLE_CASES } from '../pg/rls-cases';
import { asRowOwner } from './boundary-suite';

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
    // 換手本身在接手方的鏈留一筆 case.handover，這裡看的是別的動作
    const seenBy = (orgId: string, caseId: string) =>
      env.withTx({ kind: 'org', orgId }, async (tx) => ({
        audit: (
          await tx.query<{ action: string; case_id: string | null }>(
            `SELECT action, payload ->> 'caseId' AS case_id FROM audit.events WHERE (payload ->> 'caseId' = $1 OR object_id = $1) AND action <> 'case.handover' ORDER BY seq`,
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
        { role: 'party_b', name: '承租人', email: 'b@example.com', signatureFields: [] },
        { role: 'party_a', name: '出租人', email: 'a@example.com', signatureFields: [] },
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

    /** 一個組織自己稽核鏈上的動作，依寫入順序。 */
    const chainOf = (orgId: string) =>
      env.withTx({ kind: 'org', orgId }, async (tx) =>
        (await tx.query<{ action: string; case_id: string | null }>(`SELECT action, payload ->> 'caseId' AS case_id FROM audit.events WHERE action <> 'case.handover' ORDER BY seq`)).rows,
      );
    /** 沒有登入的人用連結碼呼叫：交易沒有組織脈絡。 */
    const byLink = (sql: string, params: unknown[]) => env.withTx({ kind: 'control' }, async (tx) => (await tx.query(sql, params)).rows.length);
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const lockedBy = (caseId: string) => env.asOwner((query) => custodyLockedBy(query, env.orgA, caseId));

    it('接手的組織處理案件時記下告知同意：稽核在它自己的鏈，它讀得到，前一手讀不到；不得冒用別的鏈（#1594）', async () => {
      const caseId = await newCase();
      const consent = { notice: 'co_owner_consent_pii', subject: { partyId: lessee } } as const;
      const mine = await inA((tx) => recordConsent(tx, { ...consent, decision: 'agree', source: 'in_app' }));
      expect(mine.audit.chainId).toBe(env.orgA);
      await toB(caseId);
      const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) =>
        env.withTx({ kind: 'org', orgId: env.orgB }, async (tx) => {
          await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [env.orgB, caseId, env.orgA]);
          return fn(tx);
        });
      expect(await byB((tx) => latestConsent(tx, consent)), '前一手記的同意不給接手的組織').toBeNull();
      const theirs = await byB((tx) => recordConsent(tx, { ...consent, decision: 'object', source: 'in_app' }));
      expect(theirs).toMatchObject({ orgId: env.orgA, audit: { chainId: env.orgB } });
      expect(await byB((tx) => latestConsent(tx, consent))).toMatchObject({ id: theirs.id, decision: 'object' });
      expect(await inA((tx) => latestConsent(tx, consent))).toMatchObject({ id: mine.id, decision: 'agree' });

      const forge = (run: typeof byB, recordedBy: string | null, chain: string) =>
        run((tx) =>
          tx.query(
            `INSERT INTO org.consent_records (id, org_id, notice_type, notice_version, text_sha256, subject_party_id, decision, source, audit_chain_id, audit_seq, recorded_by_org_id)
             VALUES ($1, $2, 'esign', 1, repeat('a', 64), $3, 'agree', 'in_app', $4, 1, $5)`,
            [newUlid(), env.orgA, lessee, chain, recordedBy],
          ),
        );
      await expect(forge(byB, env.orgB, env.orgA), '記錄的組織和稽核鏈不同').rejects.toThrow();
      await expect(forge(byB, null, env.orgA), '接手的組織記成資料所在的組織').rejects.toThrow();
      await expect(forge(inA, env.orgB, env.orgB), '資料所在的組織記成接手的組織').rejects.toThrow();
    });

    it('次承租人用連結下載附件二：換手前記在原來的組織，換手後記在現在的經手方', async () => {
      const deliveryId = await inA((tx) => ORG_TABLE_CASES['org.sublease_consent_deliveries'].seed(tx, env.orgA));
      const [taskId, fileId] = [newUlid(), newUlid()];
      const caseId = await inA(async (tx) => {
        const { rows } = await tx.query<{ case_id: string; document_id: string }>('SELECT case_id, document_id FROM org.sublease_consent_deliveries WHERE id = $1', [deliveryId]);
        await tx.query(
          `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $1, 'sublease_consent', $3)`,
          [taskId, env.orgA, rows[0].document_id],
        );
        return rows[0].case_id;
      });
      await env.asOwner((query) =>
        asRowOwner(query, env.orgA, 'sign_task_files', () =>
          query(
            `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, object_key, sha256, byte_size, file_name, content_type, saved_at)
             VALUES ($1, $2, $3, 'signed_pdf', 'saved', $4, repeat('a', 64), 1, 'a.pdf', 'application/pdf', now())`,
            [fileId, env.orgA, taskId, `org/${env.orgA}/signed/${fileId}.pdf`],
          ),
        ),
      );
      const download = () => byLink('SELECT * FROM org.open_sublease_consent_link($1, true)', [hash(`penetration-consent:${env.orgA}`)]);
      const unlocked = await lockedBy(caseId);
      expect(await download()).toBe(1);
      expect(await lockedBy(caseId), '鎖住經手紀錄（#1594）').not.toBe(unlocked);
      const before = await chainOf(env.orgA);
      expect(before.at(-1)?.action).toBe('sublease_consent_delivery.download');
      await toB(caseId);
      expect(await download()).toBe(1);
      expect(await chainOf(env.orgA)).toEqual(before);
      expect((await chainOf(env.orgB)).at(-1)).toEqual({ action: 'sublease_consent_delivery.download', case_id: caseId });
    });

    it('對方用確認連結讀紙本掃描：換手前記在原來的組織，換手後記在現在的經手方', async () => {
      const id = await inA((tx) => ORG_TABLE_CASES['org.paper_confirmations'].seed(tx, env.orgA));
      const caseId = await newCase({ state: 'signing' });
      await env.asOwner((query) =>
        asRowOwner(query, env.orgA, 'contracts', () =>
          query(
            `UPDATE org.contracts SET case_id = $1 WHERE id = (SELECT t.subject_id FROM org.paper_confirmations c
               JOIN org.paper_signings p ON p.id = c.paper_signing_id JOIN org.sign_tasks t ON t.id = p.sign_task_id WHERE c.id = $2)`,
            [caseId, id],
          ),
        ),
      );
      const read = () => byLink('SELECT * FROM org.read_paper_scan($1)', [hash(`penetration:${env.orgA}`)]);
      const unlocked = await lockedBy(caseId);
      expect(await read()).toBe(1);
      expect(await lockedBy(caseId), '鎖住經手紀錄（#1594）').not.toBe(unlocked);
      const before = await chainOf(env.orgA);
      expect(before.at(-1)?.action).toBe('vault.read');
      await toB(caseId);
      expect(await read()).toBe(1);
      expect(await chainOf(env.orgA)).toEqual(before);
      expect((await chainOf(env.orgB)).at(-1)).toEqual({ action: 'vault.read', case_id: caseId });
    });

    it('換手之後排的信：照樣寄出，前一手看不到收件人與內容', async () => {
      const caseId = await newCase();
      await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, new Date()));
      await toB(caseId);
      const rc: Extract<RequestContext, { kind: 'party' }> = { kind: 'party', userId: newUlid(), partyId: lessee, requestId: 't' };
      const receipt = await withCaseMemberTx(rc, { caseId, action: 'inspection.confirm' }, (tx) =>
        notify(tx, { kind: 'test.mail', title: '通知', body: '內文', linkPath: `/cases/${caseId}`, email: { to: 'new-tenant@example.com', from: '租務通知', caseId } }),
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

    it('換手之前排的信：換手之後才寄出，前一手查不到信與寄送狀態；沒有換手的案件照舊查得到（#1594）', async () => {
      const [handed, kept] = [await newCase(), await newCase()];
      const queue = (caseId: string) =>
        inA((tx) => notify(tx, { kind: 'test.mail', title: '通知', body: '內文', inApp: false, email: { to: 'tenant@example.com', from: '租務通知', caseId } }));
      const receipts = [await queue(handed), await queue(kept)];
      await toB(handed);
      const mailer = createMockMailer();
      for (const r of receipts) expect(await dispatchNotificationEmail(env.orgA, r.outboxId, { mailer: () => mailer })).toMatchObject({ kind: 'sent' });
      const seen = (r: (typeof receipts)[number]) =>
        inA(async (tx) => [
          (await tx.query<{ sent: boolean }>('SELECT sent_at IS NOT NULL AS sent FROM org.notification_emails WHERE id = $1', [r.emailId])).rows,
          (await tx.query<{ status: string }>('SELECT status FROM org.outbox WHERE id = $1', [r.outboxId])).rows,
        ]);
      expect(await seen(receipts[0])).toEqual([[], []]);
      expect(await seen(receipts[1])).toEqual([[{ sent: true }], [{ status: 'done' }]]);
    });

    it('排進佇列的簽署動作從合約、文件與點交證明找到案件，不必由呼叫端傳入（#1594）', async () => {
      const queued = async (table: string, type: string): Promise<[string | null, string | null]> => {
        const subject = await inA((tx) => ORG_TABLE_CASES[table].seed(tx, env.orgA));
        const outboxId = newUlid();
        await inA((tx) =>
          tx.query(`INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status) VALUES ($1, $2, 'void_sign_task', $3, $4, 'pending')`, [outboxId, env.orgA, type, subject]),
        );
        return inA(async (tx) => [
          (await tx.query<{ case_id: string | null }>('SELECT case_id FROM org.outbox WHERE id = $1', [outboxId])).rows[0].case_id,
          (await tx.query<{ case_id: string | null }>(`SELECT case_id FROM ${table} WHERE id = $1`, [subject])).rows[0].case_id,
        ]);
      };
      for (const [table, type] of [['org.documents', 'property_disclosure'], ['org.inspection_certificates', 'handover_certificate']] as const) {
        const [found, expected] = await queued(table, type);
        expect(expected, table).not.toBeNull();
        expect(found, table).toBe(expected);
      }
      const caseId = await newCase({ state: 'signing' });
      const contractId = newUlid();
      const found = await inA(async (tx) => {
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, env.orgA, caseId]);
        const { rows } = await tx.query<{ case_id: string }>(
          `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status) VALUES ($1, $2, 'void_sign_task', 'contract', $3, 'pending') RETURNING case_id`,
          [newUlid(), env.orgA, contractId],
        );
        return rows[0].case_id;
      });
      expect(found).toBe(caseId);
    });
  });
}
