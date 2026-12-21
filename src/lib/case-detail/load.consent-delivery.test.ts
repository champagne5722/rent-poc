import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { PUT as putContract } from '@/app/api/contracts/[id]/route';
import { POST } from '@/app/api/contracts/route';
import { readCaseDetail } from './load';

// #1051：新版案件詳情的「轉租同意確認書的交付」區。接縫是 readCaseDetail（consentDelivery 與 canCorrectMemberEmail），連線是 PGlite 的 app_rw。
// 交付狀態由 #1053 的 getConsentDeliveryStatus 讀出；這裡檢查畫面吃到的形狀：誰看得到、每位收件人寫成什麼、操作給不給。
// 測試環境的寄信是 log adapter，平台不寄信，所以送簽後每位收件人是「沒有寄出」；附件二沒有電子檔的案例另外標明。
// 甲組織（kit.orgA）是業者。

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
const LI_EMAIL = 'miss-li@example.com';

beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明'), ($2, $3, '李小姐') ON CONFLICT DO NOTHING`, [OWNER_PARTY, LI_PARTY, LI_EMAIL]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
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

/** 包租案件生效後，建立轉租草稿。送簽前案件在草稿。 */
async function draftSublease(): Promise<{ subleaseId: string; subleaseCaseId: string; masterCaseId: string }> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const masterCaseId = (await json(created)).data.case_id;
  await activateCase(kit, kit.orgA, masterCaseId);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const data = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(data.id))).status).toBe(200);
  return { subleaseId: data.id, subleaseCaseId: data.case_id, masterCaseId };
}

/** 轉租契約書送簽（案件進入簽署中）。送簽時系統產生交付（#1053）。 */
async function sentSublease() {
  const s = await draftSublease();
  // 送簽就是簽署服務商開始收簽：合約狀態先換成待承租人簽，案件事件再進來
  await asOwnerOf(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [s.subleaseId]);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, s.subleaseId))!));
  return s;
}

/** 撤回送簽：合約作廢，案件回到草稿。 */
async function voidContract(contractId: string): Promise<void> {
  await asOwnerOf(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [contractId]);
  await inPractice((tx) => onContractOutcomeForCase(tx, contractId, { type: 'voided' }));
}

const ALL = { readConsentDelivery: true, sendConsentDelivery: true, addCoLessee: true };
const detailOf = (caseId: string, can: Record<string, boolean> = ALL) => inPractice((tx) => readCaseDetail(tx, { caseId, now: new Date(), can }));

describe('新版案件詳情的轉租同意確認書交付', () => {
  it('送簽之後、還沒生效：每位承租人一列，寫出姓名與各自的狀態', async () => {
    const s = await sentSublease();
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.state).toBe('signing');
    expect(d.consentDelivery).toMatchObject({ applicable: true, note: null });
    expect(d.consentDelivery!.recipients).toHaveLength(1);
    expect(d.consentDelivery!.recipients[0]).toMatchObject({ name: '李小姐', relationLabel: '承租人', email: LI_EMAIL });
    // 測試環境不寄信、附件二沒有電子檔：沒有寄出，只能交付紙本；不給重寄與取得連結
    expect(d.consentDelivery!.recipients[0]).toMatchObject({ statusLabel: '沒有寄出', canResend: false, canIssueLink: false });
    expect(d.consentDelivery!.recipients[0].partyId).toEqual(expect.any(String));
  });

  it('簽署中還沒交付：提醒在對方簽名前交付', async () => {
    const s = await sentSublease();
    expect((await detailOf(s.subleaseCaseId))!.consentDelivery!.reminder).toBe('還有 1 位還沒交付。請在對方簽名前交付。');
  });

  it('送簽後才加入的共同承租人也會列出，排在承租人之後', async () => {
    const s = await sentSublease();
    const { POST: addMember } = await import('@/app/api/cases/[id]/members/route');
    const added = await addMember(req('POST', { name: '陳先生', email: 'co-chen@example.com' }), ctx(s.subleaseCaseId));
    expect(added.status).toBe(201);
    const rows = (await detailOf(s.subleaseCaseId))!.consentDelivery!.recipients;
    expect(rows.map((r) => [r.name, r.relationLabel])).toEqual([
      ['李小姐', '承租人'],
      ['陳先生', '共同承租人'],
    ]);
  });

  it('更正承租人的 Email：畫面列出新收件人，不把舊收件人的交付算進來', async () => {
    const s = await sentSublease();
    const before = (await detailOf(s.subleaseCaseId))!;
    const member = before.members!.find((m) => m.relationLabel === '承租人')!;
    const { PATCH } = await import('@/app/api/cases/[id]/members/[memberId]/route');
    const corrected = await PATCH(req('PATCH', { email: 'new-li@example.com' }), { params: Promise.resolve({ id: s.subleaseCaseId, memberId: member.id }) });
    expect(corrected.status).toBe(200);
    const after = (await detailOf(s.subleaseCaseId))!;
    expect(after.consentDelivery!.recipients).toHaveLength(1);
    expect(after.consentDelivery!.recipients[0]).toMatchObject({ name: '李小姐', email: 'new-li@example.com' });
    expect(after.consentDelivery!.recipients[0].partyId).not.toBe(before.consentDelivery!.recipients[0].partyId);
    expect(after.consentDelivery!.formerNote).toContain('已失效');
    expect(JSON.stringify(after.consentDelivery)).not.toContain(LI_EMAIL);
  });

  it('契約書被撤回：不再列收件人，寫出連結已失效；沒有任何操作', async () => {
    const s = await sentSublease();
    await voidContract(s.subleaseId);
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.consentDelivery).toMatchObject({ applicable: false, recipients: [] });
    expect(d.consentDelivery!.note).toContain('已失效');
    expect(d.consentDelivery!.note).toContain('重新送簽');
  });

  it('案件放棄：寫出案件已放棄與連結已失效', async () => {
    const s = await sentSublease();
    await voidContract(s.subleaseId);
    const { POST: abandon } = await import('@/app/api/cases/[id]/abandon/route');
    const res = await abandon(req('POST', { reason: '業者與承租人協議不簽' }), ctx(s.subleaseCaseId));
    expect(res.status, JSON.stringify(await res.clone().json())).toBeLessThan(300);
    const d = (await detailOf(s.subleaseCaseId))!;
    expect(d.consentDelivery!.note).toContain('已放棄');
    expect(d.consentDelivery!.recipients).toEqual([]);
  });

  it('沒有重寄與取得連結的權限：看得到狀態，沒有操作', async () => {
    const s = await sentSublease();
    const d = (await detailOf(s.subleaseCaseId, { readConsentDelivery: true }))!;
    expect(d.consentDelivery!.recipients[0]).toMatchObject({ canResend: false, canIssueLink: false });
  });

  it('沒有讀取的權限：資料裡沒有這一區，也沒有收件人的狀態', async () => {
    const s = await sentSublease();
    const d = (await detailOf(s.subleaseCaseId, {}))!;
    expect(d.consentDelivery).toBeUndefined();
  });

  it('還沒送簽（草稿）而且沒有先前的交付：沒有這一區', async () => {
    const s = await draftSublease();
    expect((await detailOf(s.subleaseCaseId))!.consentDelivery).toBeUndefined();
  });

  it('不是轉租案件：沒有這一區', async () => {
    const s = await draftSublease();
    expect((await detailOf(s.masterCaseId))!.consentDelivery).toBeUndefined();
  });

  it('更正 Email 的入口：條件和加入共同承租人相同，由權限決定', async () => {
    const s = await sentSublease();
    expect((await detailOf(s.subleaseCaseId, { ...ALL, addCoLessee: true }))!.canCorrectMemberEmail).toBe(true);
    expect((await detailOf(s.subleaseCaseId, { ...ALL, addCoLessee: false }))!.canCorrectMemberEmail).toBe(false);
  });
});
