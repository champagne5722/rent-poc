import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber, ReviewPeriodRefusal } from '@/lib/contract-signing';
import { settleContentChangeBy } from '@/lib/contracts/review-delivery-test-kit';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { taipeiDateOf } from '@/lib/review-period';
import { GET as getOne, PUT } from './[id]/route';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { POST as copy } from './[id]/copy/route';
import { POST as deliver } from './[id]/review-delivery/route';
import { POST as send } from './[id]/send/route';
import { POST as voidContract } from './[id]/void/route';
import { POST as createProperty } from '../properties/route';
import { POST as create } from './route';
import { checkThenSend } from './send-check-test-kit';

// 審閱期（MIL-242 資料段）：業者記錄交付契約全文的日期，滿三個曆日才能線上送簽。
// 閘門：送簽前的檢查（prepareContractSend，預覽共用）與合約訂閱者的 beforeSend（最後防線）。
// 邊界用假時鐘：只假冒 Date，不動計時器，PGlite 照常運作。資料庫自己的 now() 不受影響，所以交付日一律用「現在的台北日期」。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-review-')),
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
afterEach(() => {
  vi.useRealTimers();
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

/** 欄位齊全、簽名框設好、還沒交付的租賃草稿。 */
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
  expect((await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id))).status).toBe(200);
  return id;
}

// 交付日不得早於內容最後改動日（#1312）。草稿的內容是剛才用真實時間改的，要記「過去」的交付日，
// 先讓內容的最後改動發生在那一天（種子的身分撥時鐘，見 review-delivery-test-kit）。「早於改動日被擋」的測試在 contracts.review-content-change.route.test.ts
const deliverOn = async (id: string, deliveredOn: unknown, extra: Record<string, unknown> = {}) => {
  if (typeof deliveredOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(deliveredOn) && deliveredOn <= taipeiDateOf(new Date())) await settleContentChangeBy(kit.orgA, id, deliveredOn);
  return deliver(req('POST', { delivered_on: deliveredOn, ...extra }), ctx(id));
};
const contractOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data;
const reasonCodes = (body: Record<string, any>) => (body.reasons as Array<{ code: string }>).map((r) => r.code); // eslint-disable-line @typescript-eslint/no-explicit-any
const previewCodes = async (id: string) => (await json(await getPractitioners(req('GET'), ctx(id)))).data.evaluation.reasons.map((r: { code: string }) => r.code);
const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
// 組織的列有 RLS，要用組織身分讀，不能用 app_owner
const rowOf = (id: string) =>
  asA(
    async (tx) =>
      (
        await tx.query<{ on: string | null; at: Date | null; by: string | null }>(
          `SELECT to_char(review_delivered_on, 'YYYY-MM-DD') AS "on", review_delivered_at AS at, review_delivered_by_party_id AS by FROM org.contracts WHERE id = $1`,
          [id],
        )
      ).rows[0],
  );

/** 現在的台北日期加減幾天（YYYY-MM-DD）。 */
const taipeiToday = () => taipeiDateOf(new Date());
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

describe('POST /api/contracts/[id]/review-delivery：記錄交付日', () => {
  it('記錄今天的日期：回交付日、伺服端記的填寫時間與可簽日（交付日加 4 日）', async () => {
    const id = await readyDraft();
    const today = taipeiToday();
    const before = Date.now();
    const res = await deliverOn(id, today);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toEqual({ id, review_delivered_on: today, review_delivered_at: expect.any(String), review_signable_on: addDays(today, 4) });
    // 填寫的時間是資料庫現在的時間
    expect(Math.abs(Date.parse(data.review_delivered_at) - before)).toBeLessThan(60_000);
    const stored = await contractOf(id);
    expect(stored).toMatchObject({ review_delivered_on: today, review_delivered_at: data.review_delivered_at });
    expect(await rowOf(id)).toMatchObject({ on: today, by: TEST_PARTY_ID });
  });

  it('使用者傳的時間與其他欄位一律丟掉：填寫時間是伺服端的', async () => {
    const id = await readyDraft();
    const res = await deliverOn(id, taipeiToday(), {
      delivered_at: '2000-01-01T00:00:00Z',
      review_delivered_at: '2000-01-01T00:00:00Z',
      review_delivered_by_party_id: newUlid(),
      status: 'completed',
    });
    expect(res.status).toBe(200);
    const row = await rowOf(id);
    expect(row.at!.getUTCFullYear()).toBeGreaterThanOrEqual(2026);
    expect(row.by).toBe(TEST_PARTY_ID);
    expect((await contractOf(id)).status).toBe('draft');
  });

  it('過去的日期可以，明天不行，格式不對不行：400 與固定的碼', async () => {
    const id = await readyDraft();
    expect((await deliverOn(id, '2026-01-01')).status).toBe(200);
    for (const bad of [addDays(taipeiToday(), 1), '2999-01-01', '2026-02-30', '2026/11/29', '', null, 20261129, undefined]) {
      const res = await deliverOn(id, bad);
      expect(res.status, String(bad)).toBe(400);
      expect((await json(res)).code).toBe('review_delivery_date_invalid');
    }
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
    expect((await deliver(req('POST', ['x']), ctx(id))).status).toBe(400);
  });

  it('同一天再填一次是空操作：填寫的時間不變', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    const first = await rowOf(id);
    await deliverOn(id, '2026-01-01');
    expect((await rowOf(id)).at).toEqual(first.at);
  });

  it('改成另一天：重記填寫的時間', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    const first = await rowOf(id);
    await new Promise((r) => setTimeout(r, 15));
    await deliverOn(id, '2026-01-02');
    const second = await rowOf(id);
    expect(second.on).toBe('2026-01-02');
    expect(second.at!.getTime()).toBeGreaterThan(first.at!.getTime());
  });

  it('只有草稿能記錄：送簽之後 409，交付日凍結', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
    const res = await deliverOn(id, '2026-01-02');
    expect(res.status).toBe(409);
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
  });

  it('別的組織、不存在、格式錯誤的 ID 回同一個 404', async () => {
    const id = await readyDraft();
    const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
    actAs(kit.orgB);
    const expected = { status: 404, body: JSON.stringify({ error: '合約不存在' }) };
    for (const bad of [id, newUlid(), 'abc']) expect(await snap(await deliverOn(bad, '2026-01-01'))).toEqual(expected);
    actAs(kit.orgA);
    expect((await contractOf(id)).review_delivered_on).toBeNull();
  });
});

describe('審閱期閘門：線上送簽', () => {
  it('沒有交付日：預覽與送簽都列出 review_not_delivered，合約維持草稿', async () => {
    const id = await readyDraft();
    expect(await previewCodes(id)).toEqual(['review_not_delivered']);
    // 送簽前檢查 API 與送簽一致（#1116）
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(reasonCodes(body)).toEqual(['review_not_delivered']);
    expect(body.error).toContain('請先記錄交付契約全文的日期');
    expect((await contractOf(id)).status).toBe('draft');
  });

  it('預覽與送簽的原因逐位元相同', async () => {
    const id = await readyDraft();
    await deliverOn(id, taipeiToday());
    const preview = (await json(await getPractitioners(req('GET'), ctx(id)))).data.evaluation;
    const sent = await json(await send(req('POST'), ctx(id)));
    expect(JSON.stringify(sent.reasons)).toBe(JSON.stringify(preview.reasons));
  });

  it('邊界（假時鐘）：交付日當天、第 3 日 23:59:59 被擋下，第 4 日 0 點放行', async () => {
    const id = await readyDraft();
    const today = taipeiToday();
    await deliverOn(id, today);
    const at = (date: string, time: string) => new Date(`${date}T${time}+08:00`);

    vi.useFakeTimers({ toFake: ['Date'] });
    for (const [label, when] of [
      ['交付日當天 0 點', at(today, '00:00:00')],
      ['交付日當天 23:59:59', at(today, '23:59:59')],
      ['第 1 日', at(addDays(today, 1), '12:00:00')],
      ['第 3 日 23:59:59', at(addDays(today, 3), '23:59:59')],
    ] as const) {
      vi.setSystemTime(when);
      const res = await send(req('POST'), ctx(id));
      expect(res.status, label).toBe(400);
      const body = await json(res);
      expect(reasonCodes(body), label).toEqual(['review_period_open']);
      expect(body.error, label).toContain(addDays(today, 4));
      expect(await previewCodes(id), label).toEqual(['review_period_open']);
      expect((await contractOf(id)).status, label).toBe('draft');
    }

    vi.setSystemTime(at(addDays(today, 4), '00:00:00'));
    expect(await previewCodes(id)).toEqual([]);
    const ok = await send(req('POST'), ctx(id));
    expect({ status: ok.status, body: ok.status === 200 ? null : await ok.json() }).toEqual({ status: 200, body: null });
    expect((await contractOf(id)).status).toBe('awaiting_tenant');
  });

  it('草稿的契約內容改動後交付日清空：要重新交付，不能直接送簽；只改簽名框不清空', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
    // 內容沒變的存檔不清
    expect((await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id))).status).toBe(200);
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
    // 改欄位
    expect((await PUT(req('PUT', { fields: { ...READY_FIELDS, endDate: '2027-09-30' } }), ctx(id))).status).toBe(200);
    expect(await contractOf(id)).toMatchObject({ review_delivered_on: null, review_delivered_at: null });
    expect(await rowOf(id)).toEqual({ on: null, at: null, by: null });
    const blocked = await send(req('POST'), ctx(id));
    expect(reasonCodes(await json(blocked))).toEqual(['review_not_delivered']);
    // 重新交付之後，只改簽名框不清空（#1071：簽名框的位置不是契約條款內容）
    await deliverOn(id, '2026-01-01');
    expect((await PUT(req('PUT', { signature_fields: [...SIGNATURE_FIELDS, { id: 'f3', signer: 'party_a', page: 0, x: 0.3, y: 0.5, w: 0.1, h: 0.05 }] }), ctx(id))).status).toBe(200);
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
    expect(await rowOf(id)).toMatchObject({ on: '2026-01-01', at: expect.anything(), by: expect.anything() });
  });

  it('草稿存檔時 fields 裡帶交付日的鍵：丟掉，也不會讓送簽通過', async () => {
    const id = await readyDraft();
    const res = await PUT(
      req('PUT', { fields: { ...READY_FIELDS, reviewDeliveredOn: '2026-01-01', review_delivered_on: '2026-01-01', reviewDeliveredAt: '2026-01-01T00:00:00Z' } }),
      ctx(id),
    );
    expect(res.status).toBe(200);
    const stored = await contractOf(id);
    expect(stored.fields).not.toHaveProperty('reviewDeliveredOn');
    expect(stored.fields).not.toHaveProperty('review_delivered_on');
    expect(stored.fields).not.toHaveProperty('reviewDeliveredAt');
    expect(stored.review_delivered_on).toBeNull();
    expect(reasonCodes(await json(await send(req('POST'), ctx(id))))).toEqual(['review_not_delivered']);
  });

  it('撤回後複製的新草稿沒有交付日，要重新交付；舊的合約保留原本的交付日', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
    expect((await voidContract(req('POST', { reason: '測試撤回' }), ctx(id))).status).toBe(200);
    const copied = await json(await copy(req('POST'), ctx(id)));
    const newId = copied.data.id as string;
    expect(newId).not.toBe(id);
    expect(await contractOf(newId)).toMatchObject({ status: 'draft', review_delivered_on: null, review_delivered_at: null });
    expect(await rowOf(newId)).toEqual({ on: null, at: null, by: null });
    expect((await contractOf(id)).review_delivered_on).toBe('2026-01-01');
    // 新草稿也沒有帶簽署方式，選了線上才列審閱期（#1137）
    expect((await json(await send(req('POST'), ctx(newId)))).code).toBe('signing_method_required');
    expect((await PUT(req('PUT', { signing_method: 'online' }), ctx(newId))).status).toBe(200);
    expect(reasonCodes(await json(await send(req('POST'), ctx(newId))))).toEqual(['review_not_delivered']);
  });

  it('合約訂閱者的 beforeSend 是最後防線：沒有交付日回審閱期的拒絕與固定的碼，其他路徑也一樣', async () => {
    const id = await readyDraft();
    const subject = { type: 'contract', id } as const;
    const today = taipeiToday();
    const guard = (now: Date) => {
      const subscriber = createContractSubscriber({ now: () => now });
      return asA((tx) => subscriber.beforeSend!(tx, subject));
    };
    await expect(guard(new Date())).rejects.toMatchObject({ status: 409, code: 'review_not_delivered', signableOn: null });
    await expect(guard(new Date())).rejects.toBeInstanceOf(ReviewPeriodRefusal);

    await deliverOn(id, today);
    await expect(guard(new Date(`${addDays(today, 3)}T23:59:59+08:00`))).rejects.toMatchObject({
      status: 409,
      code: 'review_period_open',
      signableOn: addDays(today, 4),
    });
    await expect(guard(new Date(`${addDays(today, 4)}T00:00:00+08:00`))).resolves.toBeUndefined();
  });

  it('紙本只警示，不擋（MIL-207）：紙本的送出不經閘門，線上與沒指定方式的送簽仍然擋', async () => {
    const id = await readyDraft();
    const subject = { type: 'contract', id } as const;
    const subscriber = createContractSubscriber({ now: () => new Date() });
    // 沒有交付日
    await expect(asA((tx) => subscriber.beforeSend!(tx, subject, { method: 'paper' }))).resolves.toBeUndefined();
    await expect(asA((tx) => subscriber.beforeSend!(tx, subject, { method: 'online' }))).rejects.toMatchObject({ code: 'review_not_delivered' });
    await expect(asA((tx) => subscriber.beforeSend!(tx, subject))).rejects.toMatchObject({ code: 'review_not_delivered' });
    // 交付日當天（審閱期未滿）
    await deliverOn(id, taipeiToday());
    await expect(asA((tx) => subscriber.beforeSend!(tx, subject, { method: 'paper' }))).resolves.toBeUndefined();
    await expect(asA((tx) => subscriber.beforeSend!(tx, subject, { method: 'online' }))).rejects.toMatchObject({ code: 'review_period_open' });
    // 線上的 route 仍然擋（送簽預覽與送簽的原因清單）
    expect((await send(req('POST'), ctx(id))).status).toBe(400);
  });
});

describe('資料庫守住交付日：沒有任何路徑能放棄或縮短審閱期', () => {
  const setOn = (id: string, value: string | null, partyId: string | null = TEST_PARTY_ID) =>
    withTx({ kind: 'org', orgId: kit.orgA, ...(partyId ? { partyId } : {}) }, (tx) =>
      tx.query(`UPDATE org.contracts SET review_delivered_on = $2::date WHERE id = $1`, [id, value]),
    );

  it('離開草稿之後不得改：直接 UPDATE 被擋下（42501）', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
    await expect(setOn(id, '2026-01-02')).rejects.toMatchObject({ code: '42501' });
    await expect(setOn(id, null)).rejects.toMatchObject({ code: '42501' });
    expect((await rowOf(id)).on).toBe('2026-01-01');
  });

  it('不得晚於台北日期的今天：直接 UPDATE 被擋下（23514）', async () => {
    const id = await readyDraft();
    await expect(setOn(id, '2999-01-01')).rejects.toMatchObject({ code: '23514' });
    expect((await rowOf(id)).on).toBeNull();
  });

  it('填寫的時間與人不能被改：只改這兩欄的 UPDATE 被忽略，同時改日期時以資料庫為準', async () => {
    const id = await readyDraft();
    await deliverOn(id, '2026-01-01');
    const first = await rowOf(id);
    await asA((tx) =>
      tx.query(`UPDATE org.contracts SET review_delivered_at = '2000-01-01T00:00:00Z', review_delivered_by_party_id = NULL WHERE id = $1`, [id]),
    );
    expect(await rowOf(id)).toEqual(first);
    await asA((tx) =>
      tx.query(`UPDATE org.contracts SET review_delivered_on = '2026-01-03', review_delivered_at = '2000-01-01T00:00:00Z' WHERE id = $1`, [id]),
    );
    const after = await rowOf(id);
    expect(after.on).toBe('2026-01-03');
    expect(after.at!.getUTCFullYear()).toBeGreaterThanOrEqual(2026);
    expect(after.by).toBe(TEST_PARTY_ID);
  });

  it('沒有請求的使用者（app.party_id）時不能記錄', async () => {
    const id = await readyDraft();
    await expect(setOn(id, '2026-01-01', null)).rejects.toMatchObject({ code: '42501' });
  });

  it('新增的列沒有交付日：就算 INSERT 帶了值也被清掉', async () => {
    const id = newUlid();
    await asA((tx) =>
      tx.query(
        `INSERT INTO org.contracts (id, org_id, review_delivered_on, review_delivered_at) VALUES ($1, current_setting('app.org_id', true), '2026-01-01', now())`,
        [id],
      ),
    );
    expect(await rowOf(id)).toEqual({ on: null, at: null, by: null });
  });
});
