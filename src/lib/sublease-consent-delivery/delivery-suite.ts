import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import type { MovableEnv } from '@/lib/movables/movable-test-env';
import { dbNow } from '@/lib/pg/clock';
import { newUlid } from '@/lib/pg/ulid';
import type { ControlTx } from '@/lib/pg/with-tx';
import { deliverConsentOnActivation, issueConsentLink, resendConsent } from './deliver';
import { hashDeliveryCode, openConsentFile, viewConsentLink } from './link';
import { composeConsentMail } from './mail';
import { getConsentDeliveryStatus } from './reads';

// 附件二的交付與公開下載連結（#1053，migration 0420）。安全相關：不登入的讀取。
// PGlite 與真實 PostgreSQL 共用這一份：連結的期限、作廢、下載上限、觸發器與稽核都在資料庫。
// 經由 route 與真正的簽完事件的案例在 src/app/api/cases/case-sublease-consent-delivery.route.test.ts。

const ADDRESS = '臺北市大安區和平東路一段 1 號 3 樓';
const codeOf = (url: string) => url.split('/sublease-consent/')[1].split(/\s/)[0];

export function describeConsentDelivery(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());
    beforeEach(() => {
      vi.stubEnv('APP_ORIGIN', 'https://rent.example.com/');
      setMailer(createMockMailer());
      return () => {
        setMailer(undefined);
        vi.unstubAllEnvs();
      };
    });

    const orgId = () => env.practice.orgId;
    const inHost = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.ownerQuery<T>(sql, params, orgId());
    const inControl = <T>(fn: (tx: ControlTx) => Promise<T>) => env.withTx({ kind: 'control' }, fn);

    interface Seeded {
      caseId: string;
      masterId: string;
      documentId: string;
      email: string;
    }

    /** 包租案件有出租人簽完並已保存的附件二，轉租案件連到它，次承租人是成員。 */
    async function seed(options: { state?: string; file?: boolean; email?: string } = {}): Promise<Seeded> {
      const [masterId, caseId, contractId, documentId, taskId, partyId] = Array.from({ length: 6 }, () => newUlid());
      const email = options.email ?? `tenant-${partyId.toLowerCase()}@example.com`;
      await inHost(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '李小姐')`, [partyId, email]);
      await inHost(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $3, 'active', 'master_lease', '包租'), ($2, $3, $4, 'sublease', '轉租')`, [masterId, caseId, orgId(), options.state ?? 'active']);
      await inHost(`INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, 'sublease', 'completed', $3::jsonb, '[]'::jsonb, $4)`, [
        contractId,
        orgId(),
        JSON.stringify({ propertyAddress: ADDRESS, rent: 20000 }),
        caseId,
      ]);
      await inHost(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await inHost(LINK_CASE_SQL, [caseId, 'sublet_under', masterId]);
      await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), orgId(), caseId, partyId]);
      await inHost(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', $4::jsonb)`, [documentId, orgId(), masterId, JSON.stringify({ units: [{ address: ADDRESS }] })]);
      await inHost(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
      if (options.file !== false) {
        await inHost(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'sublease_consent', $4)`, [taskId, orgId(), `ref-${taskId}`, documentId]);
        for (const kind of ['signed_pdf', 'audit_trail']) {
          await inHost(
            `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
             VALUES ($1, $2, $3, $4, 'saved', $5, $6, repeat('a', 64), 1, 'application/pdf')`,
            [newUlid(), orgId(), taskId, kind, `${kind}.pdf`, `org/${orgId()}/sign-tasks/${taskId}/${kind}.pdf`],
          );
        }
      }
      await inHost(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [documentId]);
      return { caseId, masterId, documentId, email };
    }

    const activate = (caseId: string) => env.as(env.practice, async (tx) => deliverConsentOnActivation(tx, caseId, await dbNow(tx)));
    const status = (caseId: string) => env.as(env.practice, (tx) => getConsentDeliveryStatus(tx, caseId));
    const issue = async (caseId: string) => {
      const result = await env.as(env.practice, (tx) => issueConsentLink(tx, caseId, env.practice.partyId));
      if (!result.ok) throw new Error(result.reason);
      return codeOf(result.linkPath);
    };
    const mails = (caseId: string) =>
      inHost<{ id: string; body_text: string; to_email: string }>(
        `SELECT e.id, e.body_text, e.to_email FROM org.notification_emails e JOIN org.sublease_consent_deliveries v ON v.notification_email_id = e.id WHERE v.case_id = $1 ORDER BY v.id`,
        [caseId],
      );
    const compose = (mail: { id: string; body_text: string }) => env.as(env.practice, (tx) => composeConsentMail(tx, mail.id, mail.body_text));
    const view = (code: string) => inControl((tx) => viewConsentLink(tx, code));
    const download = (code: string) => inControl((tx) => openConsentFile(tx, code));

    it('交付信的連結在派送時才產生：存下來的內文與資料列都沒有明碼，連結打得開附件二', async () => {
      const s = await seed();
      await activate(s.caseId);
      const [mail] = await mails(s.caseId);
      expect(mail.to_email).toBe(s.email);
      expect(mail.body_text).not.toContain('/sublease-consent/');
      const text = (await compose(mail))!;
      expect(text).toContain('https://rent.example.com/sublease-consent/');
      const code = codeOf(text);
      expect(await view(code)).toEqual({ practiceName: expect.any(String), propertyAddress: ADDRESS });
      expect(await download(code)).toMatchObject({ fileName: 'signed_pdf.pdf' });
      const stored = JSON.stringify([await mails(s.caseId), await inHost('SELECT * FROM org.sublease_consent_deliveries WHERE case_id = $1', [s.caseId])]);
      expect(stored).not.toContain(code);
      expect(stored).toContain(hashDeliveryCode(code));
    });

    it('連結 7 天有效，過期後打不開，狀態不再列出期限', async () => {
      const s = await seed();
      const code = await issue(s.caseId);
      const [row] = await inHost<{ days: number }>(`SELECT extract(epoch FROM link_expires_at - link_issued_at)::int / 86400 AS days FROM org.sublease_consent_deliveries WHERE case_id = $1`, [s.caseId]);
      expect(row.days).toBe(7);
      expect((await status(s.caseId)).linkExpiresAt).not.toBeNull();
      // 觸發器擋下改期限，測試關掉觸發器把時間往前撥
      await inHost('ALTER TABLE org.sublease_consent_deliveries DISABLE TRIGGER sublease_consent_deliveries_before_update');
      await inHost(`UPDATE org.sublease_consent_deliveries SET link_issued_at = now() - interval '8 days', link_expires_at = now() - interval '1 second' WHERE case_id = $1`, [s.caseId]);
      await inHost('ALTER TABLE org.sublease_consent_deliveries ENABLE TRIGGER sublease_consent_deliveries_before_update');
      expect(await view(code)).toBeNull();
      expect(await download(code)).toBeNull();
      expect(await status(s.caseId)).toMatchObject({ state: 'link_issued', linkExpiresAt: null });
    });

    it('取得新的連結：舊的立刻失效，新的有效；別件案件的連結不受影響', async () => {
      const s = await seed();
      const other = await issue((await seed()).caseId);
      const first = await issue(s.caseId);
      const second = await issue(s.caseId);
      expect(await view(first)).toBeNull();
      expect(await download(first)).toBeNull();
      expect(await view(second)).not.toBeNull();
      expect(await view(other)).not.toBeNull();
    });

    it('下載寫進稽核事件，payload 只有交付編號；看頁面不算下載；滿 20 次後失效', async () => {
      const s = await seed();
      const code = await issue(s.caseId);
      await view(code);
      expect((await status(s.caseId)).firstDownloadedAt).toBeNull();
      for (let i = 0; i < 20; i += 1) expect(await download(code), String(i)).not.toBeNull();
      expect(await download(code)).toBeNull();
      expect(await view(code)).toBeNull();
      const { rows: events } = await env.as(env.practice, (tx) => tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'sublease_consent_delivery.download' AND object_id = $1`, [s.caseId]));
      expect(events).toHaveLength(20);
      expect(Object.keys(events[0].payload)).toEqual(['delivery_id']);
      expect((await status(s.caseId)).firstDownloadedAt).not.toBeNull();
    });

    it('業者先取得連結：還沒寄出的信不再寄，剛轉交的連結維持有效', async () => {
      const s = await seed();
      await activate(s.caseId);
      const code = await issue(s.caseId);
      const [mail] = await mails(s.caseId);
      expect(await compose(mail)).toBeNull();
      expect(await view(code)).not.toBeNull();
      const now = await status(s.caseId);
      expect(now.state).toBe('link_issued');
      expect(now.deliveries.map((d) => d.result)).toEqual(['link_issued', 'cancelled']);
    });

    it('排信之後平台改成不寄信：不產生連結，狀態是還沒交付，不寫成已寄出', async () => {
      const s = await seed();
      await activate(s.caseId);
      const [mail] = await mails(s.caseId);
      setMailer(undefined);
      expect(await compose(mail)).toBeNull();
      await inHost(`UPDATE org.outbox SET status = 'skipped' WHERE subject_id = $1`, [mail.id]);
      expect(await status(s.caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [{ result: 'cancelled', sentAt: null }] });
    });

    it('寄送失敗後重試：每次換新的連結，前一次的失效', async () => {
      const s = await seed();
      await activate(s.caseId);
      const [mail] = await mails(s.caseId);
      const first = codeOf((await compose(mail))!);
      const second = codeOf((await compose(mail))!);
      expect(await view(first)).toBeNull();
      expect(await view(second)).not.toBeNull();
    });

    it('平台不寄信、沒有可寄的 email、沒有電子檔：不排信，照實記原因', async () => {
      setMailer(undefined);
      const off = await seed();
      await activate(off.caseId);
      expect(await mails(off.caseId)).toEqual([]);
      expect(await status(off.caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'mail_off', linkAvailable: true, deliveries: [{ origin: 'case_activated', result: 'not_sent' }] });
      setMailer(createMockMailer());
      const noEmail = await seed({ email: `tenant-${newUlid().toLowerCase()}@proxy.invalid` });
      await activate(noEmail.caseId);
      expect(await status(noEmail.caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'no_email', recipient: null, linkAvailable: true });
      const paper = await seed({ file: false });
      await activate(paper.caseId);
      expect(await status(paper.caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'no_file', linkAvailable: false });
      expect(await env.as(env.practice, (tx) => issueConsentLink(tx, paper.caseId, env.practice.partyId))).toEqual({ ok: false, reason: 'no_file' });
    });

    it('生效時的事件分別記下排入寄送、待轉交與沒有電子檔', async () => {
      const eventOf = async (caseId: string) => (await inHost<{ payload: { status: string } }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'sublease_consent_delivery'`, [caseId])).map((e) => e.payload.status);
      const queued = await seed();
      const paper = await seed({ file: false });
      for (const s of [queued, paper]) await activate(s.caseId);
      setMailer(undefined);
      const off = await seed();
      await activate(off.caseId);
      expect([await eventOf(queued.caseId), await eventOf(paper.caseId), await eventOf(off.caseId)]).toEqual([['queued'], ['no_file'], ['awaiting_link']]);
    });

    it('24 小時內最多重寄 3 次', async () => {
      const s = await seed();
      const resend = () => env.as(env.practice, (tx) => resendConsent(tx, s.caseId, env.practice.partyId));
      for (let i = 0; i < 3; i += 1) expect((await resend()).ok).toBe(true);
      expect(await resend()).toEqual({ ok: false, reason: 'rate_limited' });
    });

    it('還沒生效的轉租、別的組織的案件：不適用，什麼都不寫', async () => {
      const draft = await seed({ state: 'signing' });
      await activate(draft.caseId);
      expect(await status(draft.caseId)).toMatchObject({ applicable: false, state: null, deliveries: [] });
      const s = await seed();
      expect(await env.as(env.stranger, (tx) => getConsentDeliveryStatus(tx, s.caseId))).toMatchObject({ applicable: false });
      expect(await env.as(env.stranger, (tx) => issueConsentLink(tx, s.caseId, env.stranger.partyId))).toEqual({ ok: false, reason: 'not_applicable' });
      expect(await inHost('SELECT 1 FROM org.sublease_consent_deliveries WHERE case_id = ANY($1)', [[draft.caseId, s.caseId]])).toEqual([]);
    });

    it('資料庫擋下：別件包租案件的附件二、不是次承租人的收件人、改寫與刪除', async () => {
      const s = await seed();
      const other = await seed();
      const insert = (sql: string, params: unknown[]) => env.as(env.practice, (tx) => tx.query(sql, params));
      await expect(
        insert(`INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, document_id, origin, requested_by_party_id, code_hash) VALUES ($1, $2, $3, $4, 'link', $5, repeat('b', 64))`, [
          newUlid(), orgId(), s.caseId, other.documentId, env.practice.partyId,
        ]),
      ).rejects.toThrow(/必須是包租案件已簽完的附件二/);
      const emailId = newUlid();
      await inHost(`INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.consent_delivery', 'x@example.com', 'x', 'x', 'x')`, [emailId, orgId()]);
      await expect(
        insert(`INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, document_id, origin, recipient_party_id, recipient_email, notification_email_id) VALUES ($1, $2, $3, $4, 'case_activated', $5, 'x@example.com', $6)`, [
          newUlid(), orgId(), s.caseId, s.documentId, env.owner.partyId, emailId,
        ]),
      ).rejects.toThrow(/收件人必須是轉租案件現在的次承租人/);
      await issue(s.caseId);
      await expect(insert(`UPDATE org.sublease_consent_deliveries SET code_hash = repeat('c', 64) WHERE case_id = $1`, [s.caseId])).rejects.toThrow(/只增不改/);
      await expect(insert(`UPDATE org.sublease_consent_deliveries SET link_expires_at = now() + interval '1 year' WHERE case_id = $1`, [s.caseId])).rejects.toThrow(/permission denied/);
      await expect(insert('DELETE FROM org.sublease_consent_deliveries WHERE case_id = $1', [s.caseId])).rejects.toThrow(/permission denied/);
    });

    it('公開函式只收沒有身分的 control 交易；格式錯誤與查無都是零列', async () => {
      const code = await issue((await seed()).caseId);
      await expect(env.as(env.practice, (tx) => tx.query('SELECT * FROM org.open_sublease_consent_link($1, false)', [hashDeliveryCode(code)]))).rejects.toThrow(/control 交易/);
      expect(await view('A'.repeat(43))).toBeNull();
      const [fn] = await env.ownerQuery<{ pub: boolean; rw: boolean }>(`SELECT has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw FROM pg_proc p WHERE p.proname = 'open_sublease_consent_link'`);
      expect(fn).toEqual({ pub: false, rw: true });
    });
  });
}
