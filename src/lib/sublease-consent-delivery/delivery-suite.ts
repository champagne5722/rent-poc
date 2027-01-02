import { CLEAR_CASE_MEMBER_NAMES_SQL } from '../pg/test-parties';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, replaceTenantMemberEmail } from '@/lib/case-store';
import { lockCase } from '@/lib/case-store/case-lock';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import type { MovableEnv } from '@/lib/movables/movable-test-env';
import { dbNow } from '@/lib/pg/clock';
import { newUlid } from '@/lib/pg/ulid';
import type { ControlTx } from '@/lib/pg/with-tx';
import { deliverMissingConsents, issueConsentLink, resendConsent } from './deliver';
import { hashDeliveryCode, locateConsentFile, recordConsentDownload, viewConsentLink } from './link';
import { composeConsentMail, recordConsentMailSent } from './mail';
import { getConsentDeliveryStatus } from './reads';
import { recordDeliveryEvent } from './store';

// 附件二的交付與公開下載連結（#1053，migration 0420）。安全相關：不登入的讀取。
// PGlite 與真實 PostgreSQL 共用這一份：連結的期限、作廢、下載上限、觸發器與稽核都在資料庫。
// 經由 route 與真正的簽完事件的案例在 src/app/api/cases/case-sublease-consent-delivery.route.test.ts。

const ADDRESS = '臺北市大安區和平東路一段 1 號 3 樓';
const codeOf = (url: string) => url.split('/sublease-consent/')[1].split(/\s/)[0];

/** 等到至少有一個連線在等鎖。pg_locks 任何角色都讀得到。 */
async function waitUntilSomeoneWaits(count: () => Promise<number>): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if ((await count()) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('等了 5 秒，沒有連線在等鎖');
}

/**
 * `concurrentConnections`：這個環境的每個交易是不是各自一條連線。真實 PostgreSQL 是，PGlite 只有一條，
 * 一個交易持鎖等另一個交易時會卡死，所以兩條連線互相等待的案例只在真實 PostgreSQL 執行。
 */
export function describeConsentDelivery(label: string, open: () => Promise<MovableEnv>, options: { concurrentConnections?: boolean } = {}): void {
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
      contractId: string;
      partyId: string;
      email: string;
    }

    /** 包租案件有出租人簽完並已保存的附件二，轉租案件連到它，次承租人是成員。 */
    async function seed(options: { state?: string; file?: boolean; email?: string; member?: boolean } = {}): Promise<Seeded> {
      const [masterId, caseId, contractId, documentId, taskId, partyId] = Array.from({ length: 6 }, () => newUlid());
      const email = options.email ?? `tenant-${partyId.toLowerCase()}@example.com`;
      await inHost(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '李小姐')`, [partyId, email]);
      await inHost(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $3, 'active', 'master_lease', '包租'), ($2, $3, $4, 'sublease', '轉租')`, [masterId, caseId, orgId(), options.state ?? 'active']);
      await inHost(`INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, 'sublease', $5, $3::jsonb, '[]'::jsonb, $4)`, [
        contractId,
        orgId(),
        JSON.stringify({ propertyAddress: ADDRESS, rent: 20000, tenantName: '李小姐', tenantEmail: options.member === false ? '' : email }),
        caseId,
        options.state === 'signing' ? 'awaiting_tenant' : options.state === 'draft' ? 'draft' : 'completed',
      ]);
      await inHost(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await inHost(LINK_CASE_SQL, [caseId, 'sublet_under', masterId]);
      // 承租人的姓名不另外存：主辦組織讀到的是合約上的乙方姓名（migration 0611）
      if (options.member !== false) await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), orgId(), caseId, partyId]);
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
      return { caseId, masterId, documentId, contractId, partyId, email };
    }

    const deliver = (caseId: string, origin: 'contract_sent' | 'case_activated') => env.as(env.practice, async (tx) => deliverMissingConsents(tx, caseId, origin, await dbNow(tx)));
    const send = (caseId: string) => deliver(caseId, 'contract_sent');
    const activate = (caseId: string) => deliver(caseId, 'case_activated');
    const status = (caseId: string) => env.as(env.practice, (tx) => getConsentDeliveryStatus(tx, caseId));
    /** 第一位收件人（承租人）的狀態。 */
    const lessee = async (caseId: string) => (await status(caseId)).recipients[0];
    const issue = async (s: Pick<Seeded, 'caseId' | 'partyId'>, partyId: string | null = s.partyId) => {
      const result = await env.as(env.practice, (tx) => issueConsentLink(tx, s.caseId, partyId, env.practice.partyId));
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
    const locate = (code: string) => inControl((tx) => locateConsentFile(tx, code));
    const download = (code: string) => inControl((tx) => recordConsentDownload(tx, code));
    const resend = (s: Seeded) => env.as(env.practice, (tx) => resendConsent(tx, s.caseId, s.partyId, env.practice.partyId));
    /** 信真的寄出之後，dispatch.ts 在同一個交易做的事。 */
    const markSent = (mail: { id: string }) =>
      env.as(env.practice, async (tx) => {
        await tx.query('UPDATE org.notification_emails SET sent_at = now() WHERE id = $1', [mail.id]);
        await recordConsentMailSent(tx, mail.id);
      });
    const memberIdOf = async (caseId: string, partyId: string) => (await inHost<{ id: string }>('SELECT id FROM org.case_members WHERE case_id = $1 AND party_id = $2 AND upper_inf(valid_period)', [caseId, partyId]))[0].id;
    const correctMember = async (caseId: string, memberId: string, email: string) => {
      const result = await env.as(env.practice, async (tx) => replaceTenantMemberEmail(tx, caseId, memberId, { email }, { now: await dbNow(tx) }));
      if (!result.ok) throw new Error(result.reason);
      return result.newPartyId;
    };
    const correctEmail = async (caseId: string, partyId: string, email: string) => correctMember(caseId, await memberIdOf(caseId, partyId), email);
    const newParty = async () => {
      const partyId = newUlid();
      const email = `co-${partyId.toLowerCase()}@example.com`;
      await inHost(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '陳先生')`, [partyId, email]);
      return { partyId, email };
    };
    const joinCase = (caseId: string, partyId: string) => env.as(env.practice, async (tx) => addCaseMember(tx, caseId, { partyId, relation: 'co_lessee', displayName: '陳先生' }, { now: await dbNow(tx) }));
    const addCoLessee = async (caseId: string) => {
      const party = await newParty();
      await joinCase(caseId, party.partyId);
      return party;
    };
    const freshEmail = () => `new-${newUlid().toLowerCase()}@example.com`;

    it('交付信的連結在派送時才產生：存下來的內文與資料列都沒有明碼，連結打得開附件二', async () => {
      const s = await seed();
      await activate(s.caseId);
      const [mail] = await mails(s.caseId);
      expect(mail.to_email).toBe(s.email);
      expect(mail.body_text).not.toContain('/sublease-consent/');
      const text = (await compose(mail))!;
      expect(text).toContain('https://rent.example.com/sublease-consent/');
      expect(text).toContain('把出租人（屋主）同意轉租的書面文件交給您');
      const code = codeOf(text);
      expect(await view(code)).toEqual({ practiceName: expect.any(String), propertyAddress: ADDRESS });
      expect(await locate(code)).toMatchObject({ fileName: 'signed_pdf.pdf' });
      expect(await download(code)).toBe(true);
      const stored = JSON.stringify([await mails(s.caseId), await inHost('SELECT * FROM org.sublease_consent_deliveries WHERE case_id = $1', [s.caseId])]);
      expect(stored).not.toContain(code);
      expect(stored).toContain(hashDeliveryCode(code));
    });

    it('信裡寫的有效天數，和資料庫給連結的期限一致', async () => {
      const s = await seed();
      await activate(s.caseId);
      const [mail] = await mails(s.caseId);
      const text = (await compose(mail))!;
      const [row] = await inHost<{ days: number }>(`SELECT extract(epoch FROM link_expires_at - link_issued_at)::int / 86400 AS days FROM org.sublease_consent_deliveries WHERE case_id = $1 AND code_hash IS NOT NULL`, [s.caseId]);
      expect(text).toContain(`請在 ${row.days} 天內開啟這個連結`);
    });

    it('連結 7 天有效，過期後打不開，狀態不再列出期限', async () => {
      const s = await seed();
      const code = await issue(s);
      const [row] = await inHost<{ days: number }>(`SELECT extract(epoch FROM link_expires_at - link_issued_at)::int / 86400 AS days FROM org.sublease_consent_deliveries WHERE case_id = $1`, [s.caseId]);
      expect(row.days).toBe(7);
      expect((await lessee(s.caseId)).linkExpiresAt).not.toBeNull();
      // 觸發器擋下改期限，測試關掉觸發器把時間往前撥
      await inHost('ALTER TABLE org.sublease_consent_deliveries DISABLE TRIGGER sublease_consent_deliveries_before_update');
      await inHost(`UPDATE org.sublease_consent_deliveries SET link_issued_at = now() - interval '8 days', link_expires_at = now() - interval '1 second' WHERE case_id = $1`, [s.caseId]);
      await inHost('ALTER TABLE org.sublease_consent_deliveries ENABLE TRIGGER sublease_consent_deliveries_before_update');
      expect(await view(code)).toBeNull();
      expect(await download(code)).toBe(false);
      expect(await lessee(s.caseId)).toMatchObject({ state: 'link_issued', linkExpiresAt: null });
    });

    it('取得新的連結：舊的立刻失效，新的有效；別件案件的連結不受影響', async () => {
      const s = await seed();
      const other = await issue(await seed());
      const first = await issue(s);
      const second = await issue(s);
      expect(await view(first)).toBeNull();
      expect(await download(first)).toBe(false);
      expect(await view(second)).not.toBeNull();
      expect(await view(other)).not.toBeNull();
    });

    it('下載寫進稽核事件，payload 只有交付編號；看頁面與找檔案都不算下載；滿 20 次後失效', async () => {
      const s = await seed();
      const code = await issue(s);
      await view(code);
      expect(await locate(code)).not.toBeNull();
      expect((await lessee(s.caseId)).firstDownloadedAt).toBeNull();
      for (let i = 0; i < 20; i += 1) expect(await download(code), String(i)).toBe(true);
      expect(await download(code)).toBe(false);
      expect(await view(code)).toBeNull();
      const { rows: events } = await env.as(env.practice, (tx) => tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'sublease_consent_delivery.download' AND object_id = $1`, [s.caseId]));
      expect(events).toHaveLength(20);
      expect(Object.keys(events[0].payload)).toEqual(['delivery_id']);
      expect((await lessee(s.caseId)).firstDownloadedAt).not.toBeNull();
    });

    it('上線前更正過 Email、成員列沒有姓名的承租人：收件人的姓名是合約上的承租人姓名（#1783）', async () => {
      const s = await seed();
      const partyId = await correctEmail(s.caseId, s.partyId, freshEmail());
      await correctEmail(s.caseId, partyId, freshEmail());
      await inHost(CLEAR_CASE_MEMBER_NAMES_SQL, [s.caseId]);
      expect(await lessee(s.caseId)).toMatchObject({ relation: 'lessee', name: '李小姐' });
    });

    it('業者先取得連結：還沒寄出的信不再寄，剛轉交的連結維持有效', async () => {
      const s = await seed();
      await activate(s.caseId);
      const code = await issue(s);
      const [mail] = await mails(s.caseId);
      expect(await compose(mail)).toBeNull();
      expect(await view(code)).not.toBeNull();
      const now = await lessee(s.caseId);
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
      expect(await lessee(s.caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [{ result: 'cancelled', sentAt: null }] });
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
      expect(await status(off.caseId)).toMatchObject({ linkAvailable: true, recipients: [{ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [{ origin: 'case_activated', result: 'not_sent' }] }] });
      setMailer(createMockMailer());
      const noEmail = await seed({ email: `tenant-${newUlid().toLowerCase()}@proxy.invalid` });
      await activate(noEmail.caseId);
      expect(await status(noEmail.caseId)).toMatchObject({ linkAvailable: true, recipients: [{ state: 'not_delivered', mailBlock: 'no_email', name: '李小姐', email: null }] });
      const paper = await seed({ file: false });
      await activate(paper.caseId);
      expect(await status(paper.caseId)).toMatchObject({ linkAvailable: false, recipients: [{ state: 'not_delivered', mailBlock: 'no_file' }] });
      expect(await env.as(env.practice, (tx) => issueConsentLink(tx, paper.caseId, paper.partyId, env.practice.partyId))).toEqual({ ok: false, reason: 'no_file' });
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

    it('同一位收件人 24 小時內最多重寄 3 次，另一位不受影響', async () => {
      const s = await seed();
      const co = await addCoLessee(s.caseId);
      for (let i = 0; i < 3; i += 1) expect((await resend(s)).ok).toBe(true);
      expect(await resend(s)).toEqual({ ok: false, reason: 'rate_limited' });
      expect((await env.as(env.practice, (tx) => resendConsent(tx, s.caseId, co.partyId, env.practice.partyId))).ok).toBe(true);
    });

    it('還沒送簽的轉租、別的組織的案件：不適用，什麼都不寫', async () => {
      const draft = await seed({ state: 'draft' });
      await send(draft.caseId);
      expect(await status(draft.caseId)).toEqual({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [] });
      const s = await seed();
      expect(await env.as(env.stranger, (tx) => getConsentDeliveryStatus(tx, s.caseId))).toMatchObject({ applicable: false });
      expect(await env.as(env.stranger, (tx) => issueConsentLink(tx, s.caseId, s.partyId, env.stranger.partyId))).toEqual({ ok: false, reason: 'not_applicable' });
      expect(await inHost('SELECT 1 FROM org.sublease_consent_deliveries WHERE case_id = ANY($1)', [[draft.caseId, s.caseId]])).toEqual([]);
    });

    it('資料庫擋下：別件包租案件的附件二、不是承租人的收件人、改寫與刪除', async () => {
      const s = await seed();
      const other = await seed();
      const insert = (sql: string, params: unknown[]) => env.as(env.practice, (tx) => tx.query(sql, params));
      await expect(
        insert(`INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, requested_by_party_id, code_hash) VALUES ($1, $2, $3, $6, $4, 'link', $7, $5, repeat('b', 64))`, [
          newUlid(), orgId(), s.caseId, other.documentId, env.practice.partyId, s.contractId, s.partyId,
        ]),
      ).rejects.toThrow(/必須是包租案件已簽完的附件二/);
      const emailId = newUlid();
      await inHost(`INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.consent_delivery', 'x@example.com', 'x', 'x', 'x')`, [emailId, orgId()]);
      await expect(
        insert(`INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, recipient_email, notification_email_id) VALUES ($1, $2, $3, $7, $4, 'case_activated', $5, 'x@example.com', $6)`, [
          newUlid(), orgId(), s.caseId, s.documentId, env.owner.partyId, emailId, s.contractId,
        ]),
      ).rejects.toThrow(/收件人必須是轉租案件現在的承租人或共同承租人/);
      await issue(s);
      await expect(insert(`UPDATE org.sublease_consent_deliveries SET code_hash = repeat('c', 64) WHERE case_id = $1`, [s.caseId])).rejects.toThrow(/只增不改/);
      await expect(insert(`UPDATE org.sublease_consent_deliveries SET link_expires_at = now() + interval '1 year' WHERE case_id = $1`, [s.caseId])).rejects.toThrow(/permission denied/);
      await expect(insert('DELETE FROM org.sublease_consent_deliveries WHERE case_id = $1', [s.caseId])).rejects.toThrow(/permission denied/);
    });

    it('簽署中就能交付：送簽時排信，連結在簽名之前就打得開；重複送簽與重複生效都只有一筆', async () => {
      const s = await seed({ state: 'signing' });
      for (let i = 0; i < 2; i += 1) await send(s.caseId);
      const [mail, ...rest] = await mails(s.caseId);
      expect(rest).toEqual([]);
      const code = codeOf((await compose(mail))!);
      await markSent(mail);
      expect(await view(code)).not.toBeNull();
      expect(await lessee(s.caseId)).toMatchObject({ state: 'sent', deliveries: [{ origin: 'contract_sent', result: 'sent' }] });
      await inHost(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [s.contractId]);
      await inHost(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [s.caseId]);
      for (let i = 0; i < 2; i += 1) await activate(s.caseId);
      expect(await mails(s.caseId)).toHaveLength(1);
      expect(await view(code)).not.toBeNull();
    });

    it('生效時補漏：上線前送簽的案件補一次；送簽時不能寄、生效時能寄的補寄；已取得連結轉交的不再寄', async () => {
      const legacy = await seed();
      expect((await lessee(legacy.caseId)).state).toBe('no_record');
      for (let i = 0; i < 2; i += 1) await activate(legacy.caseId);
      expect((await lessee(legacy.caseId)).deliveries).toMatchObject([{ origin: 'case_activated', result: 'sending' }]);

      setMailer(undefined);
      const [waiting, handed] = [await seed(), await seed()];
      for (const s of [waiting, handed]) await send(s.caseId);
      const code = await issue(handed);
      setMailer(createMockMailer());
      for (const s of [waiting, handed]) for (let i = 0; i < 2; i += 1) await activate(s.caseId);
      expect((await lessee(waiting.caseId)).deliveries.map((d) => [d.origin, d.result])).toEqual([['case_activated', 'sending'], ['contract_sent', 'not_sent']]);
      expect(await mails(handed.caseId)).toEqual([]);
      expect(await view(code)).not.toBeNull();
    });

    it('承租人與共同承租人各一份連結與狀態，互不影響；送簽後加入的當下交付', async () => {
      const s = await seed({ state: 'signing' });
      await send(s.caseId);
      const co = await addCoLessee(s.caseId);
      expect((await mails(s.caseId)).map((m) => m.to_email)).toEqual([s.email, co.email]);
      const [a, b] = [await issue(s), await issue(s, co.partyId)];
      expect([await view(a), await view(b)]).not.toContain(null);
      await issue(s);
      expect(await view(a)).toBeNull();
      expect(await view(b)).not.toBeNull();
      await download(b);
      expect((await status(s.caseId)).recipients).toMatchObject([
        { partyId: s.partyId, relation: 'lessee', name: '李小姐', email: s.email, firstDownloadedAt: null },
        { partyId: co.partyId, relation: 'co_lessee', name: '陳先生', email: co.email, state: 'link_issued', firstDownloadedAt: expect.any(String), deliveries: [{ origin: 'link' }, { origin: 'member_added' }] },
      ]);
    });

    it('送簽前加入的共同承租人：草稿時不交付，送簽時一起交付', async () => {
      const s = await seed({ state: 'draft' });
      const co = await addCoLessee(s.caseId);
      expect(await mails(s.caseId)).toEqual([]);
      await inHost(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [s.contractId]);
      await inHost(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [s.caseId]);
      await send(s.caseId);
      expect((await mails(s.caseId)).map((m) => m.to_email).sort()).toEqual([s.email, co.email].sort());
    });

    it.each(['lessee', 'co_lessee'] as const)('更正 %s 的 email：已寄出的連結立刻失效，舊的寄出不算新收件人的，改交付給新的收件人', async (relation) => {
      const s = await seed({ state: 'signing' });
      await send(s.caseId);
      const old = relation === 'lessee' ? s : await addCoLessee(s.caseId);
      const mail = (await mails(s.caseId)).find((m) => m.to_email === old.email)!;
      const code = codeOf((await compose(mail))!);
      await markSent(mail);
      expect(await view(code)).not.toBeNull();

      const email = freshEmail();
      const partyId = await correctEmail(s.caseId, old.partyId, email);
      expect([await view(code), await locate(code), await download(code)]).toEqual([null, null, false]);
      const now = await status(s.caseId);
      expect(now.recipients.find((r) => r.relation === relation)).toMatchObject({ partyId, email, state: 'sending', linkExpiresAt: null, firstDownloadedAt: null, deliveries: [{ origin: 'member_replaced', result: 'sending', recipientEmail: email }] });
      expect(now.formerDeliveries).toMatchObject([{ recipientEmail: old.email, result: 'sent' }]);
      expect(await env.as(env.practice, (tx) => issueConsentLink(tx, s.caseId, old.partyId, env.practice.partyId))).toEqual({ ok: false, reason: 'recipient_not_found' });
      // 改回原本的地址：先前的連結不會復活，另外交付一次
      await correctEmail(s.caseId, partyId, old.email);
      expect(await view(code)).toBeNull();
      expect((await status(s.caseId)).recipients.find((r) => r.relation === relation)).toMatchObject({ email: old.email, deliveries: [{ origin: 'member_replaced', result: 'sending' }] });
    });

    it('更正 email 時信還在排隊：不寄到舊地址，寄到新地址', async () => {
      const s = await seed({ state: 'signing' });
      await send(s.caseId);
      const email = freshEmail();
      await correctEmail(s.caseId, s.partyId, email);
      const [before, after] = await mails(s.caseId);
      expect(await compose(before)).toBeNull();
      expect(after.to_email).toBe(email);
      expect(await view(codeOf((await compose(after))!))).not.toBeNull();
      expect((await status(s.caseId)).formerDeliveries).toMatchObject([{ recipientEmail: s.email, result: 'cancelled' }]);
    });

    it('派送前重查收件人：成員資格已結束或帳號的 email 不同時不寄', async () => {
      const [ended, changed] = [await seed(), await seed()];
      for (const s of [ended, changed]) await send(s.caseId);
      await inHost(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() + interval '1 microsecond', '[)') WHERE case_id = $1`, [ended.caseId]);
      await inHost('UPDATE control.parties SET email = $2 WHERE id = $1', [changed.partyId, freshEmail()]);
      for (const s of [ended, changed]) expect(await compose((await mails(s.caseId))[0])).toBeNull();
    });

    it.each(['declined', 'voided', 'aborted'])('合約 %s：連結失效，排隊中的信不寄，不能再交付', async (outcome) => {
      const s = await seed({ state: 'signing' });
      await send(s.caseId);
      const [mail] = await mails(s.caseId);
      const code = await issue(s);
      // 合約還在簽署中時不得放棄案件（0527），所以放棄之前合約先簽完
      await inHost(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [s.contractId, outcome === 'aborted' ? 'completed' : outcome]);
      if (outcome === 'aborted') await inHost(`UPDATE org.cases SET state = 'aborted' WHERE id = $1`, [s.caseId]);
      expect([await view(code), await locate(code), await download(code), await compose(mail)]).toEqual([null, null, false, null]);
      expect(await status(s.caseId)).toMatchObject({ applicable: false, recipients: [], formerDeliveries: [{ origin: 'link' }, { origin: 'contract_sent' }] });
      expect(await env.as(env.practice, (tx) => issueConsentLink(tx, s.caseId, s.partyId, env.practice.partyId))).toEqual({ ok: false, reason: 'not_applicable' });
    });

    it('重寄的信寄送失敗：原本有效的連結仍能用；寄成功之後才失效', async () => {
      const s = await seed();
      const code = await issue(s);
      await resend(s);
      const [failing] = await mails(s.caseId);
      expect(await compose(failing)).not.toBeNull();
      await inHost(`UPDATE org.outbox SET status = 'dead' WHERE subject_id = $1`, [failing.id]);
      expect(await view(code)).not.toBeNull();
      expect(await lessee(s.caseId)).toMatchObject({ state: 'failed', linkExpiresAt: expect.any(String) });

      await resend(s);
      const second = (await mails(s.caseId))[1];
      const next = codeOf((await compose(second))!);
      expect(await view(code)).not.toBeNull();
      await markSent(second);
      expect(await view(code)).toBeNull();
      expect(await view(next)).not.toBeNull();
    });

    it('信寄到一半時業者取得連結：信寄出後，業者剛取得的連結仍有效', async () => {
      const s = await seed();
      await send(s.caseId);
      const [mail] = await mails(s.caseId);
      await compose(mail);
      const code = await issue(s);
      await markSent(mail);
      expect(await view(code)).not.toBeNull();
    });

    it('合約沒有承租人的 email：列出合約上的姓名，記沒有寄信，業者取得連結轉交', async () => {
      const s = await seed({ state: 'signing', member: false });
      await send(s.caseId);
      expect(await lessee(s.caseId)).toMatchObject({ partyId: null, relation: 'lessee', name: '李小姐', email: null, state: 'not_delivered', mailBlock: 'no_email' });
      const code = await issue(s, null);
      expect(await view(code)).not.toBeNull();
      expect((await lessee(s.caseId)).state).toBe('link_issued');
    });

    it('附件二重簽之後，交付的是最新完成的那一份', async () => {
      const s = await seed();
      const [documentId, taskId] = [newUlid(), newUlid()];
      await inHost(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', '{}'::jsonb)`, [documentId, orgId(), s.masterId]);
      await inHost(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
      await inHost(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'sublease_consent', $4)`, [taskId, orgId(), `ref-${taskId}`, documentId]);
      await inHost(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type) VALUES ($1, $2, $3, 'signed_pdf', 'saved', '重簽.pdf', $4, repeat('b', 64), 1, 'application/pdf')`,
        [newUlid(), orgId(), taskId, `org/${orgId()}/sign-tasks/${taskId}/signed.pdf`],
      );
      await inHost(`UPDATE org.documents SET status = 'completed', completed_at = now() + interval '1 second' WHERE id = $1`, [documentId]);
      expect(await locate(await issue(s))).toMatchObject({ fileName: '重簽.pdf' });
    });

    it('生效時不補已經拿到的人：信寄達或取得連結之後，業者重寄失敗，仍不再寄，手上的連結有效', async () => {
      const mailed = await seed();
      await send(mailed.caseId);
      const [first] = await mails(mailed.caseId);
      const mailedCode = codeOf((await compose(first))!);
      await markSent(first);
      const handed = await seed();
      const handedCode = await issue(handed);
      for (const s of [mailed, handed]) {
        await resend(s);
        const failing = (await mails(s.caseId)).at(-1)!;
        await inHost(`UPDATE org.outbox SET status = 'dead' WHERE subject_id = $1`, [failing.id]);
        const before = (await mails(s.caseId)).length;
        await activate(s.caseId);
        expect(await mails(s.caseId)).toHaveLength(before);
      }
      expect([await view(mailedCode), await view(handedCode)]).not.toContain(null);
    });

    it('讀收件人就出錯：記成交付出錯，不當成上線前的舊案件', async () => {
      const s = await seed();
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      await inHost('ALTER FUNCTION org.sublease_consent_delivery_valid(text, text) RENAME TO sublease_consent_delivery_valid_off');
      try {
        await send(s.caseId);
      } finally {
        await inHost('ALTER FUNCTION org.sublease_consent_delivery_valid_off(text, text) RENAME TO sublease_consent_delivery_valid');
        log.mockRestore();
      }
      expect((await lessee(s.caseId)).state).toBe('delivery_error');
    });

    it('同時加入多位共同承租人：不會互相等待而失敗，每一位都有交付', async () => {
      const s = await seed({ state: 'signing' });
      const parties = [];
      for (let i = 0; i < 5; i += 1) parties.push(await newParty());
      await Promise.all(parties.map((p) => joinCase(s.caseId, p.partyId)));
      const added = (await status(s.caseId)).recipients.filter((r) => r.relation === 'co_lessee');
      expect(added.map((r) => r.deliveries.length)).toEqual([1, 1, 1, 1, 1]);
    });

    it('舊收件人下載的同時更正 email：更正一定成立，之後舊連結打不開', async () => {
      for (let i = 0; i < 5; i += 1) {
        const s = await seed({ state: 'signing' });
        const code = await issue(s);
        const memberId = await memberIdOf(s.caseId, s.partyId);
        await Promise.all([download(code), correctMember(s.caseId, memberId, freshEmail()), download(code)]);
        expect(await view(code)).toBeNull();
      }
    });

    describe.skipIf(!options.concurrentConnections)('兩條連線固定順序', () => {
      const waiters = () => inHost<{ n: number }>('SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted').then(([row]) => row.n);

      /** 開一個交易，在裡面做 `work`，做完之後不提交，直到呼叫 release。 */
      function holdTx(work: (tx: Parameters<Parameters<typeof env.as>[1]>[0]) => Promise<void>) {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let ready!: () => void;
        const worked = new Promise<void>((resolve) => {
          ready = resolve;
        });
        const done = env.as(env.practice, async (tx) => {
          await work(tx);
          ready();
          await gate;
        });
        return { worked, release, done };
      }
      const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300))]);

      it('案件鎖彼此互斥，但不擋外鍵檢查：持鎖時別人仍能寫指向案件的列，第二個要鎖的人等到放鎖', async () => {
        const s = await seed({ state: 'signing' });
        const holder = holdTx((tx) => lockCase(tx, s.caseId));
        await holder.worked;
        // 寫案件事件會對案件列做外鍵檢查（FOR KEY SHARE）。案件鎖若是 FOR UPDATE，這裡會等到放鎖
        const event = env.as(env.practice, async (tx) => recordDeliveryEvent(tx, s.caseId, { status: 'failed', now: await dbNow(tx), contractId: s.contractId }));
        expect(await settled(event)).toBe(true);
        // 第二個要鎖案件的人必須等
        let second = false;
        const waiting = env.as(env.practice, async (tx) => {
          await lockCase(tx, s.caseId);
          second = true;
        });
        await waitUntilSomeoneWaits(waiters);
        expect(second).toBe(false);
        holder.release();
        await Promise.all([holder.done, waiting]);
        expect(second).toBe(true);
      });

      it('下載等鎖的時候收件人被更正：取得鎖之後重新比對，不給檔案、不算下載', async () => {
        const s = await seed({ state: 'signing' });
        const code = await issue(s);
        const memberId = await memberIdOf(s.caseId, s.partyId);
        // 連線一：更正 email，寫了舊收件人的 recipient_ended_at 但還沒提交
        const correcting = holdTx(async (tx) => {
          const result = await replaceTenantMemberEmail(tx, s.caseId, memberId, { email: freshEmail() }, { now: await dbNow(tx) });
          if (!result.ok) throw new Error(result.reason);
        });
        await correcting.worked;
        // 連線二：下載。先看到的是還沒更正的列（收件人沒有更換），要鎖交付列時等連線一
        const downloading = download(code);
        await waitUntilSomeoneWaits(waiters);
        correcting.release();
        await correcting.done;
        // 取得鎖之後必須重新比對 recipient_ended_at：舊收件人拿不到檔案
        expect(await downloading).toBe(false);
        expect(await view(code)).toBeNull();
        const [row] = await inHost<{ n: number }>('SELECT sum(download_count)::int AS n FROM org.sublease_consent_deliveries WHERE case_id = $1', [s.caseId]);
        expect(row.n).toBe(0);
      });
    });

    it('公開函式只收沒有身分的 control 交易；格式錯誤與查無都是零列', async () => {
      const code = await issue(await seed());
      await expect(env.as(env.practice, (tx) => tx.query('SELECT * FROM org.open_sublease_consent_link($1, false)', [hashDeliveryCode(code)]))).rejects.toThrow(/control 交易/);
      expect(await view('A'.repeat(43))).toBeNull();
      const [fn] = await env.ownerQuery<{ pub: boolean; rw: boolean }>(`SELECT has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw FROM pg_proc p WHERE p.proname = 'open_sublease_consent_link'`);
      expect(fn).toEqual({ pub: false, rw: true });
    });
  });
}
