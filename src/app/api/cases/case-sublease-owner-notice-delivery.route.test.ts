import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindAccessContext } from '@/lib/authorize';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { loadMyTodoFacts, subleaseNoticeFacts } from '@/lib/my-todo/load';
import { buildRealTodoRows } from '@/lib/my-todo/real-todo';
import { drainNotificationEmails } from '@/lib/notifications';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { RequestContext } from '@/lib/request-context';
import { POST as recordNotice } from './[id]/sublease-owner-notice/record/route';
import { GET as getNotice } from './[id]/sublease-owner-notice/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST } from '../contracts/route';

// #1086：通知出租人的寄送結果、重寄收件人與業者待辦「轉租通知待處理」。
// 接縫是 GET /api/cases/[id]/sublease-owner-notice（寄送結果與重寄收件人）與 loadMyTodoFacts（待辦），連線是 PGlite 的 app_rw。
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
const DAY = 86_400_000;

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
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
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

const statusOf = async (s: Done) => (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;

/** 把這個案件的通知信直接標成寄送失敗（重試用完），模擬寄信服務的錯誤原文。 */
const markDead = (error: string) => asOwnerOf(`UPDATE org.outbox SET status = 'dead', last_error = $1 WHERE action = 'send_email'`, [error]);

const RAW_ERROR = 'connect ECONNREFUSED smtp.internal.mail-provider.example:587 (to owner-wang@example.com)';

// ---------------------------------------------------------------------------------------------------------------------

describe('通知狀態：每封信的寄送結果', () => {
  it('剛排入：寄送中；寄出後：已寄出，沒有失敗原因', async () => {
    const s = await doneSublease();
    let status = await statusOf(s);
    expect(status.notices[0]).toMatchObject({ delivery: 'sending', failureReason: null, sentAt: null });

    const mailer = createMockMailer();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    status = await statusOf(s);
    expect(status.notices[0]).toMatchObject({ delivery: 'sent', failureReason: null });
    expect(status.notices[0].sentAt).not.toBeNull();
  });

  it('寄信失敗但還在重試：寄送中，不顯示失敗', async () => {
    const s = await doneSublease();
    const mailer = createMockMailer();
    mailer.failNext(new Error(RAW_ERROR));
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    expect((await statusOf(s)).notices[0]).toMatchObject({ delivery: 'sending', failureReason: null });
  });

  it('重試用完（dead）：寄送失敗，原因是固定句子，不帶錯誤原文、主機名稱與收件人', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const notice = (await statusOf(s)).notices[0];
    expect(notice).toMatchObject({ delivery: 'failed', failureReason: '寄信服務暫時失敗' });
    expect(notice.failureReason).not.toMatch(/smtp|mail-provider|ECONN|@|example/);
  });

  it('收件信箱的錯誤：原因是「收件信箱無法投遞」，仍不帶原文', async () => {
    const s = await doneSublease();
    await markDead('[recipient_rejected] 550 5.1.1 <owner-wang@example.com>: Recipient address rejected: User unknown at mx.example.net');
    const notice = (await statusOf(s)).notices[0];
    expect(notice).toMatchObject({ delivery: 'failed', failureReason: '收件信箱無法投遞' });
    expect(notice.failureReason).not.toMatch(/mx\.|@|550/);
  });

  it('重寄後又失敗：新的在前，各封各自的結果', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const mailer = createMockMailer();
    const { POST: resend } = await import('./[id]/sublease-owner-notice/route');
    expect((await resend(req('POST'), ctx(s.subleaseCaseId))).status).toBe(201);
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    const status = await statusOf(s);
    expect(status.notices.map((n: { origin: string; delivery: string }) => [n.origin, n.delivery])).toEqual([['resend', 'sent'], ['contract_completed', 'failed']]);
    expect(status.notified).toBe(true);
  });
});

describe('通知狀態：重寄時的收件人', () => {
  it('屋主有可寄的 email：回目前屋主的 email', async () => {
    const s = await doneSublease();
    expect((await statusOf(s)).resendRecipient).toBe(OWNER_EMAIL);
  });

  it('代辦屋主（保留網域，沒有信箱）：null，與 ownerCanReceiveEmail 一致', async () => {
    const s = await doneSublease({ ownerEmail: PROXY_OWNER_EMAIL });
    expect(await statusOf(s)).toMatchObject({ hasOwner: true, ownerCanReceiveEmail: false, resendRecipient: null });
  });

  it('不適用（合約沒簽完）：null', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    await activateCase(kit, kit.orgA, (await json(created)).data.case_id);
    const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
    const caseId = (await json(sub)).data.case_id;
    const status = (await json(await getNotice(req('GET'), ctx(caseId)))).data;
    expect(status).toMatchObject({ applicable: false, resendRecipient: null, notices: [] });
  });

  it('別的組織讀不到：回應與案件不存在相同，也沒有收件人', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const real = await snap(await getNotice(req('GET'), ctx(s.subleaseCaseId)));
    expect(real).toEqual(await snap(await getNotice(req('GET'), ctx(newUlid()))));
    expect(real.body).not.toContain(OWNER_EMAIL);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('業者待辦：轉租通知待處理', () => {
  const rcOf = (orgId: string, role: 'admin' | 'staff' | 'viewer' = 'admin'): Extract<RequestContext, { kind: 'org' }> => ({
    kind: 'org',
    orgId,
    userId: TEST_USER_ID,
    partyId: TEST_PARTY_ID,
    role,
    hasPracticeEntity: true,
    requestId: 't',
  });

  async function todoRows(now: Date, orgId = kit.orgA, role: 'admin' | 'staff' | 'viewer' = 'admin') {
    const rc = rcOf(orgId, role);
    // 其他來源的讀取函式要求 now 在資料庫時間前後 5 分鐘內，所以未來的日子只測這一個來源
    const facts = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => {
      bindAccessContext(tx, rc);
      return rc.role === 'viewer' ? loadMyTodoFacts(tx, rc, new Date()) : subleaseNoticeFacts(tx, rc.partyId, now);
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now);
    return buildRealTodoRows(facts.filter((f) => f.type === 'sublease_notice'), today);
  }
  const after = (days: number) => new Date(Date.now() + days * DAY);

  it('剛簽完、信在寄送中、期限還遠：沒有待辦', async () => {
    await doneSublease();
    expect(await todoRows(after(0))).toEqual([]);
  });

  it('條件一：最近一封寄送失敗且還沒有通知：待辦，點進去是這個案件，寫失敗原因', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const rows = await todoRows(after(0));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ caseId: s.subleaseCaseId, kind: 'case', subject: '轉租案件', action: '重寄或改以書面通知出租人' });
    expect(rows[0].facts).toContainEqual({ label: '寄送失敗原因', value: '寄信服務暫時失敗' });
    expect(JSON.stringify(rows)).not.toMatch(/smtp|ECONN|owner-wang/);
  });

  it('條件二：期限前 7 日內仍未寄出：待辦（期限是簽完日加 30 日，第 23 日進、第 22 日還沒）', async () => {
    const s = await doneSublease();
    expect(await todoRows(after(22))).toEqual([]);
    const rows = await todoRows(after(23));
    expect(rows).toMatchObject([{ caseId: s.subleaseCaseId, action: '通知出租人', group: 'dueSoon' }]);
    const status = await statusOf(s);
    expect(rows[0].dueDate).toBe(status.dueOn);
    const [{ ok }] = await inPractice(async (tx) => (await tx.query<{ ok: boolean }>(`SELECT ($1::date + 30 = $2::date) AS ok`, [status.completedOn, status.dueOn])).rows);
    expect(ok).toBe(true);
  });

  it('條件三：已過期限仍未通知：待辦，列在已逾期', async () => {
    const s = await doneSublease();
    const rows = await todoRows(after(32));
    expect(rows).toMatchObject([{ caseId: s.subleaseCaseId, action: '通知出租人（已過期限）', group: 'overdue' }]);
    expect(rows[0].dueText).toMatch(/^已逾期 \d+ 天$/);
  });

  it('消失條件：任一封已寄出，待辦消失（失敗、近期限、過期三種都消失）', async () => {
    await doneSublease();
    await markDead(RAW_ERROR);
    expect(await todoRows(after(0))).toHaveLength(1);
    const mailer = createMockMailer();
    const s2 = await inPractice(async (tx) => (await tx.query<{ case_id: string }>('SELECT case_id FROM org.sublease_owner_notices LIMIT 1')).rows[0]);
    const { POST: resend } = await import('./[id]/sublease-owner-notice/route');
    expect((await resend(req('POST'), ctx(s2.case_id))).status).toBe(201);
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    for (const days of [0, 25, 40]) expect(await todoRows(after(days)), `第 ${days} 日`).toEqual([]);
  });

  it('消失條件：已記錄系統外書面通知，待辦消失', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
    const res = await recordNotice(req('POST', { notifiedOn: today, method: 'registered_mail', note: '掛號單號 RR123456789TW' }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(201);
    for (const days of [0, 25, 40]) expect(await todoRows(after(days)), `第 ${days} 日`).toEqual([]);
  });

  it('代辦屋主（沒有信箱）：不會寄信，期限前 7 日內與過期仍提醒去書面通知', async () => {
    await doneSublease({ ownerEmail: PROXY_OWNER_EMAIL });
    expect(await todoRows(after(0))).toEqual([]);
    expect(await todoRows(after(24))).toHaveLength(1);
    expect(await todoRows(after(40))).toHaveLength(1);
  });

  it('承辦人是別人的案件不列在我的待辦；沒有承辦人的案件列出', async () => {
    const s = await doneSublease();
    await markDead(RAW_ERROR);
    await asOwnerOf(`UPDATE org.cases SET assignee_member_id = $2 WHERE id = $1`, [s.subleaseCaseId, newUlid()]);
    expect(await todoRows(after(0))).toEqual([]);
    await asOwnerOf(`UPDATE org.cases SET assignee_member_id = NULL WHERE id = $1`, [s.subleaseCaseId]);
    expect(await todoRows(after(0))).toHaveLength(1);
  });

  it('跨組織讀不到：乙組織的人看不到甲組織案件的待辦', async () => {
    await doneSublease();
    await markDead(RAW_ERROR);
    expect(await todoRows(after(40), kit.orgB)).toEqual([]);
  });

  it('唯讀成員沒有待辦', async () => {
    await doneSublease();
    await markDead(RAW_ERROR);
    expect(await todoRows(after(40), kit.orgA, 'viewer')).toEqual([]);
  });
});
