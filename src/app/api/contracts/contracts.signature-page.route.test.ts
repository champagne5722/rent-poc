import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignatureField } from '@/lib/types';
import { GET as getOne, PUT } from './[id]/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';
import { moveBoxesToSignaturePage, signaturePageOf } from './signature-page-test-kit';

// 簽名框落在錯的頁（#1492）：先放簽名框、再改長內容，本文多一頁時框的頁碼仍有效，但已經不在簽名頁。
// 新範本線上簽署時，每個席位在簽名頁至少要有一個框，沒有時送簽前擋下。這裡用住宅租賃契約 v7；包租 v6 與轉租 v5 在 contracts.agreed-terms.route.test.ts。
// 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP）；測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定 v7（contracts/unopened-template.ts）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signature-page-')),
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

/** 除了租賃標的與當事人聯絡資料之外，v7 的每一項都填好。 */
const BASE = {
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
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  paymentTerms: FILLED_LEASE_PAYMENT_TERMS,
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
};
const READY = { ...BASE, ...FILLED_LEASE_PREMISES_FIELDS };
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
const save = async (id: string, body: Record<string, unknown>) => {
  const res = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
};
const stored = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;
const V6 = { ...BASE, leaseTerms: undefined, paymentTerms: undefined, conditionAnnex: undefined, tenantRepairAnnex: undefined };
const CODE = 'signature_page_field_missing';
const onPage = async (id: string) => (await checkSend(id)).reasons.filter((r) => r.code === CODE);

describe('線上簽署：每個席位在簽名頁至少一個簽名框', () => {
  it('框都不在簽名頁：每個席位一項，寫明是誰、簽名頁是第幾頁，送簽被擋下', async () => {
    const id = await create();
    await save(id, { fields: READY, signature_fields: BOXES, signing_method: 'online' });
    await deliverDraft(id);
    const page = (await signaturePageOf(id)) + 1;
    const { res, check } = await checkThenSend(id);
    expect(check.reasons.map(({ code, message }) => ({ code, message }))).toEqual([
      { code: CODE, message: `承租人在簽名頁（第 ${page} 頁）沒有簽名框，請在簽名頁放一個` },
      { code: CODE, message: `出租人在簽名頁（第 ${page} 頁）沒有簽名框，請在簽名頁放一個` },
    ]);
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe(CODE);
    // 不自動搬框
    expect((await stored(id)).signature_fields).toEqual(BOXES);
  });

  it('簽名頁有框、別的頁也多放一個：照舊允許，送簽成功', async () => {
    const id = await create();
    await save(id, { fields: READY, signature_fields: BOXES, signing_method: 'online' });
    const page = await moveBoxesToSignaturePage(id);
    await save(id, { signature_fields: [...BOXES.map((b) => ({ ...b, page })), { ...BOXES[0], id: 'extra', page: 0 }] });
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
  });

  it('只有一方不在簽名頁：只列那一方；完全沒有框的席位由原本的檢查列，不重複', async () => {
    const id = await create();
    await save(id, { fields: READY, signature_fields: BOXES, signing_method: 'online' });
    const page = await signaturePageOf(id);
    await save(id, { signature_fields: [{ ...BOXES[0], page }, BOXES[1]] });
    expect((await onPage(id)).map((r) => r.message)).toEqual([expect.stringMatching(/^承租人在簽名頁/)]);
    await save(id, { signature_fields: [BOXES[1]] });
    const reasons = (await checkSend(id)).reasons.filter((r) => r.code !== 'review_not_delivered');
    expect(reasons.map((r) => r.code)).toEqual(['signature_field_missing', CODE]);
    expect(reasons[0].message).toContain('出租人');
    expect(reasons[1].message).toContain('承租人');
  });

  it('放好框之後把內容改長、簽名頁往後移：擋下並寫新的頁碼', async () => {
    const id = await create();
    await save(id, { fields: READY, signature_fields: BOXES, signing_method: 'online' });
    const before = await moveBoxesToSignaturePage(id);
    expect(await onPage(id)).toEqual([]);
    await save(id, { fields: { extra: Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 項約定。`).join('\n') } });
    const after = await signaturePageOf(id);
    expect(after).toBeGreaterThan(before);
    expect((await onPage(id)).map((r) => r.message)).toEqual([expect.stringContaining(`（第 ${after + 1} 頁）`), expect.stringContaining(`（第 ${after + 1} 頁）`)]);
  });

  it('紙本不用簽名框，不擋；v6 照舊不檢查', async () => {
    const paper = await create();
    await save(paper, { fields: READY, signature_fields: BOXES, signing_method: 'paper' });
    expect(await onPage(paper)).toEqual([]);
    const v6 = await create(6);
    await save(v6, { fields: V6, signature_fields: BOXES, signing_method: 'online' });
    expect(await onPage(v6)).toEqual([]);
  });
});
