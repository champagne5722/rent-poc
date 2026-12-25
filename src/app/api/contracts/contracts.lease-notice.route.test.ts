import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { LEASE_NOTICE_TERM_LABELS as L } from '@/lib/lease-notice/terms';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS as P } from '@/lib/lease-payment-terms/terms';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignatureField } from '@/lib/types';
import { GET as getOne, PUT } from './[id]/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkSend, checkThenSend, sendCodesOf } from './send-check-test-kit';

// 住宅租賃契約 v7 給新簽約頁用的介面（#1335）：建立、讀、存草稿、送簽前檢查與送簽。都是既有的 route，這裡鎖住 v7 的行為。
// 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP）；測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定 v7（contracts/unopened-template.ts）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-notice-')),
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
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const READY = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
  deposit: 42000,
  // v7 的草稿不預填每月繳款日（#1336）
  payDay: 5,
  // 租賃標的與當事人聯絡資料也填好（#1337），這個檔只看雙方約定事項與押金、租期
  ...FILLED_LEASE_PREMISES_FIELDS,
};
/** 附件一與附件三填好（#1338）。這個檔只看雙方約定事項與押金、租期，附件的檢查在 contracts.lease-annexes.route.test.ts。 */
const ANNEXES = { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX };
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

async function create(templateVersion: 6 | 7 = 7): Promise<string> {
  // 還沒開放的 v7 用環境變數指定（contracts/unopened-template.ts，#1492）；v6 是新草稿目前綁的版本
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', templateVersion === 7 ? 'lease:7' : '');
  const res = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
}
const put = (id: string, fields: Record<string, unknown>) =>
  PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: BOXES, signing_method: 'online' }) }), ctx(id));
const read = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;

describe('新草稿與 v7 的指定', () => {
  it('POST /api/contracts 建的租賃草稿綁 v6，送簽前檢查沒有雙方約定事項', async () => {
    const id = await create(6);
    expect((await read(id)).fields.templateVersion).toBe(6);
    expect((await put(id, READY)).status).toBe(200);
    await deliverDraft(id);
    const check = await checkSend(id);
    expect(check.reasons.map((r) => r.field)).not.toContain(L.notarization);
    expect(check.sendable).toBe(true);
  });

  it('指定 v7 建立的草稿：讀回是 v7，送簽前檢查逐項列出沒選的雙方約定事項', async () => {
    const id = await create();
    expect((await put(id, { ...READY, ...ANNEXES })).status).toBe(200);
    expect((await read(id)).fields.templateVersion).toBe(7);
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.sendable).toBe(false);
    const missing = check.reasons.filter((r) => r.code === 'fields_missing');
    // 第四、六、七點的租金支付與費用（#1336）排在前面，照公告的點次
    const payment = [P.rentPayment, P.managementFee, P.waterFee, P.electricityFee, P.gasFee, P.internetFee];
    expect(missing).toEqual([
      ...payment.map((f) => ({ code: 'fields_missing', field: f, message: `${f}還沒填` })),
      { code: 'fields_missing', field: L.restoreOnReturn, message: `${L.restoreOnReturn}還沒填` },
      { code: 'fields_missing', field: L.earlyTermination, message: `${L.earlyTermination}還沒填` },
      { code: 'fields_missing', field: L.electronicNotice, message: `${L.electronicNotice}還沒填` },
      { code: 'fields_missing', field: L.notarization, message: `${L.notarization}還沒填` },
    ]);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(sendCodesOf(body)).toEqual(['fields_missing']);
    expect(body.error).toBe(`請先完成欄位：${[...payment, L.restoreOnReturn, L.earlyTermination, L.electronicNotice, L.notarization].join('、')}`);
  });
});

describe('存草稿收雙方約定事項', () => {
  it('選好的值存得進去，讀回相同；全部選好、交付滿三日後送簽成功', async () => {
    const id = await create();
    expect((await put(id, { ...READY, ...ANNEXES, leaseTerms: FILLED_LEASE_NOTICE_TERMS, paymentTerms: FILLED_LEASE_PAYMENT_TERMS })).status).toBe(200);
    expect((await read(id)).fields.leaseTerms).toEqual(FILLED_LEASE_NOTICE_TERMS);
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
  });

  it('選了之後還要補的內容，列成下一層的缺漏', async () => {
    const id = await create();
    await put(id, { ...READY, ...ANNEXES, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, restoreOnReturn: 'other', electronicNoticeWays: [], notarization: 'agreed' }, paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, notarizationFee: 2000, notarizationFeePayer: 'split' } });
    await deliverDraft(id);
    const fields = (await checkSend(id)).reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);
    expect(fields).toEqual([L.restoreOtherNote, L.electronicNoticeWays, L.enforcement]);
  });

  it('形狀不對時回 400 與說明，草稿不變', async () => {
    const id = await create();
    await put(id, READY);
    const bad = await put(id, { leaseTerms: { restoreOnReturn: 'burn' } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe(`${L.restoreOnReturn}的選項有誤`);
    const unknown = await put(id, { leaseTerms: { constructor: 'x' } });
    expect(unknown.status).toBe(400);
    expect((await json(unknown)).error).toBe('雙方約定事項有不認得的欄位');
    expect((await read(id)).fields.leaseTerms).toBeUndefined();
  });
});

describe('押金與租期的限制（不分範本版本）', () => {
  it('新草稿（v6）押金超過二個月、租期少於三十日：檢查列出，送簽擋下', async () => {
    const id = await create(6);
    await put(id, { ...READY, deposit: 63000, startDate: '2026-09-01', endDate: '2026-09-20' });
    expect((await read(id)).fields.templateVersion).toBe(6);
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field)).toEqual(['租期（不得少於三十日）', '押金（最高不得超過二個月租金）']);
    expect(res.status).toBe(400);
  });

  it('押金超過二個月、租期少於三十日：檢查列出，送簽擋下', async () => {
    const id = await create();
    await put(id, { ...READY, ...ANNEXES, leaseTerms: FILLED_LEASE_NOTICE_TERMS, paymentTerms: FILLED_LEASE_PAYMENT_TERMS, deposit: 63000, startDate: '2026-09-01', endDate: '2026-09-20' });
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field)).toEqual(['租期（不得少於三十日）', '押金（最高不得超過二個月租金）']);
    expect(res.status).toBe(400);
  });
});
