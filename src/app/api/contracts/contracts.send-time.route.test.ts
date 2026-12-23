import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { POST as advance } from '../mock/advance/route';
import { POST as createProperty } from '../properties/route';
import { GET as getEvents } from './[id]/events/route';
import { POST as send } from './[id]/send/route';
import { PUT } from './[id]/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// #856：送簽與簽署的時間只取伺服器的現在。請求內容帶的時間欄位一律不讀，否則網站就能改寫有法律效果的簽署時間。
// 簽署模組用 mock 模式，合約與簽署任務在 PGlite。

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signing-time-')),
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
  new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
};

async function verifiedProperty(): Promise<string> {
  const res = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(res)).data.id;
  await verifyProperty(kit, propertyId);
  return propertyId;
}

/** 建一份欄位齊全、簽名框設好、已交付審閱的草稿。 */
async function readyDraft(): Promise<string> {
  const propertyId = await verifiedProperty();
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id));
  await deliverDraft(id);
  return id;
}

const eventsOf = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data as Array<{ type: string; created_at: string }>;

describe('送簽與簽署的時間只取伺服器的現在，請求內容裡的時間一律不讀（#856）', () => {
  const FAKE = '2020-01-01T00:00:00.000Z';
  const near = (iso: string) => Math.abs(Date.now() - new Date(iso).getTime()) < 60_000;

  it('送簽：本文帶任何時間欄位，歷程的送簽時間仍是現在', async () => {
    const id = await readyDraft();
    const res = await send(req('POST', { method: 'online', at: FAKE, now: FAKE, sent_at: FAKE, occurred_at: FAKE }), ctx(id));
    expect(res.status).toBe(200);
    const sent = (await eventsOf(id)).find((e) => e.type === 'sent')!;
    expect(sent.created_at).not.toBe(FAKE);
    expect(near(sent.created_at)).toBe(true);
  });

  it('模擬簽署：本文帶任何時間欄位，簽署與完成的歷程時間仍是現在', async () => {
    const id = await readyDraft();
    await send(req('POST'), ctx(id));
    const body = (event: string) => new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: id, event, at: FAKE, now: FAKE, occurred_at: FAKE, event_datetime: FAKE }) });
    expect((await advance(body('signed'))).status).toBe(200);
    expect((await advance(body('signed'))).status).toBe(200);
    const events = await eventsOf(id);
    const signed = events.filter((e) => e.type === 'signer_signed' || e.type === 'completed');
    expect(signed.length).toBeGreaterThan(0);
    for (const e of signed) {
      expect(e.created_at, e.type).not.toBe(FAKE);
      expect(near(e.created_at), e.type).toBe(true);
    }
  });
});
