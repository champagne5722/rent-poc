import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as listInquiries } from '@/app/api/inquiries/route';
import { POST as publish } from '@/app/api/listings/[id]/publish/route';
import { POST as createListing } from '@/app/api/properties/[id]/listing/route';
import { POST as submitInquiry } from '@/app/api/rent/listings/[id]/inquiries/route';
import { DATA_DIR } from '@/lib/db';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { Contract, SignatureField } from '@/lib/types';
import { POST as copy } from './[id]/copy/route';
import { GET as getOne, PUT } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { POST as voidRoute } from './[id]/void/route';
import { deliverDraft, DELIVERED_LONG_AGO } from './review-delivery-test-kit';
import { POST as createRoute } from './route';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 簽署方式「還沒選」（#1137）：新草稿不預設線上。三條建立路徑、送簽被擋、改選不清資料，
// 以及 migration 之前就有簽署方式的草稿照常送簽。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signing-method-')),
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
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

const read = async (id: string): Promise<Contract> => (await json(await getOne(req('GET'), ctx(id)))).data;
const save = async (id: string, payload: Record<string, unknown>) => {
  const res = await PUT(req('PUT', payload), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
};
const createFromProperty = async (propertyId?: string) => {
  const res = await createRoute(req('POST', { property_id: propertyId ?? (await createVerifiedProperty(kit)), case_kind: 'lease' }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
};
/** 欄位、簽名框與交付日都齊全，只差選簽署方式的草稿。 */
const readyDraft = async () => {
  const id = await createFromProperty();
  await save(id, { fields: READY_FIELDS, signature_fields: BOXES });
  await deliverDraft(id, DELIVERED_LONG_AGO);
  return id;
};
const signTaskCount = () => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.sign_tasks')).rows[0].n);

describe('新草稿的簽署方式是還沒選', () => {
  it('從資產新增案件', async () => {
    expect((await read(await createFromProperty())).signing_method).toBeNull();
  });

  it('從詢問擬約', async () => {
    const propertyId = await createVerifiedProperty(kit);
    const listing = await createListing(req('POST', { title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(propertyId));
    const listingId = (await json(listing)).data.id;
    await publish(req('POST'), ctx(listingId));
    await submitInquiry(
      req('POST', { name: '小林', phone: '0912-345-678', email: 'lin@example.com', viewing_note: '平日晚上', message: '可以養貓嗎', consent: true, notice_version: INQUIRY_NOTICE_VERSION }),
      ctx(listingId),
    );
    const inquiryId = (await json(await listInquiries())).data[0].id;
    const res = await createRoute(req('POST', { property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId }));
    expect(res.status).toBe(201);
    const contract = await read((await json(res)).data.id);
    expect(contract.signing_method).toBeNull();
    expect(contract.fields).toMatchObject({ tenantName: '小林' });
  });

  it('複製合約：來源選過線上，新草稿還是還沒選', async () => {
    const source = await readyDraft();
    await save(source, { signing_method: 'online' });
    expect((await send(req('POST'), ctx(source))).status).toBe(200);
    const voided = await voidRoute(req('POST', { reason: '改租金' }), ctx(source));
    expect(voided.status, await voided.clone().text()).toBe(200);
    const res = await copy(req('POST'), ctx(source));
    expect(res.status).toBe(201);
    const contract = await read((await json(res)).data.id);
    expect(contract.signing_method).toBeNull();
    expect((await read(source)).signing_method).toBe('online');
  });
});

describe('還沒選就送簽', () => {
  it.each([
    ['沒有本文', undefined],
    ['帶線上', { method: 'online' }],
    ['帶紙本', { method: 'paper' }],
  ])('%s：擋下並回選簽署方式，合約留在草稿，簽署方式仍是還沒選，內容不變', async (_, body) => {
    const id = await readyDraft();
    const before = await read(id);
    const res = await send(req('POST', body), ctx(id));
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ code: 'signing_method_required', error: '請先選簽署方式' });
    expect(await read(id)).toEqual(before);
    expect(before).toMatchObject({ status: 'draft', signing_method: null });
    expect(await signTaskCount()).toBe(0);
  });

  it('送簽前檢查和送簽一致：其他都齊全時只差選簽署方式', async () => {
    const id = await readyDraft();
    const { check } = await checkThenSend(id);
    expect(check).toMatchObject({ sendable: false, method: null });
    expect(check.reasons.map((r) => r.code)).toEqual(['signing_method_required']);
  });

  it('空白草稿：不列簽名框與交付日，也不列只屬於紙本的項目', async () => {
    const codes = (await checkSend(await createFromProperty())).reasons.map((r) => r.code);
    expect(codes[0]).toBe('signing_method_required');
    expect(codes).toContain('fields_missing');
    for (const code of ['signature_field_missing', 'review_not_delivered', 'paper_not_supported', 'paper_no_counterparty']) expect(codes).not.toContain(code);
  });
});

describe('選與改選', () => {
  it('還沒選時選線上：寫進資料庫，缺項立刻換成線上的，送簽成功', async () => {
    const id = await createFromProperty();
    await save(id, { signing_method: 'online' });
    expect((await read(id)).signing_method).toBe('online');
    expect((await checkSend(id)).reasons.map((r) => r.code)).toEqual(expect.arrayContaining(['fields_missing', 'review_not_delivered']));
    await save(id, { fields: READY_FIELDS, signature_fields: BOXES });
    await deliverDraft(id, DELIVERED_LONG_AGO);
    expect((await checkThenSend(id)).res.status).toBe(200);
  });

  it('線上放好簽名框並記錄交付日，改紙本再改回線上：欄位、簽名框與交付日都還在，直接能送簽', async () => {
    const id = await readyDraft();
    await save(id, { signing_method: 'online' });
    const online = await read(id);
    expect(online.review_delivered_on).toBe(DELIVERED_LONG_AGO);
    await save(id, { signing_method: 'paper' });
    const paper = await read(id);
    expect(paper.signing_method).toBe('paper');
    await save(id, { signing_method: 'online' });
    const back = await read(id);
    for (const c of [paper, back]) {
      expect(c.fields).toEqual(online.fields);
      expect(c.signature_fields).toEqual(online.signature_fields);
      expect(c.review_delivered_on).toBe(online.review_delivered_on);
    }
    expect(back.signing_method).toBe('online');
    expect((await checkThenSend(id)).res.status).toBe(200);
  });

  it('選過之後不能改回還沒選：400，維持原本的選擇', async () => {
    const id = await createFromProperty();
    await save(id, { signing_method: 'online' });
    expect((await PUT(req('PUT', { signing_method: null }), ctx(id))).status).toBe(400);
    expect((await read(id)).signing_method).toBe('online');
  });
});

describe('已經選過的草稿（含 migration 之前就存在的）', () => {
  it.each(['online', 'paper'] as const)('%s：照常續編，送簽不用帶簽署方式', async (method) => {
    // 模擬舊草稿：欄位原本就有值，不是從畫面選的。內容都改完才記交付日：記錄過再改內容，交付日不得早於改動日（#1312）
    const id = await createFromProperty();
    await save(id, { fields: READY_FIELDS, signature_fields: BOXES });
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query('UPDATE org.contracts SET signing_method = $2 WHERE id = $1', [id, method]));
    await save(id, { fields: { ...READY_FIELDS, rent: 22000 } });
    await deliverDraft(id, DELIVERED_LONG_AGO);
    expect(await read(id)).toMatchObject({ signing_method: method, fields: { rent: 22000 } });
    const { res, check } = await checkThenSend(id);
    expect(check).toMatchObject({ sendable: true, method });
    expect(res.status).toBe(200);
    // 線上送簽的回應不帶 method，紙本才帶
    expect((await json(res)).data.method).toBe(method === 'paper' ? 'paper' : undefined);
  });
});

// #1720 失敗卻留下一半 5：送簽時另外指定簽署方式，卻被送簽前檢查擋下。草稿選的簽署方式不得因此被改掉。
describe('送簽被擋下時，草稿的簽署方式不變（#1720）', () => {
  it('草稿選紙本，這一次指定線上，被審閱期擋下：草稿仍是紙本，沒有建立簽署任務', async () => {
    const id = await createFromProperty();
    // 沒有記錄交付日：線上送簽被審閱期擋下，紙本不受審閱期限制
    await save(id, { fields: READY_FIELDS, signature_fields: BOXES, signing_method: 'paper' });
    const res = await send(req('POST', { method: 'online' }), ctx(id));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(((await json(res)).reasons as Array<{ code: string }>).map((r) => r.code)).toEqual(['review_not_delivered']);
    expect((await read(id)).signing_method).toBe('paper');
    expect(await signTaskCount()).toBe(0);
  });

  it('送簽成功時，這一次指定的簽署方式寫進合約', async () => {
    const id = await readyDraft();
    await save(id, { signing_method: 'online' });
    const res = await send(req('POST', { method: 'paper' }), ctx(id));
    expect(res.status).toBe(200);
    expect((await read(id)).signing_method).toBe('paper');
  });
});
