import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, findOrCreateParty, listCaseMembers, replaceTenantMemberEmail } from '@/lib/case-store';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { loadDraftEdit, type DraftEditView } from '@/lib/contract-draft/load';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import { draftPayload, setAt } from '@/lib/contract-draft/values';
import { DATA_DIR } from '@/lib/db';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createPropertyAt, createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createListing } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as submitInquiry } from '../rent/listings/[id]/inquiries/route';
import { GET as listInquiries } from '../inquiries/route';
import { GET as getOne, PUT } from './[id]/route';
import { checkThenSend } from './send-check-test-kit';
import { POST as create } from './route';

// #1281：草稿續編頁讀出來、填承租人、存、再讀回來。接縫是 loadDraftEdit（頁面的讀取）與 PUT /api/contracts/[id]（自動存檔打的 API）。
// 存檔內容照畫面的做法：buildDraftSpec 加 draftPayload，不手寫欄位清單。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'draft-tenant-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const OWNER_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';
const TENANT = { tenantName: '陳小姐', tenantEmail: 'chen@example.com' };

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY, OWNER_EMAIL]));
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => create(req('POST', body));
const asRole = (orgId: string, role: 'admin' | 'viewer', practice = false) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: practice, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

async function load(id: string): Promise<DraftEditView> {
  const result = await loadDraftEdit(id);
  if (result.kind !== 'ok') throw new Error(`讀不到草稿：${result.kind}`);
  return result.view;
}

/** 畫面的存檔：讀出草稿、填上承租人、照畫面算出的欄位清單送 PUT。 */
async function saveFromScreen(id: string, values: Record<string, unknown>): Promise<Response> {
  const view = await load(id);
  let fields = view.contract.fields as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(values)) fields = setAt(fields, [key], value);
  const payload = draftPayload(buildDraftSpec({ ...view.contract, fields } as never, view.mandateItems, { tenantLock: view.tenantLock }), fields);
  return PUT(req('PUT', { fields: payload }), ctx(id));
}

const tenantOf = async (id: string) => {
  const fields = (await load(id)).contract.fields as unknown as Record<string, unknown>;
  return { tenantName: fields.tenantName, tenantEmail: fields.tenantEmail };
};

describe('租賃（自營）：非詢問的草稿承租人是空白，能填、存、重新整理後還在', () => {
  it('填姓名與 Email 後存檔，再讀回來還在，沒有說明書鎖', async () => {
    asRole(kit.orgB, 'admin');
    const created = await post({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    expect(await tenantOf(id)).toEqual({ tenantName: '', tenantEmail: '' });
    expect((await load(id)).tenantLock).toBeNull();
    expect((await saveFromScreen(id, TENANT)).status).toBe(200);
    expect(await tenantOf(id)).toEqual(TENANT);
  });
});

describe('承租人 Email 格式不對時，這一欄存成空白，其他欄位照存', () => {
  async function leaseWithTenant(): Promise<{ id: string; caseId: string }> {
    asRole(kit.orgB, 'admin');
    const created = await post({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    const body = (await json(created)).data;
    expect((await saveFromScreen(body.id, TENANT)).status).toBe(200);
    return { id: body.id, caseId: body.case_id };
  }

  it('存過正確值後改成 chen a@example.com：草稿沒有 Email，租金照存；改正後存得進去；清空可存', async () => {
    const { id } = await leaseWithTenant();
    expect((await saveFromScreen(id, { tenantEmail: 'chen a@example.com', rent: 23000 })).status).toBe(200);
    expect((await load(id)).contract.fields).toMatchObject({ rent: 23000, tenantEmail: '' });
    expect((await saveFromScreen(id, { tenantEmail: 'chen.new@example.com' })).status).toBe(200);
    expect(await tenantOf(id)).toMatchObject({ tenantEmail: 'chen.new@example.com' });
    expect((await saveFromScreen(id, { tenantEmail: '' })).status).toBe(200);
    expect(await tenantOf(id)).toMatchObject({ tenantEmail: '' });
  });

  it('送簽前檢查列為缺項，送簽被拒，不會用舊地址送簽', async () => {
    const { id } = await leaseWithTenant();
    expect((await saveFromScreen(id, { tenantEmail: 'chen a@example.com' })).status).toBe(200);
    const { res, check } = await checkThenSend(id);
    expect(check.sendable).toBe(false);
    expect(check.reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field)).toContain('承租人 Email');
    expect(res.status).not.toBe(200);
    const view = await load(id);
    expect(view.sendCheck?.reasons.map((r) => r.field)).toContain('承租人 Email');
  });

  it('案件更正過 Email：用更正前的值存得回去，讀回的是更正後的；格式不對的空白不會被當成更正', async () => {
    const { id, caseId } = await leaseWithTenant();
    await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) => {
      await addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, TENANT.tenantEmail, TENANT.tenantName), relation: 'lessee' });
      const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'lessee')!;
      expect(await replaceTenantMemberEmail(tx, caseId, member.id, { email: 'fixed@example.com' })).toMatchObject({ ok: true });
    });
    expect((await saveFromScreen(id, { tenantEmail: TENANT.tenantEmail })).status).toBe(200);
    const read = async () => (await json(await getOne(req('GET'), ctx(id)))).data.fields.tenantEmail;
    expect(await read()).toBe('fixed@example.com');
    // 格式不對：存成空白，讀回也是空白，畫面不會把它當成後端換過的值
    expect((await saveFromScreen(id, { tenantEmail: 'chen a@example.com' })).status).toBe(200);
    expect(await read()).toBe('');
    // 改回更正前的值又被換成更正後的
    expect((await saveFromScreen(id, { tenantEmail: TENANT.tenantEmail })).status).toBe(200);
    expect(await read()).toBe('fixed@example.com');
  });
});

describe('租賃（代管）', () => {
  it('填承租人存得了；出租人（委託人）仍由案件帶入', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    asRole(kit.orgA, 'admin', true);
    const mandator = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人')`, [mandator, `mandator-${mandator.toLowerCase()}@example.com`]));
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandator });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: mandator, scopes: ['repair'] });
    const created = await post({ property_id: granted.propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    expect(await tenantOf(id)).toEqual({ tenantName: '', tenantEmail: '' });
    expect((await saveFromScreen(id, TENANT)).status).toBe(200);
    expect(await tenantOf(id)).toEqual(TENANT);
    expect((await load(id)).contract.fields).toMatchObject({ landlordName: '測試委託人' });
  });
});

describe('轉租', () => {
  it('填承租人存得了，包租期間與業者的欄位不受影響', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    asRole(kit.orgA, 'admin', true);
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const master = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    expect(master.status).toBe(201);
    const masterBody = (await json(master)).data;
    const filled = { tenantName: '乙公司', tenantEmail: 'practice-signer@example.com', startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000, deposit: 60000, payDay: 5 };
    expect((await PUT(req('PUT', { fields: filled }), ctx(masterBody.id))).status).toBe(200);
    await activateCase(kit, kit.orgA, masterBody.caseId ?? masterBody.case_id, { startDate: '2027-01-01', endDate: '2029-12-31' });
    const created = await post({ property_id: g.propertyId, case_kind: 'sublease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    expect(await tenantOf(id)).toEqual({ tenantName: '', tenantEmail: '' });
    expect((await saveFromScreen(id, TENANT)).status).toBe(200);
    expect(await tenantOf(id)).toEqual(TENANT);
    expect((await load(id)).contract.fields).toMatchObject({ masterLeaseStart: '2027-01-01', masterLeaseEnd: '2029-12-31' });
  });
});

describe('租賃（從詢問建立）', () => {
  it('承租人照舊帶入；草稿續編頁讀得到，改了再存也行', async () => {
    const propertyId = await createVerifiedProperty(kit);
    const listing = await createListing(req('POST', { title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(propertyId));
    const listingId = (await json(listing)).data.id;
    await publish(req('POST'), ctx(listingId));
    const form = { name: '小王', phone: '0912-345-678', email: 'wang@example.com', viewing_note: '', message: '', consent: true, notice_version: INQUIRY_NOTICE_VERSION };
    await submitInquiry(req('POST', form), ctx(listingId));
    const inquiryId = (await json(await listInquiries())).data[0].id;
    const created = await post({ property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    expect(await tenantOf(id)).toEqual({ tenantName: '小王', tenantEmail: 'wang@example.com' });
    expect((await saveFromScreen(id, { rent: 19000 })).status).toBe(200);
    expect(await tenantOf(id)).toEqual({ tenantName: '小王', tenantEmail: 'wang@example.com' });
    expect((await saveFromScreen(id, TENANT)).status).toBe(200);
    expect(await tenantOf(id)).toEqual(TENANT);
  });
});

describe('能不能指派執業人員（#1282）', () => {
  it('有寫入權限、案件的管理者：草稿的讀取回報能指派（和 PUT /practitioners 用同一個 case_member.manage 判斷）', async () => {
    asRole(kit.orgB, 'admin');
    const created = await post({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    const id = (await json(created)).data.id as string;
    expect((await load(id)).canAssignPractitioners).toBe(true);
  });
});

describe('唯讀成員', () => {
  it('canWrite 是 false，PUT 被拒，承租人沒被改', async () => {
    asRole(kit.orgB, 'admin');
    const created = await post({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    const id = (await json(created)).data.id as string;
    asRole(kit.orgB, 'viewer');
    const view = await load(id);
    expect(view.canWrite).toBe(false);
    // 唯讀成員也不能指派執業人員（#1282）
    expect(view.canAssignPractitioners).toBe(false);
    const res = await PUT(req('PUT', { fields: TENANT }), ctx(id));
    // 沒有權限對外和不存在是同一個結果（404）
    expect(res.status).toBe(404);
    expect(await tenantOf(id)).toEqual({ tenantName: '', tenantEmail: '' });
  });
});

describe('不動產說明書簽署中或已完成', () => {
  const SENTENCE = {
    signing: '不動產說明書還在簽署中，不能改出租人與承租人。請先撤回不動產說明書',
    completed: '出租人與承租人已簽署不動產說明書，不能換人。要換人時請放棄案件，再重新擬約',
  } as const;

  async function leaseWithDisclosure(status: 'signing' | 'completed'): Promise<string> {
    asRole(kit.orgB, 'admin');
    const created = await post({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    const body = (await json(created)).data;
    const documentId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgB]);
      await db.query(
        `INSERT INTO org.documents (id, org_id, case_id, document_type, status, completed_at) VALUES ($1, $2, $3, 'property_disclosure', $4, ${status === 'completed' ? 'now()' : 'NULL'})`,
        [documentId, kit.orgB, body.case_id, status],
      );
      await db.query(`INSERT INTO org.case_documents (id, org_id, case_id, requirement_key, subject_type, subject_id) VALUES ($1, $2, $3, 'lease.property_disclosure', 'property_disclosure', $4)`, [newUlid(), kit.orgB, body.case_id, documentId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    return body.id as string;
  }

  it.each(['signing', 'completed'] as const)('%s：頁面的讀取回報鎖定；承租人以外的欄位存得了；後端仍拒絕換承租人，說法和畫面相同', async (status) => {
    const id = await leaseWithDisclosure(status);
    const view = await load(id);
    expect(view.tenantLock).toBe(status);
    // 畫面不再送承租人，所以租金存得了
    expect((await saveFromScreen(id, { rent: 21000 })).status).toBe(200);
    expect((await load(id)).contract.fields).toMatchObject({ rent: 21000 });
    // 後端的規則沒變：硬送承租人被擋，訊息就是畫面說明用的那一句
    const blocked = await PUT(req('PUT', { fields: TENANT }), ctx(id));
    const body = await json(blocked);
    expect({ status: blocked.status, code: body.code }).toEqual({ status: 409, code: 'disclosure_locked' });
    expect(body.error).toContain(SENTENCE[status]);
    const parties = buildDraftSpec(view.contract, null, { tenantLock: view.tenantLock }).readouts.find((r) => r.id === 'parties')!;
    expect(parties.note).toContain(SENTENCE[status]);
  });
});
