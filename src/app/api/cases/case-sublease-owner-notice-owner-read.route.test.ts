import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as recordNotice } from './[id]/sublease-owner-notice/record/route';
import { getSubleaseNoticeForOwner } from '@/lib/sublease-owner-notice/owner-read';
import { GET as getContractRoute } from '../contracts/[id]/route';
import { GET as getContractFiles } from '../contracts/[id]/files/route';
import { GET as getContractPdf } from '../contracts/[id]/pdf/route';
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
async function subleaseSent(options: { legacyMaster?: boolean; ownerParty?: string } = {}): Promise<Done> {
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

  it('沒有記錄的通知：不回傳。合約還沒簽完、通知還沒寄出、沒有通知列都是 null', async () => {
    const s = await subleaseSent();
    expect(await readAsOwner(s.subleaseCaseId)).toBeNull();
    await complete(s);
    expect(await readAsOwner(s.subleaseCaseId)).toBeNull();
    await markSent();
    expect(await readAsOwner(s.subleaseCaseId)).not.toBeNull();
  });

  it('別人物件的案件讀不到：另一位屋主、承租人、業者組織都是 null，與案件不存在逐值相同', async () => {
    const s = await subleaseSent();
    await complete(s);
    await markSent();
    const ghost = await readAsOwner(newUlid());
    expect(ghost).toBeNull();
    expect(await readAsOwner(s.subleaseCaseId, OTHER_OWNER_PARTY)).toEqual(ghost);
    expect(await readAsOwner(s.subleaseCaseId, LI_PARTY)).toEqual(ghost);
    // 業者組織的人員不是案件的 owner 成員，也走不通這個入口
    expect(await asParty(TEST_PARTY_ID, kit.orgA, (tx) => getSubleaseNoticeForOwner(tx, s.subleaseCaseId))).toEqual(ghost);
  });

  it('兩位屋主各有案件：各讀各的，互相讀不到', async () => {
    const a = await subleaseSent();
    await complete(a);
    const b = await subleaseSent({ ownerParty: OTHER_OWNER_PARTY });
    await complete(b);
    await markSent();
    expect(await readAsOwner(a.subleaseCaseId)).not.toBeNull();
    expect(await readAsOwner(b.subleaseCaseId)).toBeNull();
    expect(await readAsOwner(b.subleaseCaseId, OTHER_OWNER_PARTY)).not.toBeNull();
    expect(await readAsOwner(a.subleaseCaseId, OTHER_OWNER_PARTY)).toBeNull();
  });

  it('屋主的成員關係已結束：讀不到', async () => {
    const s = await subleaseSent();
    await complete(s);
    await markSent();
    await asOwnerOf(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now()) WHERE case_id = $1 AND relation = 'owner'`, [s.subleaseCaseId]);
    expect(await readAsOwner(s.subleaseCaseId)).toBeNull();
  });

  it('函式只有 app_rw 能執行：PUBLIC 不能，執行完不改變呼叫者的組織脈絡', async () => {
    const [fn] = await kit.asOwner((db) =>
      db
        .query<{ secdef: boolean; pub: boolean; rw: boolean; cfg: string[] | null }>(
          `SELECT p.prosecdef AS secdef, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, p.proconfig AS cfg
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'org' AND p.proname = 'owner_sublease_notice'`,
        )
        .then((r) => r.rows),
    );
    expect(fn).toMatchObject({ secdef: true, pub: false, rw: true });
    expect(fn.cfg?.some((c) => c.startsWith('search_path='))).toBe(true);
    const s = await subleaseSent();
    await complete(s);
    await markSent();
    const after = await asParty(OWNER_PARTY, kit.orgB, async (tx) => {
      await getSubleaseNoticeForOwner(tx, s.subleaseCaseId);
      return (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
    });
    expect(after).toBe(kit.orgB);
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
