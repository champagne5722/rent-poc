import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { GET as getContract, PUT as putContract } from '../contracts/[id]/route';
import { POST as send } from '../contracts/[id]/send/route';
import { POST as createContract } from '../contracts/route';
import { GET as listInquiries } from '../inquiries/route';
import { GET as getInquiry } from '../inquiries/[id]/route';
import { POST as advance } from '../mock/advance/route';
import { POST as createListing } from '../properties/[id]/listing/route';
import { POST as submitInquiry } from '../rent/listings/[id]/inquiries/route';
import { GET as frontGet } from '../rent/listings/[id]/route';
import { GET as frontSearch } from '../rent/listings/route';
import { POST as publish } from './[id]/publish/route';

// #764：Phase 1 正流程從頭走到尾（地圖 #767）。全部走真實的 route，簽署用 mock 模式（沒有點點簽金鑰）。
// 陳太太（屋主組織）刊登 → 小林在前台找到並送出詢問 → 陳太太從詢問擬約、送簽 → 小林與陳太太簽完 → 刊登已下架。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'happy-path-')) };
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

describe('Phase 1 正流程', () => {
  it('從刊登到簽署完成', async () => {
    // 1. 陳太太刊登已核對的物件
    const propertyId = await createVerifiedProperty(kit);
    const created = await createListing(req('POST', { title: '大安區近捷運套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434, available_from: '2027-01-01' }), ctx(propertyId));
    expect(created.status).toBe(201);
    const listingId = (await json(created)).data.id;
    expect((await publish(req('POST'), ctx(listingId))).status).toBe(200);

    // 2. 小林在前台找到租屋（免登入，只讀發布快照）
    const found = (await json(await frontSearch(new NextRequest('http://localhost/api/rent/listings?city=臺北市&rent_max=20000')))).data;
    expect(found.map((l: { id: string }) => l.id)).toEqual([listingId]);

    // 3. 小林送出詢問
    const sent = await submitInquiry(
      req('POST', { name: '小林', phone: '0912345678', email: 'lin@example.com', viewing_note: '週末', message: '', consent: true, notice_version: INQUIRY_NOTICE_VERSION }),
      ctx(listingId),
    );
    expect(sent.status).toBe(201);

    // 4. 陳太太在「詢問」看到，從詢問擬約：承租人姓名與 Email 已帶入
    const inquiryId = (await json(await listInquiries())).data[0].id;
    const draft = await createContract(req('POST', { property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId }));
    expect(draft.status).toBe(201);
    const contractId = (await json(draft)).data.id;
    const fields = (await json(await getContract(req('GET'), ctx(contractId)))).data.fields;
    expect(fields).toMatchObject({ tenantName: '小林', tenantEmail: 'lin@example.com', rent: 18000, deposit: 36000, startDate: '2027-01-01' });

    // 5. 陳太太補齊出租人與租期、放簽名框，交付審閱後送簽
    const put = await putContract(
      req('PUT', {
        fields: { ...fields, landlordName: '陳太太', landlordEmail: 'chen@example.com', endDate: '2027-12-31' },
        signing_method: 'online',
        signature_fields: [
          { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
          { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
        ],
      }),
      ctx(contractId),
    );
    expect(put.status).toBe(200);
    await deliverDraft(contractId);
    const sendRes = await send(req('POST'), ctx(contractId));
    expect(sendRes.status).toBe(200);

    // 6. 送簽後刊登自動下架，前台讀不到
    expect((await frontGet(req('GET'), ctx(listingId))).status).toBe(404);
    expect((await json(await frontSearch(new NextRequest('http://localhost/api/rent/listings')))).data).toEqual([]);

    // 7. 小林簽、陳太太簽，合約完成
    const advanceTo = (event: string) => advance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event }) }));
    expect((await json(await advanceTo('signed'))).data.status).toBe('awaiting_landlord');
    expect((await json(await advanceTo('completed'))).data.status).toBe('completed');

    // 詢問記著這份合約
    expect((await json(await getInquiry(req('GET'), ctx(inquiryId)))).data).toMatchObject({ status: 'drafted', contract_id: contractId });
  });
});
