import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxyAccountEmail } from '../../auth/reserved-email';
import { withTx } from '../../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../../pg/route-test-kit';
import { newUlid } from '../../pg/ulid';
import type { OrgTx } from '../../pg/with-tx';
import { runScanTimers } from '../scan-timers';
import { createTimerRegistry } from './registry';
import { OWNER_NOTICE_REMINDER_KIND, subleaseOwnerNoticeRemindersTimer } from './sublease-owner-notice-reminders';

// 轉租簽約後通知屋主的提醒（MIL-211 資料段二甲）。接縫是 runScanTimers：註冊、掃描、冪等、寫站內通知。
// 連線是 PGlite 的 app_rw。簽完日固定是台北 2027-03-01，所以第 20 日是 2027-03-21，第 30 日是 2027-03-31。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
const registry = () => {
  const r = createTimerRegistry();
  r.register(subleaseOwnerNoticeRemindersTimer);
  return r;
};
const scan = (today: string) => runScanTimers(registry(), { today, limit: 100 });

const OWNER_EMAIL = 'owner-wang@example.com';
const COMPLETED_AT = '2027-03-01T10:00:00+08:00';

/** 已簽完的轉租案件：案件 active，目前的合約 completed，有 contract_completed 事件。withOwner 為真時加屋主成員。 */
async function seedSubleaseDone(options: { orgId?: string; state?: string; withOwner?: boolean; completedAt?: string; ownerEmail?: string } = {}) {
  const orgId = options.orgId ?? kit.orgA;
  const caseId = newUlid();
  const contractId = newUlid();
  const ownerId = newUlid();
  // 事件時間在過去（簽完日 2027-03-01，測試用的固定日期）：只有種子的身分能寫資料庫時間 5 分鐘以外的時間（#909，ADR-0115）
  await kit.asSeed(() => inOrg(orgId, async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, $3, NULL, 'sublease', '房間 A')`,
      [caseId, orgId, options.state ?? 'active'],
    );
    await tx.query(
      `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, 'sublease', 'completed', '{}'::jsonb, '[]'::jsonb, $3)`,
      [contractId, orgId, caseId],
    );
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await tx.query(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, occurred_at) VALUES ($1, $2, $3, 'contract_completed', 'signing', 'active', $4)`,
      [newUlid(), orgId, caseId, options.completedAt ?? COMPLETED_AT],
    );
    if (options.withOwner !== false) {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明') ON CONFLICT DO NOTHING`, [ownerId, options.ownerEmail ?? `${ownerId.toLowerCase()}-${OWNER_EMAIL}`]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [newUlid(), orgId, caseId, ownerId]);
    }
  }));
  return { caseId, contractId, ownerId, orgId };
}

/** 排入一封通知屋主的信與留存列。sent 為真時標記信已寄出。 */
async function seedNotice(seed: { caseId: string; contractId: string; ownerId: string; orgId: string }, sent: boolean, origin: 'contract_completed' | 'resend' = 'contract_completed'): Promise<void> {
  await inOrg(seed.orgId, async (tx) => {
    const email = (await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [seed.ownerId])).rows[0].email;
    const emailId = newUlid();
    await tx.query(
      `INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.owner_notice', $3, '包租業者', '轉租通知', '內文')`,
      [emailId, seed.orgId, email],
    );
    await tx.query(
      `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin, requested_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, '轉租通知', '內文', $7, $8, $9)`,
      [newUlid(), seed.orgId, seed.caseId, seed.contractId, seed.ownerId, email, emailId, origin, origin === 'resend' ? TEST_PARTY_ID : null],
    );
    if (sent) await tx.query('UPDATE org.notification_emails SET sent_at = now() WHERE id = $1', [emailId]);
  });
}

const notices = (orgId: string) =>
  inOrg(orgId, async (tx) => (await tx.query<{ title: string; body: string; link_path: string; kind: string; recipient_party_id: string | null }>(`SELECT title, body, link_path, kind, recipient_party_id FROM org.notifications ORDER BY created_at, id`)).rows);

describe('sublease_owner_notice_reminders：簽完第 20 日與第 30 日', () => {
  it('簽完第 19 日：不提醒。第 20 日提醒一次，第 30 日再提醒一次，重跑與補跑不重複', async () => {
    const seed = await seedSubleaseDone();
    expect(await scan('2027-03-20')).toMatchObject({ fired: 0, failed: 0 });
    expect(await notices(kit.orgA)).toEqual([]);

    expect(await scan('2027-03-21')).toMatchObject({ fired: 1, failed: 0 });
    const [first] = await notices(kit.orgA);
    expect(first).toMatchObject({ kind: OWNER_NOTICE_REMINDER_KIND, title: '還沒有成功通知屋主', link_path: `/cases/${seed.caseId}`, recipient_party_id: null });
    expect(first.body).toContain('簽完已 20 日');
    // 重跑與補跑：第 20 日的鍵不變
    expect(await scan('2027-03-21')).toMatchObject({ fired: 0, skipped: 1 });
    expect(await scan('2027-03-25')).toMatchObject({ fired: 0, skipped: 1 });

    expect(await scan('2027-03-31')).toMatchObject({ fired: 1, skipped: 1 });
    const all = await notices(kit.orgA);
    expect(all.map((n) => n.title)).toEqual(['還沒有成功通知屋主', '今天是通知屋主的最後一天']);
    expect(await scan('2027-04-15')).toMatchObject({ fired: 0, skipped: 2 });
    expect(await notices(kit.orgA)).toHaveLength(2);
  });

  it('信已經寄出：不提醒', async () => {
    const seed = await seedSubleaseDone();
    await seedNotice(seed, true);
    expect(await scan('2027-03-31')).toMatchObject({ fired: 0 });
    expect(await notices(kit.orgA)).toEqual([]);
  });

  it('信排入了，但還沒有寄出（寄送失敗或還在排隊）：仍然提醒', async () => {
    const seed = await seedSubleaseDone();
    await seedNotice(seed, false);
    expect(await scan('2027-03-21')).toMatchObject({ fired: 1 });
  });

  it('案件沒有屋主（舊資料），沒有排入任何信：提醒', async () => {
    await seedSubleaseDone({ withOwner: false });
    expect(await scan('2027-03-21')).toMatchObject({ fired: 1 });
  });

  it('補寄成功之後：不再提醒第 30 日', async () => {
    const seed = await seedSubleaseDone();
    await seedNotice(seed, false);
    expect(await scan('2027-03-21')).toMatchObject({ fired: 1 });
    await seedNotice(seed, true, 'resend');
    expect(await scan('2027-03-31')).toMatchObject({ fired: 0 });
  });

  it('業者已記錄系統外的書面通知（MIL-259）：這份轉租合約的提醒停止，沒有 email 也一樣', async () => {
    const seed = await seedSubleaseDone({ withOwner: false });
    expect(await scan('2027-03-21')).toMatchObject({ fired: 1 });
    await withTx({ kind: 'org', orgId: seed.orgId, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(
        `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, contract_id, origin, requested_by_party_id, notified_on, notice_method)
         VALUES ($1, $2, $3, $4, 'external_record', $5, '2026-01-01', 'registered_mail')`,
        [newUlid(), seed.orgId, seed.caseId, seed.contractId, TEST_PARTY_ID],
      );
    });
    expect(await scan('2027-03-31')).toMatchObject({ fired: 0 });
    expect(await notices(kit.orgA)).toHaveLength(1);
  });

  it('簽完日用台北日期：台北深夜簽完（UTC 還是前一天）以台北日期算', async () => {
    // UTC 2027-03-01 16:30 是台北 2027-03-02 00:30：UTC 日期是 3-01，台北日期是 3-02，第 20 日是 3-22
    await seedSubleaseDone({ completedAt: '2027-03-01T16:30:00Z' });
    expect(await scan('2027-03-21')).toMatchObject({ fired: 0 });
    expect(await scan('2027-03-22')).toMatchObject({ fired: 1 });
  });

  it('案件已結案、已中止、不是轉租案件、別的組織：不提醒', async () => {
    await seedSubleaseDone({ state: 'closed' });
    await seedSubleaseDone({ state: 'aborted' });
    await scan('2027-04-30');
    expect(await notices(kit.orgA)).toEqual([]);
    // 別的組織的案件只提醒它自己
    await seedSubleaseDone({ orgId: kit.orgB });
    await scan('2027-04-30');
    expect(await notices(kit.orgA)).toEqual([]);
    expect(await notices(kit.orgB)).toHaveLength(2);
  });

  it('提醒只寫主辦組織的站內通知，不放屋主的 email 與任何次承租人的資料，也不改案件狀態', async () => {
    await seedSubleaseDone();
    const before = await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT id, state, state_version FROM org.cases')).rows);
    await scan('2027-03-31');
    const all = await notices(kit.orgA);
    expect(all).toHaveLength(2);
    for (const n of all) {
      expect(`${n.title}${n.body}`).not.toContain(OWNER_EMAIL);
      expect(n.body).not.toMatch(/@/);
      expect(n.body).toContain('30 日');
    }
    expect(await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT id, state, state_version FROM org.cases')).rows)).toEqual(before);
    // 沒有排任何 email
    expect(await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT 1 FROM org.notification_emails')).rows)).toEqual([]);
  });

  it('屋主是代辦帳號（MIL-258，保留網域 email）：第 20 日與第 30 日只提醒業者，不寄信，不排任何 email', async () => {
    const seed = await seedSubleaseDone({ ownerEmail: proxyAccountEmail(newUlid()) });
    expect(await scan('2027-03-21')).toMatchObject({ fired: 1, failed: 0 });
    expect(await scan('2027-03-31')).toMatchObject({ fired: 1, failed: 0 });
    const all = await notices(kit.orgA);
    expect(all.map((n) => n.title)).toEqual(['還沒有成功通知屋主', '今天是通知屋主的最後一天']);
    expect(all.every((n) => n.link_path === `/cases/${seed.caseId}` && n.recipient_party_id === null)).toBe(true);
    expect(await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT 1 FROM org.notification_emails')).rows)).toEqual([]);
    expect(await inOrg(kit.orgA, async (tx) => (await tx.query(`SELECT 1 FROM org.outbox WHERE action = 'send_email'`)).rows)).toEqual([]);
  });
});
