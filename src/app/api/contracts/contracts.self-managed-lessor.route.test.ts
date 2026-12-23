import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { DATA_DIR } from '@/lib/db';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { POST as createListing } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as submitInquiry } from '../rent/listings/[id]/inquiries/route';
import { GET as listInquiries } from '../inquiries/route';
import { GET as getOne, PUT } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// #1125：屋主自營租賃的合約草稿，出租人的姓名與 Email 建立時就帶入，屋主不必自己填。
// #1286 改了姓名的來源：姓名是屋主送件裡主張、已通過平台核對的姓名（test-kit 的 claimedOwner），
// 不取帳號的顯示名稱，也不取組織名稱（control.orgs.name）。Email 取自建立草稿的帳號。
// 接縫：POST /api/contracts（物件「新增案件」與詢問「用這筆詢問擬約」同一條路）、PUT 與 send。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'self-managed-lessor-')),
  };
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
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const setOrg = (name: string, form: 'individual' | 'corporate') =>
  kit.asOwner(async (db) => {
    await db.query('UPDATE control.orgs SET name = $2, org_form = $3 WHERE id = $1', [kit.orgA, name, form]);
    // 帳號的顯示名稱是「lin」，契約上要寫登記的姓名
    await db.query(`UPDATE control.parties SET display_name = 'lin', email = 'lin@example.com' WHERE id = $1`, [TEST_PARTY_ID]);
  });

const fieldsOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.fields as Record<string, unknown>;

async function draftFromProperty(claimedOwner = '林雅華'): Promise<string> {
  const propertyId = await createVerifiedProperty(kit, { claimedOwner });
  const res = await create(req('POST', { property_id: propertyId, case_kind: 'lease' }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

describe('自營租賃草稿帶入出租人（#1125）', () => {
  it('個人屋主：從物件新增案件，出租人姓名是核對過的姓名，不是帳號顯示名稱，也不是組織名稱', async () => {
    await setOrg('林小姐', 'individual');
    const fields = await fieldsOf(await draftFromProperty());
    expect(fields).toMatchObject({ landlordName: '林雅華', landlordEmail: 'lin@example.com' });
  });

  it('法人屋主：出租人姓名是核對過的公司名稱', async () => {
    await setOrg('大安資產', 'corporate');
    const fields = await fieldsOf(await draftFromProperty('大安資產管理股份有限公司'));
    expect(fields).toMatchObject({ landlordName: '大安資產管理股份有限公司', landlordEmail: 'lin@example.com' });
  });

  it('從詢問擬約：承租人與出租人都帶入', async () => {
    await setOrg('林小姐', 'individual');
    const propertyId = await createVerifiedProperty(kit, { claimedOwner: '林雅華' });
    const listing = await createListing(req('POST', { title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(propertyId));
    const listingId = (await json(listing)).data.id;
    await publish(req('POST'), ctx(listingId));
    const form = { name: '小王', phone: '0912-345-678', email: 'wang@example.com', viewing_note: '', message: '', consent: true, notice_version: INQUIRY_NOTICE_VERSION };
    await submitInquiry(req('POST', form), ctx(listingId));
    const inquiryId = (await json(await listInquiries())).data[0].id;
    const res = await create(req('POST', { property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId }));
    expect(res.status).toBe(201);
    expect(await fieldsOf((await json(res)).data.id)).toMatchObject({
      landlordName: '林雅華',
      landlordEmail: 'lin@example.com',
      tenantName: '小王',
      tenantEmail: 'wang@example.com',
    });
  });

  it('填完其餘必填欄位與交付日後，屋主不必補出租人就能送簽', async () => {
    await setOrg('林小姐', 'individual');
    const id = await draftFromProperty();
    const put = await PUT(
      req('PUT', {
        fields: { tenantName: '王租客', tenantEmail: 'tenant@example.com', startDate: '2026-09-01', endDate: '2027-08-31', rent: 20000 },
        signing_method: 'online',
        signature_fields: [
          { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
          { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
        ],
      }),
      ctx(id),
    );
    expect(put.status).toBe(200);
    await deliverDraft(id);
    const res = await send(req('POST'), ctx(id));
    expect(res.status).toBe(200);
    const one = await json(await getOne(req('GET'), ctx(id)));
    expect(one.data.status).toBe('awaiting_tenant');
    expect(one.signing_progress.signers.find((s: { role: string }) => s.role === 'party_a')).toMatchObject({ name: '林雅華', email: 'lin@example.com' });
  });
});

describe('出租人空白的既有自營租賃草稿（#1125 補救，#1286 改姓名的規則）', () => {
  it('存檔時補上出租人；Email 已有的值不蓋掉，姓名一律是核對過的姓名', async () => {
    await setOrg('林小姐', 'individual');
    const id = await draftFromProperty();
    // 模擬舊草稿：出租人兩欄是空的
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      tx.query(`UPDATE org.contracts SET fields = fields || '{"landlordName":"","landlordEmail":""}'::jsonb WHERE id = $1`, [id]),
    );
    // 讀取時姓名已在記憶體帶入核對過的姓名（#1286），Email 還是空的
    expect(await fieldsOf(id)).toMatchObject({ landlordName: '林雅華', landlordEmail: '' });
    expect((await PUT(req('PUT', { fields: { tenantName: '王租客' } }), ctx(id))).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ landlordName: '林雅華', landlordEmail: 'lin@example.com', tenantName: '王租客' });

    // 出租人已鎖（#1286：取代 #1125「使用者改的值要保留」）：姓名是核對過的姓名，Email 是屋主帳號的 Email，請求裡的值不收
    expect((await PUT(req('PUT', { fields: { landlordName: '林房東', landlordEmail: 'landlord@example.com' } }), ctx(id))).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ landlordName: '林雅華', landlordEmail: 'lin@example.com' });
  });
});
