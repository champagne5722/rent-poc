import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { drainNotificationEmails } from '@/lib/notifications';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as recordNotice } from '@/app/api/cases/[id]/sublease-owner-notice/record/route';
import { PUT as putContract } from '@/app/api/contracts/[id]/route';
import { POST } from '@/app/api/contracts/route';
import { readCaseDetail } from './load';

// #1050：新版案件詳情的「通知出租人」區。接縫是 readCaseDetail（文件項目列的狀態與 lessorNotice），連線是 PGlite 的 app_rw。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主與另一個組織。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const LI_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';
const LI_EMAIL = 'miss-li@example.com';
const PROXY_OWNER_EMAIL = 'agent-owner@proxy.invalid';

beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明'), ($3, $4, '李小姐') ON CONFLICT DO NOTHING`, [OWNER_PARTY, OWNER_EMAIL, LI_PARTY, LI_EMAIL]);
  });
  actAsPractice();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

function actAsPractice(role: 'admin' | 'staff' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
}

const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const asOwnerOf = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const SUBLEASE_FIELDS = {
  tenantName: '李小姐',
  tenantEmail: LI_EMAIL,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  rent: 20000,
  deposit: 40000,
  payDay: 5,
  propertyAddress: '臺北市大安區和平東路一段 1 號 3 樓',
  terms: { scope: 'whole', partyB: { mailingAddress: '新北市板橋區文化路一段 100 號' } },
};

interface Done {
  subleaseId: string;
  subleaseCaseId: string;
}

/** 包租案件簽完、轉租合約簽完。ownerEmail 是屋主帳號的 email，預設能收信。 */
async function doneSublease(options: { ownerEmail?: string } = {}): Promise<Done> {
  let ownerParty = OWNER_PARTY;
  if (options.ownerEmail) {
    ownerParty = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '代辦屋主')`, [ownerParty, options.ownerEmail]);
    });
  }
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: ownerParty });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  await activateCase(kit, kit.orgA, (await json(created)).data.case_id);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const data = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(data.id))).status).toBe(200);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, data.id))!));
  await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [data.id]);
  await inPractice((tx) => onContractOutcomeForCase(tx, data.id, { type: 'completed' }));
  return { subleaseId: data.id, subleaseCaseId: data.case_id };
}


/** 把這個案件的通知信直接標成寄送失敗（重試用完），模擬寄信服務的錯誤原文。 */
const markDead = (error: string) => asOwnerOf(`UPDATE org.outbox SET status = 'dead', last_error = $1 WHERE action = 'send_email'`, [error]);


const RAW_ERROR = 'connect ECONNREFUSED smtp.internal.mail-provider.example:587 (to owner-wang@example.com)';
const detailOf = (caseId: string, can: { readOwnerNotice?: boolean; sendOwnerNotice?: boolean; recordOwnerNotice?: boolean } = { readOwnerNotice: true, sendOwnerNotice: true, recordOwnerNotice: true }) =>
  inPractice((tx) => readCaseDetail(tx, { caseId, now: new Date(), can }));
const noticeItem = (d: NonNullable<Awaited<ReturnType<typeof detailOf>>>) => [...d.signingItems, ...d.otherItems].find((i) => i.requirementKey === 'sublease.lessor_notice');

describe('新版案件詳情的通知出租人', () => {
  it('剛簽完：寄送中；文件項目列寫寄送中，不能重寄，但能記錄書面通知', async () => {
    const s = await doneSublease();
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.lessorNotice).toMatchObject({ kind: 'sending', recipient: OWNER_EMAIL, canResend: false, canRecord: true });
    expect(noticeItem(d)).toMatchObject({ statusLabel: '寄送中' });
  });

  it('寄送失敗：項目列寫寄送失敗與原因，重寄的收件人是目前的屋主 email', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.lessorNotice).toMatchObject({ kind: 'failed', failureReason: '寄信服務暫時失敗', canResend: true, recipient: OWNER_EMAIL });
    expect(noticeItem(d)).toMatchObject({ statusLabel: '寄送失敗', tone: 'error' });
    expect(JSON.stringify(d)).not.toMatch(/smtp|ECONN/);
  });

  it('已寄出：項目完成', async () => {
    const s = await doneSublease();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => createMockMailer() });
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.lessorNotice).toMatchObject({ kind: 'sent' });
    expect(noticeItem(d)).toMatchObject({ statusLabel: '已寄出', status: 'done' });
  });

  it('已記錄書面通知：項目完成，帶記錄內容', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
    expect((await recordNotice(req('POST', { notifiedOn: today, method: 'registered_mail', note: '掛號單號' }), ctx(s.subleaseCaseId))).status).toBe(201);
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.lessorNotice).toMatchObject({ kind: 'recorded', canResend: false, canRecord: false, record: { notifiedOn: today, methodLabel: '掛號信', note: '掛號單號' } });
    expect(noticeItem(d)).toMatchObject({ statusLabel: '已記錄書面通知', status: 'done' });
  });

  it('沒有重寄與記錄的權限：看得到狀態，不給重寄與記錄', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    expect((await detailOf(s.subleaseCaseId, { readOwnerNotice: true }))!.lessorNotice).toMatchObject({ kind: 'failed', canResend: false, canRecord: false });
  });

  it('沒有讀取通知的權限：資料裡沒有收件人、寄送紀錄與記錄內容', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const d = (await detailOf(s.subleaseCaseId, {}))!;
    expect(d.lessorNotice).toBeUndefined();
    expect(JSON.stringify(d)).not.toMatch(/"history"|"recipientEmail"|resendRecipient/);
  });

  it('先寄出過、最近一封重寄失敗：仍是已寄出，但寫出最近一封失敗', async () => {
    const s = await doneSublease();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => createMockMailer() });
    const { POST: resend } = await import('@/app/api/cases/[id]/sublease-owner-notice/route');
    expect((await resend(req('POST'), ctx(s.subleaseCaseId))).status).toBe(201);
    // 重寄那封寄不出去（route 會立刻派送，這裡直接改成失敗的狀態）：寄出時間清掉，outbox 標成寄送失敗
    await asOwnerOf(`UPDATE org.notification_emails SET sent_at = NULL WHERE id IN (SELECT notification_email_id FROM org.sublease_owner_notices WHERE origin = 'resend')`, []);
    await asOwnerOf(`UPDATE org.outbox SET status = 'dead', last_error = $1 WHERE subject_id IN (SELECT notification_email_id FROM org.sublease_owner_notices WHERE origin = 'resend')`, [RAW_ERROR]);
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.lessorNotice).toMatchObject({ kind: 'sent', latestFailed: true, failureReason: '寄信服務暫時失敗' });
  });

  it('代辦屋主（沒有信箱）：沒有收件人，不能重寄', async () => {
    const s = await doneSublease({ ownerEmail: PROXY_OWNER_EMAIL });
    expect((await detailOf(s.subleaseCaseId))!.lessorNotice).toMatchObject({ recipient: null, canResend: false, canRecord: true });
  });

  it('轉租合約還沒簽完：沒有這一區', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    await activateCase(kit, kit.orgA, (await json(created)).data.case_id);
    const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
    const d = (await detailOf((await json(sub)).data.case_id))!;
    expect(d.lessorNotice).toBeUndefined();
  });
});
