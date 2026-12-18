import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsError, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { POST as advance } from '../mock/advance/route';
import { POST as createProperty } from '../properties/route';
import { GET as getOne } from './[id]/route';
import { GET as getAuditTrail } from './[id]/audit-trail/route';
import { GET as getEvents } from './[id]/events/route';
import { GET as getFiles } from './[id]/files/route';
import { GET as getPdf } from './[id]/pdf/route';
import { POST as resend } from './[id]/resend/route';
import { POST as send } from './[id]/send/route';
import { GET as getSignLink } from './[id]/sign-link/route';
import { GET as getSignedPdf } from './[id]/signed-pdf/route';
import { PUT } from './[id]/route';
import { POST as voidContract } from './[id]/void/route';
import { POST as webhook } from '../webhooks/dottedsign/route';
import { GET as health } from '../health/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signing-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-83：送簽、撤回、簽署連結與下載的 route 都改走 ULID。簽署模組用 mock 模式（沒有點點簽金鑰），
// 合約與簽署任務都在 PostgreSQL（PGlite，MIL-85）。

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
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '合約不存在' }) };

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

/** 建一份欄位齊全、簽名框設好的草稿。 */
async function readyDraft(): Promise<string> {
  const propertyRes = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(propertyRes)).data.id;
  await verifyProperty(kit, propertyId);
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS }), ctx(id));
  // 審閱期（MIL-242）：線上送簽要有交付日並滿三個曆日
  await deliverDraft(id);
  return id;
}

const statusOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.status;
const eventTypes = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data.map((e: { type: string }) => e.type);
const mockAdvance = (contractId: unknown, event: string, reason?: string) =>
  advance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event, reason }) }));

describe('送簽與簽署的時間只取伺服器的現在，請求內容裡的時間一律不讀（#856）', () => {
  const FAKE = '2020-01-01T00:00:00.000Z';
  const eventsOf = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data as Array<{ type: string; created_at: string }>;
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
