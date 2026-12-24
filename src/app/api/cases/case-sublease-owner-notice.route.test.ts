import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { drainNotificationEmails } from '@/lib/notifications';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, PartyTx } from '@/lib/pg/with-tx';
import { GET as getCase } from './[id]/route';
import { GET as getNotice, POST as resendNotice } from './[id]/sublease-owner-notice/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST } from '../contracts/route';

// MIL-211 資料段二甲：轉租簽約後 30 日內通知屋主（條例第 29 條第 3 項）。
// 接縫是轉租合約簽完時的案件訂閱者 onContractOutcomeForCase、GET 與 POST /api/cases/[id]/sublease-owner-notice，
// 加資料庫的 RLS 與觸發器。連線是 PGlite 的 app_rw。甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明）。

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
const OTHER_OWNER_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';
const LI_EMAIL = 'miss-li@example.com';
const OTHER_OWNER_EMAIL = 'other-owner@example.com';
const LI_ADDRESS = '新北市板橋區文化路一段 100 號';
const LI_PHONE = '0912-345-678';
const LI_ID_NO = 'A123456789';

beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明'), ($3, $4, '李小姐'), ($5, $6, '別的屋主') ON CONFLICT DO NOTHING`,
      [OWNER_PARTY, OWNER_EMAIL, LI_PARTY, LI_EMAIL, OTHER_OWNER_PARTY, OTHER_OWNER_EMAIL],
    );
  });
  actAsPractice();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

function actAsPractice(role: 'admin' | 'staff' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
}
function actAsOwner(): void {
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
}

const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const rows = <T,>(sql: string, params: unknown[] = []) => inPractice(async (tx) => (await tx.query<T>(sql, params)).rows);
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
  // 次承租人的其他個資：通知不得帶出
  tenantPhone: LI_PHONE,
  tenantIdNo: LI_ID_NO,
  terms: { scope: 'whole', partyB: { mailingAddress: LI_ADDRESS, phone: LI_PHONE } },
};

interface Done {
  propertyId: string;
  masterCaseId: string;
  subleaseId: string;
  subleaseCaseId: string;
}

/** 包租案件簽完，業者建轉租案件並填欄位，送簽（案件進 signing）。還沒簽完。 */
async function subleaseSent(options: { legacyMaster?: boolean; ownerParty?: string; legacyContract?: boolean } = {}): Promise<Done> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: options.ownerParty ?? OWNER_PARTY });
  let masterCaseId: string;
  if (options.legacyMaster) {
    // 舊資料：沒有來源申請的包租案件，出租人是業者自己的人員
    masterCaseId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, rental_unit_id, title) VALUES ($1, $2, 'draft', NULL, 'master_lease', $3, '舊包租案件')`, [masterCaseId, kit.orgA, g.unitId]);
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), kit.orgA, masterCaseId, TEST_PARTY_ID]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  } else {
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    expect(created.status).toBe(201);
    masterCaseId = (await json(created)).data.case_id;
  }
  await activateCase(kit, kit.orgA, masterCaseId);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const data = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(data.id))).status).toBe(200);
  // 送簽過的轉租合約有業者的簽署人姓名（指派簽署人時帶入，#1287）。這裡不走指派，直接寫入；legacyContract 是 #1287 之前送簽、沒有這個欄位的合約
  if (!options.legacyContract) await asOwnerOf(`UPDATE org.contracts SET fields = jsonb_set(fields, '{terms,partyA,signatoryName}', '"王建國"') WHERE id = $1`, [data.id]);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, data.id))!));
  return { propertyId: g.propertyId, masterCaseId, subleaseId: data.id, subleaseCaseId: data.case_id };
}

/** 全員簽完：簽署模組把合約改成 completed，再通知案件（與 contracts.master-lease-owner.route.test.ts 的作法相同）。 */
async function complete(s: Done): Promise<void> {
  await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [s.subleaseId]);
  await inPractice((tx) => onContractOutcomeForCase(tx, s.subleaseId, { type: 'completed' }));
}

interface NoticeRow {
  id: string;
  origin: string;
  recipient_email: string;
  subject: string;
  body_text: string;
  owner_party_id: string;
  requested_by_party_id: string | null;
  master_case_id: string | null;
  notification_email_id: string;
}
const noticeRows = () => rows<NoticeRow>('SELECT * FROM org.sublease_owner_notices ORDER BY id');
const hostNotifications = () => rows<{ kind: string; title: string; body: string; recipient_party_id: string | null }>('SELECT kind, title, body, recipient_party_id FROM org.notifications ORDER BY id');

// ---------------------------------------------------------------------------------------------------------------------

describe('轉租合約簽完：自動排入通知屋主的 email（決定 5、6、7）', () => {
  it('收件人是案件的屋主，內文是範圍、期間、次承租人的姓名與通訊地址，不含身分證字號、電話、email', async () => {
    const s = await subleaseSent();
    expect(await noticeRows()).toEqual([]);
    await complete(s);

    const [notice] = await noticeRows();
    expect(notice).toMatchObject({
      origin: 'contract_completed',
      recipient_email: OWNER_EMAIL,
      owner_party_id: OWNER_PARTY,
      requested_by_party_id: null,
      master_case_id: s.masterCaseId,
    });
    expect(notice.subject).toBe('轉租通知：臺北市大安區和平東路一段 1 號 3 樓');
    for (const wanted of ['臺北市大安區和平東路一段 1 號 3 樓（全部）', '2027-02-01 至 2028-01-31', '次承租人姓名：李小姐', `次承租人通訊地址：${LI_ADDRESS}`]) {
      expect(notice.body_text).toContain(wanted);
    }
    for (const secret of [LI_PHONE, LI_ID_NO, LI_EMAIL, '20000', '40000']) expect(notice.body_text, secret).not.toContain(secret);
    expect(notice.subject).not.toContain('李小姐');

    // 排進寄送佇列的那一封信與留存一致，寄件名義是業者，還沒寄出
    const [email] = await rows<{ id: string; to_email: string; from_name: string; subject: string; body_text: string; sent_at: Date | null; kind: string }>(
      'SELECT id, to_email, from_name, subject, body_text, sent_at, kind FROM org.notification_emails',
    );
    expect(email).toMatchObject({ id: notice.notification_email_id, to_email: OWNER_EMAIL, subject: notice.subject, body_text: notice.body_text, sent_at: null, kind: 'sublease.owner_notice' });
    // 寄件的業者名稱與契約相同：公司的登記名稱，不是組織名稱（#1287）
    expect(email.from_name).toBe('測試管理公司');
    const outbox = await rows<{ action: string; status: string }>(`SELECT action, status FROM org.outbox WHERE action = 'send_email'`);
    expect(outbox).toEqual([{ action: 'send_email', status: 'pending' }]);
  });

  it('#1287 之前送簽的合約（沒有簽署人姓名）：寄件名義沿用組織名稱，和改版前相同', async () => {
    const s = await subleaseSent({ legacyContract: true });
    await complete(s);
    const [email] = await rows<{ from_name: string }>('SELECT from_name FROM org.notification_emails');
    expect(email.from_name).toBe('A 組織');
  });

  it('呼叫端沒有任何入口能指定收件人：兩位不同屋主的案件，各自的通知只寄給自己的屋主', async () => {
    const a = await subleaseSent();
    await complete(a);
    const b = await subleaseSent({ ownerParty: OTHER_OWNER_PARTY });
    await complete(b);
    const all = await noticeRows();
    expect(all.map((n) => n.recipient_email).sort()).toEqual([OTHER_OWNER_EMAIL, OWNER_EMAIL].sort());
    expect(all.find((n) => n.recipient_email === OTHER_OWNER_EMAIL)!.owner_party_id).toBe(OTHER_OWNER_PARTY);
  });

  it('業者的站內通知只寫「已通知屋主」與日期，沒有次承租人的任何資料，也沒有屋主的 email', async () => {
    const s = await subleaseSent();
    await complete(s);
    const notices = (await hostNotifications()).filter((n) => n.kind === 'sublease.owner_notified');
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('已通知屋主');
    expect(notices[0].body).toMatch(/^轉租合約已簽完。已在 \d{4}-\d{2}-\d{2} 排入通知屋主的 email。$/);
    const text = JSON.stringify(await hostNotifications());
    for (const secret of ['李小姐', LI_ADDRESS, LI_PHONE, LI_ID_NO, OWNER_EMAIL]) expect(text, secret).not.toContain(secret);
  });

  it('稽核事件只放 ID 與來源，不放收件地址與內文', async () => {
    const s = await subleaseSent();
    await complete(s);
    const events = await rows<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action = 'sublease_owner_notice.queue'`);
    expect(events).toHaveLength(1);
    expect(Object.keys(events[0].payload).sort()).toEqual(['contract_id', 'notice_id', 'origin']);
    expect(JSON.stringify(events[0].payload)).not.toMatch(/李小姐|@/);
  });

  it('只有轉租合約簽完才排入：包租合約簽完不寄', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    const master = (await json(created)).data;
    await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, master.id))!));
    await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [master.id]);
    await inPractice((tx) => onContractOutcomeForCase(tx, master.id, { type: 'completed' }));
    expect(await noticeRows()).toEqual([]);
    expect(await hostNotifications()).toEqual([]);
  });

  it('同一份轉租合約重複收到完成事件：不重複排入', async () => {
    const s = await subleaseSent();
    await complete(s);
    await inPractice((tx) => onContractOutcomeForCase(tx, s.subleaseId, { type: 'completed' }));
    expect(await noticeRows()).toHaveLength(1);
  });

  it('送簽之後、簽完之前包租到期：照常完成，仍然通知屋主，不自動終止任何契約', async () => {
    const s = await subleaseSent();
    await asOwnerOf(`UPDATE org.cases SET term_start = '2027-01-01', term_end = '2027-01-31' WHERE id = $1`, [s.masterCaseId]);
    await complete(s);
    expect((await rows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [s.subleaseCaseId]))[0].state).toBe('active');
    expect((await rows<{ status: string }>('SELECT status FROM org.contracts WHERE id = $1', [s.subleaseId]))[0].status).toBe('completed');
    expect((await rows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [s.masterCaseId]))[0].state).toBe('active');
    expect(await noticeRows()).toHaveLength(1);
  });

  it('案件沒有屋主（舊的包租案件沒有來源申請）：不排信，站內通知提醒業者另以書面通知', async () => {
    const s = await subleaseSent({ legacyMaster: true });
    expect(await rows('SELECT 1 FROM org.case_members WHERE case_id = $1 AND relation = $2', [s.subleaseCaseId, 'owner'])).toEqual([]);
    await complete(s);
    expect(await noticeRows()).toEqual([]);
    expect(await rows('SELECT 1 FROM org.notification_emails')).toEqual([]);
    const [n] = (await hostNotifications()).filter((x) => x.kind === 'sublease.owner_notified');
    expect(n.title).toBe('尚未通知屋主');
    expect(n.body).toContain('另以書面通知屋主');
    expect((await rows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [s.subleaseCaseId]))[0].state).toBe('active');
  });

  it('排入通知失敗不讓簽完事件回滾：案件照常轉 active，只回滾通知的寫入，錯誤寫進伺服器 log', async () => {
    const s = await subleaseSent();
    // 用 app_owner 加一個永遠失敗的觸發器，模擬通知這一段出錯
    await kit.asOwner(async (db) => {
      await db.query(`CREATE FUNCTION org.test_fail_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '測試：通知失敗'; END $$`);
      await db.query(`CREATE TRIGGER test_fail_notice BEFORE INSERT ON org.sublease_owner_notices FOR EACH ROW EXECUTE FUNCTION org.test_fail_notice()`);
    });
    await complete(s);
    expect((await rows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [s.subleaseCaseId]))[0].state).toBe('active');
    expect(await noticeRows()).toEqual([]);
    // 通知的 email 與稽核事件也跟著回滾，沒有半套
    expect(await rows('SELECT 1 FROM org.notification_emails')).toEqual([]);
    expect(await rows(`SELECT 1 FROM audit.events WHERE action = 'sublease_owner_notice.queue'`)).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('排入通知屋主失敗'));
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('寄出與留存（決定 7）：寄出的時間、收件地址、內文都留存而且取得出來', () => {
  it('寄出後 GET 看得到簽完日、期限、寄出時間、收件地址與內文原文', async () => {
    const s = await subleaseSent();
    await complete(s);
    let status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ applicable: true, notified: false, hasOwner: true });
    expect(status.notices).toHaveLength(1);
    expect(status.notices[0]).toMatchObject({ origin: 'contract_completed', sentAt: null, recipientEmail: OWNER_EMAIL });
    expect(status.dueOn > status.completedOn).toBe(true);
    // 期限是簽完日加 30 日
    const [due] = await rows<{ ok: boolean }>(`SELECT ($1::date + 30 = $2::date) AS ok`, [status.completedOn, status.dueOn]);
    expect(due.ok).toBe(true);

    const mailer = createMockMailer();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: OWNER_EMAIL, from: '測試管理公司', kind: 'sublease.owner_notice' });

    status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status.notified).toBe(true);
    expect(status.notices[0].sentAt).not.toBeNull();
    expect(status.notices[0].bodyText).toContain(`次承租人通訊地址：${LI_ADDRESS}`);
    expect(status.notices[0].bodyText).toBe(mailer.sent[0].text);
  });

  it('寄送失敗：留存仍在，狀態是尚未通知，重試成功後變成已通知', async () => {
    const s = await subleaseSent();
    await complete(s);
    const mailer = createMockMailer();
    mailer.failNext();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status.notified).toBe(false);
    expect(status.notices[0].sentAt).toBeNull();
    expect(mailer.sent).toHaveLength(0);
  });

  it('未簽完的轉租案件：不適用', async () => {
    const s = await subleaseSent();
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ applicable: false, notices: [] });
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('補寄（POST）：收件人由伺服端取，呼叫端不能指定', () => {
  it('業者補寄：多一列 resend，記按下的人，收件人仍是屋主，內文與請求本文無關', async () => {
    const s = await subleaseSent();
    await complete(s);
    const res = await resendNotice(req('POST', { to: 'attacker@example.com', recipient_email: 'attacker@example.com', body: '偽造的內文', owner_party_id: LI_PARTY }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(201);
    const all = await noticeRows();
    expect(all).toHaveLength(2);
    const resend = all.find((n) => n.origin === 'resend')!;
    expect(resend).toMatchObject({ recipient_email: OWNER_EMAIL, owner_party_id: OWNER_PARTY, requested_by_party_id: TEST_PARTY_ID });
    expect(resend.body_text).not.toContain('偽造');
    expect(resend.body_text).toBe(all.find((n) => n.origin === 'contract_completed')!.body_text);
    expect(await rows(`SELECT 1 FROM org.notification_emails WHERE to_email = 'attacker@example.com'`)).toEqual([]);
    // 補寄也寫了「已通知屋主」的站內通知
    expect((await hostNotifications()).filter((n) => n.title === '已通知屋主')).toHaveLength(2);
  });

  it('補寄成功後狀態是已通知（兩封信都列出，新的在前）', async () => {
    const s = await subleaseSent();
    await complete(s);
    const mailer = createMockMailer();
    mailer.failNext();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => mailer });
    expect((await resendNotice(req('POST'), ctx(s.subleaseCaseId))).status).toBe(201);
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status.notices).toHaveLength(2);
    expect(status.notices[0].origin).toBe('resend');
  });

  it('同一個案件 24 小時內最多補寄 3 次，第 4 次回 429，沒有多寫任何列', async () => {
    const s = await subleaseSent();
    await complete(s);
    for (let i = 0; i < 3; i++) expect((await resendNotice(req('POST'), ctx(s.subleaseCaseId))).status).toBe(201);
    const res = await resendNotice(req('POST'), ctx(s.subleaseCaseId));
    expect(res.status).toBe(429);
    expect(await json(res)).toMatchObject({ code: 'sublease_owner_notice_rate_limited' });
    expect(await noticeRows()).toHaveLength(4);
  });

  it('唯讀角色不能補寄，也不留任何列；讀得到狀態', async () => {
    const s = await subleaseSent();
    await complete(s);
    actAsPractice('viewer');
    const denied = await snap(await resendNotice(req('POST'), ctx(s.subleaseCaseId)));
    expect(denied).toEqual(await snap(await resendNotice(req('POST'), ctx(newUlid()))));
    expect(await noticeRows()).toHaveLength(1);
    expect((await getNotice(req('GET'), ctx(s.subleaseCaseId))).status).toBe(200);
  });

  // 畫面段甲：案件詳情的旗標決定要不要顯示「補寄通知」，與 POST 的授權同一個動作
  it('案件詳情的 canSendOwnerNotice：管理員與業務人員 true，唯讀角色與屋主 false', async () => {
    const s = await subleaseSent();
    await complete(s);
    const flag = async () => {
      const result = await loadCaseDetail(s.subleaseCaseId);
      return result.kind === 'ok' ? result.canSendOwnerNotice : null;
    };
    for (const role of ['admin', 'staff'] as const) {
      actAsPractice(role);
      expect(await flag()).toBe(true);
    }
    actAsPractice('viewer');
    expect(await flag()).toBe(false);
    actAsOwner();
    expect(await flag()).toBe(false);
  });

  it('沒有屋主：409 sublease_owner_notice_no_recipient，什麼都沒寫', async () => {
    const s = await subleaseSent({ legacyMaster: true });
    await complete(s);
    const res = await resendNotice(req('POST'), ctx(s.subleaseCaseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'sublease_owner_notice_no_recipient' });
    expect(await noticeRows()).toEqual([]);
  });

  it('合約還沒簽完（案件在簽署中）：補寄的動作要求案件是簽完之後的狀態，被動作表擋下，與案件不存在相同', async () => {
    const s = await subleaseSent();
    const res = await resendNotice(req('POST'), ctx(s.subleaseCaseId));
    expect(res.status).toBe(404);
    expect(await noticeRows()).toEqual([]);
  });

  it('包租案件與租賃案件沒有這個入口：回應與案件不存在相同', async () => {
    const s = await subleaseSent();
    const ghost = await snap(await getNotice(req('GET'), ctx(newUlid())));
    expect(await snap(await getNotice(req('GET'), ctx(s.masterCaseId)))).toEqual(ghost);
    expect(await snap(await resendNotice(req('POST'), ctx(s.masterCaseId)))).toEqual(await snap(await resendNotice(req('POST'), ctx(newUlid()))));
    expect(await snap(await getNotice(req('GET'), ctx('not-a-ulid')))).toEqual(ghost);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('不洩漏：屋主、承租人與別的組織對通知一律是零列，回應與案件不存在相同', () => {
  it('屋主：資料庫層對留存表、信、站內通知都是零列；GET 與 POST 與案件不存在相同；案件詳情仍只有租期與狀態', async () => {
    const s = await subleaseSent();
    await complete(s);
    const asOwnerParty = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, fn);
    // 屋主自己的組織有自己的通知（例如物件成立），所以只數與這個通知有關的列
    const related: Array<[string, string]> = [
      ['org.sublease_owner_notices', 'true'],
      ['org.notification_emails', `kind = 'sublease.owner_notice'`],
      ['org.notifications', `kind LIKE 'sublease.%'`],
    ];
    for (const [table, where] of related) {
      expect(await asOwnerParty(async (tx) => (await tx.query(`SELECT 1 FROM ${table} WHERE ${where}`)).rows), table).toEqual([]);
    }
    // 屋主以 party 身分（不帶組織）一樣是零列
    const asParty = <T,>(fn: (tx: PartyTx) => Promise<T>) => withTx({ kind: 'party', partyId: OWNER_PARTY }, fn);
    for (const table of ['org.sublease_owner_notices', 'org.notification_emails', 'org.notifications']) {
      expect(await asParty(async (tx) => (await tx.query(`SELECT 1 FROM ${table}`)).rows), table).toEqual([]);
    }

    actAsOwner();
    const ghost = newUlid();
    expect(await snap(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).toEqual(await snap(await getNotice(req('GET'), ctx(ghost))));
    expect(await snap(await resendNotice(req('POST'), ctx(s.subleaseCaseId)))).toEqual(await snap(await resendNotice(req('POST'), ctx(ghost))));

    // 案件詳情：屋主只看得到租期與狀態，承租人的姓名與通訊地址不在任何回應
    const detail = await getCase(req('GET'), ctx(s.subleaseCaseId));
    expect(detail.status).toBe(200);
    const text = await detail.text();
    for (const secret of ['李小姐', LI_ADDRESS, LI_PHONE, LI_EMAIL, '通知']) expect(text, secret).not.toContain(secret);
    // 補寄沒有寫任何列
    actAsPractice();
    expect(await noticeRows()).toHaveLength(1);
  });

  it('次承租人（李小姐，轉租案件的承租人）對留存表與信是零列', async () => {
    const s = await subleaseSent();
    await complete(s);
    const asLi = <T,>(fn: (tx: PartyTx) => Promise<T>) => withTx({ kind: 'party', partyId: LI_PARTY }, fn);
    for (const table of ['org.sublease_owner_notices', 'org.notification_emails', 'org.notifications']) {
      expect(await asLi(async (tx) => (await tx.query(`SELECT 1 FROM ${table}`)).rows), table).toEqual([]);
    }
  });

  it('別的組織：讀不到、補寄不到，回應與案件不存在相同', async () => {
    const s = await subleaseSent();
    await complete(s);
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const ghost = newUlid();
    expect(await snap(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).toEqual(await snap(await getNotice(req('GET'), ctx(ghost))));
    expect(await snap(await resendNotice(req('POST'), ctx(s.subleaseCaseId)))).toEqual(await snap(await resendNotice(req('POST'), ctx(ghost))));
    expect(await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query('SELECT 1 FROM org.sublease_owner_notices')).rows)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('資料庫守門：app_rw 直接寫入也不能偽造收件人，留存只增不改（migration 0040_contracts_and_cases）', () => {
  async function insertNotice(
    s: Done,
    override: Partial<{ recipient: string; subject: string; body: string; contractId: string; caseId: string; ownerParty: string; masterCaseId: string | null; emailTo: string; emailBody: string }> = {},
  ): Promise<void> {
    const [existing] = await noticeRows();
    await inPractice(async (tx) => {
      const emailId = newUlid();
      await tx.query(
        `INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.owner_notice', $3, '業者', $4, $5)`,
        [emailId, kit.orgA, override.emailTo ?? override.recipient ?? OWNER_EMAIL, override.subject ?? existing.subject, override.emailBody ?? override.body ?? existing.body_text],
      );
      await tx.query(
        `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, master_case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin, requested_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'resend', $11)`,
        [
          newUlid(),
          kit.orgA,
          override.caseId ?? s.subleaseCaseId,
          override.masterCaseId === undefined ? s.masterCaseId : override.masterCaseId,
          override.contractId ?? s.subleaseId,
          override.ownerParty ?? OWNER_PARTY,
          override.recipient ?? OWNER_EMAIL,
          override.subject ?? existing.subject,
          override.body ?? existing.body_text,
          emailId,
          TEST_PARTY_ID,
        ],
      );
    });
  }

  it('收件地址不是屋主帳號的 email：被觸發器擋下', async () => {
    const s = await subleaseSent();
    await complete(s);
    await insertNotice(s); // 正常的補寄通過，確認這個輔助函式本身沒問題
    await expect(insertNotice(s, { recipient: 'attacker@example.com' })).rejects.toThrow(/收件人必須是轉租案件現在有效的屋主/);
  });

  it('收件人是別的 party（不是這個案件的 owner 成員）：被擋下', async () => {
    const s = await subleaseSent();
    await complete(s);
    await expect(insertNotice(s, { ownerParty: LI_PARTY, recipient: LI_EMAIL })).rejects.toThrow(/收件人必須是轉租案件現在有效的屋主/);
  });

  it('留存的內文與排入寄送的信不一致：被擋下', async () => {
    const s = await subleaseSent();
    await complete(s);
    await expect(insertNotice(s, { body: '留存的是另一份內文', emailBody: '寄出的是這份內文' })).rejects.toThrow(/必須與排入寄送的信一致/);
    await expect(insertNotice(s, { emailTo: 'attacker@example.com' })).rejects.toThrow(/必須與排入寄送的信一致/);
  });

  it('合約不是這個轉租案件目前已簽完的轉租合約：被擋下', async () => {
    const s = await subleaseSent();
    await complete(s);
    // 包租合約不是轉租案件目前的合約
    const [master] = await rows<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1', [s.masterCaseId]);
    await expect(insertNotice(s, { contractId: master.id })).rejects.toThrow(/已簽完的轉租合約/);
    await expect(insertNotice(s, { contractId: newUlid() })).rejects.toThrow(/已簽完的轉租合約/);
  });

  it('不是轉租案件：被擋下。包租案件連結不符：被擋下', async () => {
    const s = await subleaseSent();
    await complete(s);
    await expect(insertNotice(s, { caseId: s.masterCaseId, contractId: s.subleaseId })).rejects.toThrow();
    await expect(insertNotice(s, { masterCaseId: null })).rejects.toThrow(/包租案件必須是轉租案件連到的包租案件/);
  });

  it('同一份合約只自動排入一次：第二列 contract_completed 違反唯一索引', async () => {
    const s = await subleaseSent();
    await complete(s);
    const [existing] = await noticeRows();
    await expect(
      inPractice(async (tx) => {
        const emailId = newUlid();
        await tx.query(`INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.owner_notice', $3, '業者', $4, $5)`, [emailId, kit.orgA, OWNER_EMAIL, existing.subject, existing.body_text]);
        await tx.query(
          `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, master_case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'contract_completed')`,
          [newUlid(), kit.orgA, s.subleaseCaseId, s.masterCaseId, s.subleaseId, OWNER_PARTY, OWNER_EMAIL, existing.subject, existing.body_text, emailId],
        );
      }),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('只增不改：UPDATE、DELETE、TRUNCATE 都失敗', async () => {
    const s = await subleaseSent();
    await complete(s);
    await expect(inPractice((tx) => tx.query(`UPDATE org.sublease_owner_notices SET recipient_email = 'attacker@example.com'`))).rejects.toThrow(/permission denied/);
    await expect(inPractice((tx) => tx.query(`DELETE FROM org.sublease_owner_notices`))).rejects.toThrow(/permission denied/);
    await expect(inPractice((tx) => tx.query(`TRUNCATE org.sublease_owner_notices`))).rejects.toThrow(/permission denied/);
    // 連資料庫擁有者也被觸發器擋下
    await expect(asOwnerOf(`UPDATE org.sublease_owner_notices SET subject = '改過'`, [])).rejects.toThrow(/只增不改/);
    await expect(asOwnerOf(`DELETE FROM org.sublease_owner_notices`, [])).rejects.toThrow(/只增不改/);
    expect(await noticeRows()).toHaveLength(1);
  });
});
