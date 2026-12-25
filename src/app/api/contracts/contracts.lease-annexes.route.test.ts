import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { SignatureField } from '@/lib/types';
import { GET as getConditionAnnex } from './[id]/condition-annex/route';
import { GET as getPdf } from './[id]/pdf/route';
import { GET as getOne, PUT } from './[id]/route';
import { GET as getTenantRepairAnnex } from './[id]/tenant-repair-annex/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 住宅租賃契約書範本 v7 的附件一與附件三給前端的介面（#1338）。接縫是 route：GET .../condition-annex、GET .../tenant-repair-annex、
// 存草稿的 PUT /api/contracts/[id]、送簽前檢查與送簽、PDF 預覽。連線是 PGlite 的 app_rw，RLS 生效。
// 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP）；測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定 v7（contracts/unopened-template.ts）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-annexes-')),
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
const get = (id: string) => new NextRequest(`http://localhost/api/contracts/${id}`);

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
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  // 租賃標的與當事人聯絡資料也填好（#1337），這個檔只看附件
  ...FILLED_LEASE_PREMISES_FIELDS,
};
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

async function create(templateVersion: 6 | 7 = 7): Promise<string> {
  // 還沒開放的 v7 用環境變數指定（contracts/unopened-template.ts，#1492）；v6 是新草稿目前綁的版本
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', templateVersion === 7 ? 'lease:7' : '');
  const res = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const id = (await json(res)).data.id as string;
  if (templateVersion === 7) expect((await put(id, READY)).status).toBe(200);
  return id;
}
const put = (id: string, fields: Record<string, unknown>) =>
  PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: BOXES, signing_method: 'online' }) }), ctx(id));
const stored = async (id: string) => (await json(await getOne(get(id), ctx(id)))).data.fields;
const missingOf = async (id: string) => (await checkSend(id, 'online')).reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);

describe('GET /api/contracts/[id]/condition-annex（住宅租賃 v7）', () => {
  it('住宅租賃公告的 12 項、出租人與承租人兩方；第 3 項多「有無停車位」，第 12 項由設備表產生（唯讀）', async () => {
    const id = await create();
    const res = await getConditionAnnex(get(id), ctx(id));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toMatchObject({ variant: 'lease', version: 1, title: '附件一　租賃標的現況確認書', signers: ['出租人', '承租人'], editable: true });
    expect(data.items.map((i: { no: number }) => i.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(data.items[2].gate).toEqual({ key: 'parking', label: '有無停車位', yes: '有停車位', no: '無停車位', noneText: '無。' });
    expect(data.items[11].readonly).toBe(true);
    expect(data.items[0].readonly).toBe(false);
    expect(data.items[8].tokens).toContainEqual({ type: 'choice', key: 'waterHandling', value: 'tenant', label: '由承租人修繕。', single: true });
    expect(data.issues).toContainEqual({ code: 'condition_annex.item9.water', item: 9, message: '現況確認書第 9 項請選供水及排水是否正常' });
  });

  it('v6 的租賃合約沒有附件一：404 no_condition_annex', async () => {
    const id = await create(6);
    const res = await getConditionAnnex(get(id), ctx(id));
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: '這份合約沒有附件一', code: 'no_condition_annex' });
  });
});

describe('GET /api/contracts/[id]/tenant-repair-annex', () => {
  it('v7：定義、空白的內容、給承租人看的說明；沒有任何一列時只差修繕聯絡方式', async () => {
    const id = await create();
    const res = await getTenantRepairAnnex(get(id), ctx(id));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toMatchObject({
      version: 1,
      title: '附件三　承租人負責修繕項目及範圍確認書',
      scheduleTitle: '承租人負責修繕項目及範圍明細表',
      clauseRef: '第十一條第三項',
      basicDataClause: '第二十三條',
      signers: ['出租人', '承租人'],
      columns: ['租賃住宅範圍', '設備或設施項目', '數量', '備註'],
      rows: [],
      editable: true,
    });
    expect(data.explanation).toContain('沒有列出的項目，由出租人負責修繕');
    expect(data.zones.map((z: { label: string }) => z.label)).toEqual(['室外', '客餐廳及臥室', '廚房及衛浴設備', '其他']);
    expect(data.contacts.map((c: { value: string }) => c.value)).toEqual(['lessor_basic', 'rental_manager', 'other']);
    expect(data.issues).toEqual([{ code: 'repair_annex.contact', row: null, movableId: null, message: '附件三請選修繕聯絡方式' }]);
  });

  it('v6 的租賃合約沒有附件三：404 no_tenant_repair_annex；不存在的合約：404', async () => {
    const id = await create(6);
    const res = await getTenantRepairAnnex(get(id), ctx(id));
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: '這份合約沒有附件三', code: 'no_tenant_repair_annex' });
    expect((await getTenantRepairAnnex(get('x'), ctx(newUlid()))).status).toBe(404);
  });
});

describe('別的組織讀取', () => {
  it('兩支 GET 由另一個組織的身分讀取：和不存在的合約同一個 404，不洩漏附件內容', async () => {
    const id = await create();
    const mine = await Promise.all([getConditionAnnex(get(id), ctx(id)), getTenantRepairAnnex(get(id), ctx(id))]);
    expect(mine.map((r) => r.status)).toEqual([200, 200]);
    actAs(kit.orgB);
    for (const [name, read] of [['condition-annex', getConditionAnnex], ['tenant-repair-annex', getTenantRepairAnnex]] as const) {
      const other = await read(get(id), ctx(id));
      const missing = await read(get(id), ctx(newUlid()));
      expect(other.status, name).toBe(404);
      expect(await json(other), name).toEqual(await json(missing));
    }
  });
});

describe('存兩份附件', () => {
  it('PUT 存附件三：200 並寫進合約，GET 讀回列與缺漏；形狀不對：400 與說明，內容不變', async () => {
    const id = await create();
    const annex = { ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '2026-08-20', rows: [{ zone: 'kitchen_bath', item: '水龍頭', quantity: '2', note: '' }] };
    expect((await put(id, { tenantRepairAnnex: annex })).status).toBe(200);
    expect((await stored(id)).tenantRepairAnnex).toEqual(annex);
    const data = (await json(await getTenantRepairAnnex(get(id), ctx(id)))).data;
    expect(data.rows).toEqual([{ source: 'direct', row: 1, zone: 'kitchen_bath', item: '水龍頭', quantity: '2', note: '' }]);
    expect(data.issues).toEqual([]);
    const bad = await put(id, { tenantRepairAnnex: { ...annex, contact: 'phone' } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe('附件三的修繕聯絡方式不正確');
    expect((await stored(id)).tenantRepairAnnex).toEqual(annex);
  });

  it('PUT 存附件一：第 12 項送來的內容不算數，讀回時由設備表產生', async () => {
    const id = await create();
    const annex = { ...FILLED_LEASE_CONDITION_ANNEX, choices: { ...FILLED_LEASE_CONDITION_ANNEX.choices, 'equipment:電視': 'on' }, values: { ...FILLED_LEASE_CONDITION_ANNEX.values, 'equipment:電視': '9' } };
    expect((await put(id, { conditionAnnex: annex })).status).toBe(200);
    const data = (await json(await getConditionAnnex(get(id), ctx(id)))).data;
    expect(data.annex.choices['equipment:電視']).toBeUndefined();
    expect(data.annex.choices.unregistered).toBe('no');
    expect(data.issues).toEqual([]);
  });
});

describe('送簽前還差與送簽', () => {
  it('沒填完的項目列為 fields_missing，文字和兩支 GET 的缺漏清單同一句', async () => {
    const id = await create();
    await deliverDraft(id);
    const fields = await missingOf(id);
    const annex1 = (await json(await getConditionAnnex(get(id), ctx(id)))).data.issues as { message: string }[];
    const annex3 = (await json(await getTenantRepairAnnex(get(id), ctx(id)))).data.issues as { message: string }[];
    for (const issue of [...annex1, ...annex3]) expect(fields).toContain(issue.message);
    expect(fields).toContain('附件三請選修繕聯絡方式');
  });

  it('兩份附件都填好、交付滿三日後送簽成功；附件三沒有任何一列也能送簽', async () => {
    const id = await create();
    // 租金支付、費用與稅費（#1336）也填好，這裡只看附件
    expect((await put(id, { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX, paymentTerms: FILLED_LEASE_PAYMENT_TERMS })).status).toBe(200);
    await deliverDraft(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
  });
});

describe('GET /api/contracts/[id]/pdf', () => {
  it('v7 的預覽在簽署欄之後印附件一與附件三，不印附屬設備清單', async () => {
    const id = await create();
    await put(id, { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX });
    const res = await getPdf(get(id), ctx(id));
    expect(res.status).toBe(200);
    const text = (await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join('');
    expect(text).toContain(squash('附件一　租賃標的現況確認書　簽署欄'));
    expect(text).toContain(squash('附件三　承租人負責修繕項目及範圍確認書　簽署欄'));
    expect(text).toContain(squash('■同本契約第二十三條出租人基本資料。'));
    expect(text).not.toContain('附屬設備清單');
  });
});

describe('存簽名框的頁數檢查（v7 有附件一與附件三）', () => {
  it('頁數照預覽 PDF 算：框放在附件三那一頁可以存，放在頁數之外回 signature_field_off_page', async () => {
    const id = await create();
    await put(id, { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX });
    const pdf = new Uint8Array(await (await getPdf(get(id), ctx(id))).arrayBuffer());
    const texts = (await readPdfItems(pdf)).map(pageText);
    const pageCount = texts.length;
    // 預覽 PDF 的最後一頁是附件三的簽署欄，附件頁算進頁數
    expect(texts[pageCount - 1]).toContain(squash('附件三　承租人負責修繕項目及範圍確認書　簽署欄'));
    const box = (page: number): SignatureField[] => [{ id: 'b1', signer: 'party_a', page, x: 0.6, y: 0.8, w: 0.2, h: 0.1 }, BOXES[1]];
    const saveBoxes = (page: number) =>
      PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ signature_fields: box(page) }) }), ctx(id));
    expect((await saveBoxes(pageCount - 1)).status).toBe(200);
    const over = await saveBoxes(pageCount);
    expect(over.status).toBe(400);
    expect((await json(over)).code).toBe('signature_field_off_page');
  });
});
