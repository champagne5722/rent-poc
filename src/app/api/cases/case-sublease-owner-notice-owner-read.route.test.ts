import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { ownerNoticeReminderText } from '@/lib/jobs/timers/sublease-owner-notice-reminders';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as recordNotice } from './[id]/sublease-owner-notice/record/route';
import { getSubleaseNoticeForOwner } from '@/lib/sublease-owner-notice/owner-read';
import { GET as getContractRoute } from '../contracts/[id]/route';
import { GET as getContractFiles } from '../contracts/[id]/files/route';
import { GET as getContractPdf } from '../contracts/[id]/pdf/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST } from '../contracts/route';

// #1025 屋主讀轉租通知的四項（ADR-0112 決議 8）。本檔兩件事：
// 1. 經由真實的 route（建約、送簽、記錄書面通知）產生通知後，屋主用定義者函式 org.owner_sublease_notice 讀得到四項。
//    定義者函式本身的判定條件、跨組織與權限案例在 src/lib/sublease-owner-notice/owner-read-suite.ts（PGlite 與真實 PostgreSQL 共用）。
// 2. 原出租人讀不到轉租合約全文：合約本體、PDF、檔案清單的 API 都拒絕屋主。
// 連線是 PGlite 的 app_rw。甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());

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
async function subleaseSent(extra: Record<string, unknown> = {}): Promise<Done> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const masterCaseId: string = (await json(created)).data.case_id;
  await activateCase(kit, kit.orgA, masterCaseId);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const data = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: { ...SUBLEASE_FIELDS, ...extra } }), ctx(data.id))).status).toBe(200);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, data.id))!));
  return { propertyId: g.propertyId, masterCaseId, subleaseId: data.id, subleaseCaseId: data.case_id };
}

/** 全員簽完：簽署模組把合約改成 completed，再通知案件（與 contracts.master-lease-owner.route.test.ts 的作法相同）。 */
async function complete(s: Done): Promise<void> {
  await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [s.subleaseId]);
  await inPractice((tx) => onContractOutcomeForCase(tx, s.subleaseId, { type: 'completed' }));
}

const asParty = <T,>(partyId: string, orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);
const readAsOwner = (caseId: string, partyId = OWNER_PARTY) => asParty(partyId, kit.orgB, (tx) => getSubleaseNoticeForOwner(tx, caseId));
/** 通知已寄出：派送者寫 sent_at。 */
const markSent = () => asOwnerOf(`UPDATE org.notification_emails SET sent_at = now()`, []);

const FOUR_ITEMS = {
  propertyAddress: '臺北市大安區和平東路一段 1 號 3 樓',
  scope: 'whole',
  scopeNote: null,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  subtenantName: '李小姐',
  subtenantAddress: LI_ADDRESS,
};

describe('屋主讀轉租通知的四項（ADR-0112 決議 8）', () => {
  it('自己物件上、已寄出的通知：讀得到範圍、期間、次承租人姓名與通訊地址，只有這四項', async () => {
    const s = await subleaseSent();
    await complete(s);
    await markSent();
    const notice = await readAsOwner(s.subleaseCaseId);
    expect(notice).toEqual(FOUR_ITEMS);
    const text = JSON.stringify(notice);
    for (const secret of [LI_PHONE, LI_ID_NO, LI_EMAIL, '20000', '40000']) expect(text, secret).not.toContain(secret);
  });

  it('業者記錄了系統外的書面通知：也讀得到', async () => {
    const s = await subleaseSent();
    await complete(s);
    const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await recordNotice(req('POST', { notifiedOn: yesterday, method: 'registered_mail', note: '掛號單號 RR123456789TW' }), ctx(s.subleaseCaseId))).status).toBe(201);
    expect(await readAsOwner(s.subleaseCaseId)).toEqual(FOUR_ITEMS);
  });
});

describe('轉租契約書 v5 的租賃範圍（#1317）', () => {
  const PART = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };

  it('出租一部分：通知信與屋主讀到的都是一部，位置說明相同，不會寫成全部', async () => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'master_lease:6,sublease:5');
    // terms.scope 還是「全部」：新版本不讀它
    const s = await subleaseSent({ premisesTerms: PART });
    await complete(s);
    await markSent();
    const { rows } = await inPractice((tx) => tx.query<{ body_text: string }>('SELECT body_text FROM org.sublease_owner_notices WHERE case_id = $1', [s.subleaseCaseId]));
    expect(rows).toHaveLength(1);
    expect(rows[0].body_text).toContain('（一部：第3層房間2間，面積20平方公尺）');
    expect(rows[0].body_text).not.toContain('全部');
    expect(await readAsOwner(s.subleaseCaseId)).toEqual({ ...FOUR_ITEMS, scope: 'part', scopeNote: '第3層房間2間，面積20平方公尺' });
  });

  it('物件沒有門牌：通知信與屋主讀到的都是房屋稅籍編號，不寫地址欄（#1492）', async () => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'master_lease:6,sublease:5');
    const s = await subleaseSent({ premisesTerms: { scope: 'whole' }, premises: { noDoorplate: true, houseTaxNo: '12345678' } });
    await complete(s);
    await markSent();
    const { rows } = await inPractice((tx) => tx.query<{ subject: string; body_text: string }>('SELECT subject, body_text FROM org.sublease_owner_notices WHERE case_id = $1', [s.subleaseCaseId]));
    expect(rows[0].subject).toBe('轉租通知：房屋稅籍編號：12345678');
    expect(rows[0].body_text).toContain('轉租標的範圍：房屋稅籍編號：12345678（全部）');
    expect(rows[0].body_text).not.toContain(SUBLEASE_FIELDS.propertyAddress);
    expect(await readAsOwner(s.subleaseCaseId)).toEqual({ ...FOUR_ITEMS, propertyAddress: '房屋稅籍編號：12345678' });
  });

  it('出租全部：兩邊都是全部', async () => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'master_lease:6,sublease:5');
    const s = await subleaseSent({ premisesTerms: { scope: 'whole' }, terms: { ...SUBLEASE_FIELDS.terms, scope: 'part', scopeNote: '舊的位置' } });
    await complete(s);
    await markSent();
    const { rows } = await inPractice((tx) => tx.query<{ body_text: string }>('SELECT body_text FROM org.sublease_owner_notices WHERE case_id = $1', [s.subleaseCaseId]));
    expect(rows[0].body_text).toContain('（全部）');
    expect(await readAsOwner(s.subleaseCaseId)).toEqual(FOUR_ITEMS);
  });
});

describe('計時器的提醒', () => {
  it('第 20 日與第 30 日的文字不寫租賃範圍，所以不會和契約不同（#1317）', () => {
    for (const days of [20, 30]) {
      const { title, body } = ownerNoticeReminderText(days);
      expect(`${title}${body}`).not.toMatch(/全部|一部|部分|範圍/);
    }
  });
});

describe('原出租人讀不到轉租合約全文（應約定事項第 11 點第 1 項第 4 款）', () => {
  it('合約本體、PDF 與檔案清單的 API 都拒絕屋主，回應與合約不存在逐位元相同，也不含次承租人的資料', async () => {
    const s = await subleaseSent();
    await complete(s);
    await markSent();
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
    const ghost = newUlid();
    for (const call of [getContractRoute, getContractPdf, getContractFiles]) {
      const denied = await snap(await call(req('GET'), ctx(s.subleaseId)));
      expect(denied.status).toBeGreaterThanOrEqual(400);
      expect(denied).toEqual(await snap(await call(req('GET'), ctx(ghost))));
      for (const secret of ['李小姐', LI_ADDRESS, LI_PHONE, LI_EMAIL, LI_ID_NO]) expect(denied.body, secret).not.toContain(secret);
    }
  });
});
