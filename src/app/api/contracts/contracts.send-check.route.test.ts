import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { createPropertyAt, createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignatureField } from '@/lib/types';
import { GET as getOne, PUT } from './[id]/route';
import { GET as sendCheck } from './[id]/send-check/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 送簽前檢查 API（#1116）：GET /api/contracts/[id]/send-check。
// 唯讀、列出全部擋下的原因（不在第一項就停），判斷與送簽 API 同一份：
// 檢查說可以送簽時送簽成功；檢查列出原因時送簽被擋，送簽回的原因在清單裡。
// 各種擋下條件與送簽的一致，另見各送簽 route 測試改用 checkThenSend 的案例，與 lib/contracts/send-check.test.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-send-check-')),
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

const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};
const SIGNATURE_FIELDS: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 草稿先在已核對的物件上建立；指定 movedTo 時再把物件改掉（模擬物件之後才失效），和 contracts.gate-send 相同的做法。 */
async function draft(fields: Record<string, unknown> = READY_FIELDS, movedTo?: string): Promise<string> {
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' }) }));
  const id = (await json(created)).data.id as string;
  const saved = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }), ctx(id));
  expect(saved.status).toBe(200);
  if (movedTo) await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query('UPDATE org.contracts SET property_id = $2 WHERE id = $1', [id, movedTo]));
  return id;
}

const codesOf = (check: { reasons: { code: string }[] }) => check.reasons.map((r) => r.code);
const contractOf = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;

describe('GET /api/contracts/[id]/send-check', () => {
  it('欄位齊全、已交付滿三日、物件已核對：可以送簽，送簽真的成功', async () => {
    const id = await draft();
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check).toMatchObject({ sendable: true, method: 'online', reasons: [] });
    expect(res.status).toBe(200);
    expect((await contractOf(id)).status).toBe('awaiting_tenant');
  });

  it('列出全部原因，不在第一項就停：缺欄位、沒交付、物件沒核對一起列出，送簽擋下的原因在清單裡', async () => {
    const partial = Object.fromEntries(Object.entries(READY_FIELDS).filter(([key]) => key !== 'rent' && key !== 'tenantName'));
    const id = await draft(partial, await createPropertyAt(kit, 'unsubmitted'));
    const { res, check } = await checkThenSend(id);
    expect(check.sendable).toBe(false);
    expect(codesOf(check)).toEqual(expect.arrayContaining(['fields_missing', 'property_not_verified', 'review_not_delivered']));
    // 缺欄位一個欄位一項，帶欄位名稱
    const fields = check.reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);
    expect(fields).toEqual(expect.arrayContaining(['承租人姓名', '租金']));
    // 送簽回第一個擋下：欄位
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('fields_missing');
  });

  it('每項原因都有代碼與說明文字', async () => {
    const id = await draft({});
    const check = await checkSend(id);
    expect(check.reasons.length).toBeGreaterThan(0);
    for (const r of check.reasons) {
      expect(r.code).toMatch(/^[a-z_]+$/);
      expect(r.message.length).toBeGreaterThan(0);
    }
  });

  it('唯讀：檢查不改合約的內容、狀態與交付日', async () => {
    const id = await draft();
    await deliverDraft(id);
    const before = await contractOf(id);
    await checkSend(id);
    await checkSend(id, 'paper');
    expect(await contractOf(id)).toEqual(before);
  });

  it('已送簽：原因是 not_draft，送簽回 409 與同一個代碼', async () => {
    const id = await draft();
    await deliverDraft(id);
    expect((await checkThenSend(id)).res.status).toBe(200);
    const { res, check } = await checkThenSend(id);
    expect(check).toMatchObject({ sendable: false, reasons: [{ code: 'not_draft' }] });
    expect(res.status).toBe(409);
  });

  it('紙本不受審閱期的閘門管：沒交付時線上有原因、紙本沒有，和送簽一致', async () => {
    const id = await draft();
    expect(codesOf(await checkSend(id, 'online'))).toEqual(['review_not_delivered']);
    const { res, check } = await checkThenSend(id, 'paper');
    expect(check).toMatchObject({ sendable: true, method: 'paper', reasons: [] });
    expect(res.status).toBe(200);
  });

  it('沒帶 method 時用草稿記下的簽署方式', async () => {
    const id = await draft();
    expect((await checkSend(id)).method).toBe('online');
  });

  it('不認得的簽署方式回 400', async () => {
    const id = await draft();
    const res = await sendCheck(new NextRequest(`http://localhost/api/contracts/${id}/send-check?method=fax`), ctx(id));
    expect(res.status).toBe(400);
  });

  it('別的組織的合約與不存在的合約：讀不到', async () => {
    const id = await draft();
    actAs(kit.orgB);
    const other = await sendCheck(new NextRequest('http://localhost/api/contracts/x/send-check'), ctx(id));
    expect(other.status).toBeGreaterThanOrEqual(403);
    expect(other.status).toBeLessThan(405);
    actAs(kit.orgA);
    const missing = await sendCheck(new NextRequest('http://localhost/api/contracts/x/send-check'), ctx('01ARZ3NDEKTSV4RRFFQ69G5FAV'));
    expect(missing.status).toBe(404);
  });

  // #1521 修正輪：存檔不擋原樣送回的舊框，所以送簽前要列出並擋下落在不存在的頁、或簽署人不是這份合約席位的框
  describe('存著的舊框', () => {
    const storeFields = (id: string, fields: unknown[]) =>
      withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query('UPDATE org.contracts SET signature_fields = $2::jsonb WHERE id = $1', [id, JSON.stringify(fields)]));

    it('頁碼已失效的舊框：送簽前檢查列出是哪一頁、哪一位簽署人的框，送簽被擋下', async () => {
      const id = await draft();
      await deliverDraft(id);
      await storeFields(id, [...SIGNATURE_FIELDS, { id: 'stale', signer: 'party_b', page: 99, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }]);
      const { res, check } = await checkThenSend(id);
      expect(check.sendable).toBe(false);
      expect(check.reasons.filter((r) => r.code.startsWith('signature_field_'))).toEqual([
        { code: 'signature_field_off_page', message: expect.stringMatching(/^承租人的簽名框在第 100 頁，合約只有 \d+ 頁，請刪除或重新放置這個簽名框$/) },
      ]);
      expect((await json(res)).code).toBe('signature_field_off_page');
    });

    it('簽署人不是這份合約席位的舊框：列出並擋下送簽；紙本不用簽名框，不擋', async () => {
      const id = await draft();
      await deliverDraft(id);
      await storeFields(id, [...SIGNATURE_FIELDS, { id: 'orphan', signer: 'practitioner', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }]);
      const { check } = await checkThenSend(id);
      expect(check.reasons).toEqual([{ code: 'signature_field_unknown_seat', message: '第 1 頁執業人員的簽名框不是這份合約的簽署席位，請刪除或重新放置這個簽名框' }]);
      expect((await checkSend(id, 'paper')).reasons.map((r) => r.code)).not.toContain('signature_field_unknown_seat');
    });

    // #1536：編輯器列出這兩種框，使用者按下刪除後存檔
    it('刪除不在任何頁上與不是這份合約席位的框並存檔：送簽前檢查不再擋，送簽成功', async () => {
      const id = await draft();
      await deliverDraft(id);
      await storeFields(id, [...SIGNATURE_FIELDS, { id: 'stale', signer: 'party_b', page: 99, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, { id: 'orphan', signer: 'practitioner', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }]);
      expect(codesOf(await checkSend(id))).toEqual(['signature_field_off_page', 'signature_field_unknown_seat']);
      const saved = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ signature_fields: SIGNATURE_FIELDS }) }), ctx(id));
      expect(saved.status).toBe(200);
      const { res, check } = await checkThenSend(id);
      expect(check).toMatchObject({ sendable: true, reasons: [] });
      expect(res.status).toBe(200);
    });
  });
});
