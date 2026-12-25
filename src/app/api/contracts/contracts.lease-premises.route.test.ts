import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from '@/lib/lease-premises/fixtures';
import { signing } from '@/lib/signing-module';
import { PREMISES_TERM_LABELS as T } from '@/lib/lease-premises/terms';
import { PARTY_CONTACT_LABELS as C } from '@/lib/lease-party-contact/terms';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import type { SignatureField } from '@/lib/types';
import { POST as copyRoute } from './[id]/copy/route';
import { GET as pdfRoute } from './[id]/pdf/route';
import { GET as getOne, PUT } from './[id]/route';
import { POST as reloadRoute } from './[id]/premises/reload/route';
import { POST as voidRoute } from './[id]/void/route';
import { POST as createRoute } from './route';
import { readyToSend } from './signature-page-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// 住宅租賃契約 v7 的租賃標的與當事人聯絡資料（#1337）：新簽約頁要用的介面。讀、存草稿（形狀檢查）、送簽前檢查、送簽、PDF。
// 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP）；測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定 v7（contracts/unopened-template.ts）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-premises-')),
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
const put = (id: string, fields: Record<string, unknown>) =>
  PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: BOXES, signing_method: 'online' }) }), ctx(id));
const read = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;
const pdfText = async (id: string) => {
  const res = await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id));
  expect(res.status).toBe(200);
  return squash((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join('\n'));
};
const rawFields = async (id: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: string }>('SELECT fields::text AS fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields);
/** 權利範圍只由伺服器端在建立草稿時帶入，API 不能改：測試直接寫資料庫。null 是沒有這個鍵（沒有所有權部資料的物件）。 */
const setRightsScope = async (id: string, value: { kind: 'whole' } | null) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
    value
      ? tx.query(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [id, JSON.stringify({ rightsScope: value })])
      : tx.query(`UPDATE org.contracts SET fields = fields - 'rightsScope' WHERE id = $1`, [id]),
  );
const reviewDelivered = async (id: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ d: string | null }>('SELECT review_delivered_on::text AS d FROM org.contracts WHERE id = $1', [id])).rows[0].d);

describe('建立草稿', () => {
  it('專有部分建號從物件的建號資料帶入；沒有租賃標的與當事人聯絡資料的鍵', async () => {
    const id = await create();
    const fields = (await read(id)).fields;
    expect(fields.propertyBuildingNo).toMatch(/^\d{5}-\d{3}$/);
    for (const key of ['premises', 'premisesTerms', 'partyA', 'partyB']) expect(fields).not.toHaveProperty(key);
  });
});

describe('送簽前還差', () => {
  it('v7 沒填租賃標的與當事人聯絡資料：照公告第二點、第二十三點的次序列出，field 就是標籤', async () => {
    const id = await create();
    expect((await put(id, BASE)).status).toBe(200);
    await readyToSend(id);
    // 建號由建立草稿時從物件的建號資料帶入（見「建立草稿」），所以不在缺漏裡
    expect((await read(id)).fields.propertyBuildingNo).toMatch(/^\d{5}-\d{3}$/);
    const check = await checkSend(id);
    const missing = check.reasons.filter((r) => r.code === 'fields_missing');
    expect(missing.map((r) => r.field)).toEqual([
      '基地坐落：段',
      '地號',
      '專有部分面積共計',
      '主建物各層面積',
      '主建物用途',
      '車位',
      T.encumbrance,
      T.seizure,
      T.scope,
      C.lessee.registeredAddress.person,
      C.lessee.mailingAddress,
      C.lessee.phone,
      C.lessor.registeredAddress.person,
      C.lessor.mailingAddress,
      C.lessor.phone,
    ]);
    for (const reason of missing) expect(reason.message).toBe(`${reason.field}還沒填`);
  });

  it('全部填好後沒有缺漏，送簽成功；送給簽署模組的實際檔案印租賃標的與當事人的地址電話', async () => {
    const id = await create();
    expect((await put(id, READY)).status).toBe(200);
    // 出租人的姓名是核對過的屋主姓名，由伺服器端帶入（#1286）
    const landlord = (await read(id)).fields.landlordName as string;
    await readyToSend(id);
    const send = vi.spyOn(signing, 'send');
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const text = squash((await readPdfItems(new Uint8Array(send.mock.calls[0][1].pdf))).map(pageText).join('\n'));
    send.mockRestore();
    expect(text).toContain(squash('（基地坐落測試段一小段123-4地號。）'));
    expect(text).toContain(squash('面積共計45.67平方公尺'));
    expect(text).toContain(squash('（一）承租人之姓名：王租客、戶籍地址：新北市（示範）板橋區測試街 20 號、通訊地址：新北市（示範）板橋區測試街 20 號 5 樓、聯絡電話：0922-000-222。'));
    expect(text).toContain(squash(`（二）出租人之姓名：${landlord}、戶籍地址：臺北市（示範）大安區測試路 10 號`));
  });

  it('專有部分權利範圍是空的：不擋送簽（業者改不了這一格），送簽前檢查用提醒告訴業者', async () => {
    const id = await create();
    expect((await put(id, READY)).status).toBe(200);
    await setRightsScope(id, null);
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.sendable).toBe(true);
    expect(check.reasons).toEqual([]);
    expect(check.notices).toEqual([{ code: 'rights_scope_empty', message: expect.stringContaining(T.rightsScope) }]);
    expect(res.status).toBe(200);
  });

  it('專有部分權利範圍有值：沒有提醒', async () => {
    const id = await create();
    expect((await put(id, READY)).status).toBe(200);
    await setRightsScope(id, { kind: 'whole' });
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.notices).toEqual([]);
    expect(res.status).toBe(200);
  });

  it('其他約定事項有填文字：送簽前檢查列出公告不得記載的十項，不擋送簽；v6 沒有這則提醒（#1492）', async () => {
    const id = await create();
    expect((await put(id, { ...READY, extra: '得飼養觀賞魚。' })).status).toBe(200);
    await setRightsScope(id, { kind: 'whole' });
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons).toEqual([]);
    expect(check.notices).toEqual([{ code: 'extra_terms_prohibited_points', message: expect.stringContaining('其他約定事項'), items: expect.arrayContaining(['不得記載廣告僅供參考。']) }]);
    expect(res.status).toBe(200);
    const v6 = await create(6);
    expect((await put(v6, { extra: '得飼養觀賞魚。' })).status).toBe(200);
    expect((await checkSend(v6)).notices).toEqual([]);
  });

  it('v6 的草稿印不出權利範圍這一格，所以沒有權利範圍也沒有提醒', async () => {
    const id = await create(6);
    expect((await put(id, { ...BASE, leaseTerms: undefined, paymentTerms: undefined, conditionAnnex: undefined, tenantRepairAnnex: undefined })).status).toBe(200);
    await setRightsScope(id, null);
    await readyToSend(id);
    expect((await checkSend(id)).notices).toEqual([]);
  });

  it('出租一部分：沒有位置格局示意圖時列為缺漏，送簽被擋下（上傳之後的行為在 contracts.layout-diagram.route.test.ts）', async () => {
    const id = await create();
    const part = { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };
    expect((await put(id, { ...READY, premisesTerms: part })).status).toBe(200);
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons.map((r) => r.field)).toContain(T.layoutDiagram);
    expect(res.status).toBe(400);
  });

  it('切換選項後舊值不印也不擋：選過「部分」再改回「全部」', async () => {
    const id = await create();
    const part = { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };
    await put(id, { ...READY, premisesTerms: part });
    expect((await put(id, { premisesTerms: { ...part, scope: 'whole' } })).status).toBe(200);
    await readyToSend(id);
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain(T.layoutDiagram);
    expect(await pdfText(id)).not.toContain(squash('第3層'));
  });

  it('v6 的草稿不檢查也不印這些項目；欄位照樣收下', async () => {
    const id = await create(6);
    expect((await put(id, { ...BASE, leaseTerms: undefined, paymentTerms: undefined, conditionAnnex: undefined, tenantRepairAnnex: undefined, premisesTerms: FILLED_PREMISES_TERMS })).status).toBe(200);
    await readyToSend(id);
    const fields = (await checkSend(id)).reasons.map((r) => r.field);
    for (const label of [T.scope, T.seizure, C.lessor.phone]) expect(fields).not.toContain(label);
    expect(await pdfText(id)).not.toContain(squash('設定他項權利'));
  });
});

describe('存草稿的形狀檢查', () => {
  it.each([
    ['全部或部分不認得', { premisesTerms: { scope: 'half' } }, `${T.scope}的選項有誤`],
    ['房間數是負數', { premisesTerms: { partRooms: -1 } }, `${T.partRoom}的房間數必須是 1 到 99 的整數`],
    ['面積是 0', { premisesTerms: { partArea: 0 } }, `${T.partArea}必須是大於 0 的平方公尺數`],
    ['面積超過兩位小數', { premisesTerms: { partArea: 20.123 } }, `${T.partArea}最多兩位小數`],
    ['其他太長', { premisesTerms: { otherNote: '字'.repeat(501) } }, `${T.otherNote}最多 500 字`],
    ['premisesTerms 不認得的鍵', { premisesTerms: { hacked: true } }, `${T.premisesTerms}有不認得的欄位`],
    ['建號太長', { propertyBuildingNo: '1'.repeat(51) }, `${T.buildingNo}最多 50 字`],
    ['出租人聯絡資料不認得的鍵', { partyA: { admin: true } }, '出租人的聯絡資料有不認得的欄位'],
    ['出租人電話格式', { partyA: { phone: 'abc' } }, '出租人的聯絡電話格式有誤'],
    ['承租人地址太長', { partyB: { mailingAddress: '字'.repeat(201) } }, '承租人的通訊地址最多 200 字'],
    ['承租人個人或公司不認得', { partyB: { kind: 'trust' } }, '承租人的個人或公司選項有誤'],
  ])('%s：回 400 與說明，草稿不變', async (_name, bad, error) => {
    const id = await create();
    await put(id, READY);
    const before = await rawFields(id);
    const res = await put(id, bad);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(error);
    expect(await rawFields(id)).toBe(before);
  });

  it.each([
    ['租金是負數', { rent: -1 }, '月租金必須是 0 以上的整數'],
    ['租金有小數', { rent: 21000.5 }, '月租金必須是 0 以上的整數'],
    ['租金是文字', { rent: '21000' }, '月租金必須是 0 以上的整數'],
    ['押金是負數', { deposit: -1 }, '押金必須是 0 以上的整數'],
    ['押金有小數', { deposit: 0.5 }, '押金必須是 0 以上的整數'],
  ])('v7 %s：回 400 與說明，草稿不變；空值與 0 收下（#1492）', async (_name, bad, error) => {
    const id = await create();
    await put(id, READY);
    const before = await rawFields(id);
    const res = await put(id, bad);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(error);
    expect(await rawFields(id)).toBe(before);
    for (const good of [{ rent: null, deposit: null }, { rent: 0, deposit: 0 }]) {
      expect((await put(id, good)).status).toBe(200);
      expect((await read(id)).fields).toMatchObject(good);
    }
  });

  it('v6 的草稿存檔照舊，不檢查租金與押金的值（#1492）', async () => {
    const id = await create(6);
    expect((await put(id, { rent: 21000.5, deposit: 0.5 })).status).toBe(200);
    expect((await read(id)).fields).toMatchObject({ rent: 21000.5, deposit: 0.5 });
  });

  it('登記標示不合格：回 400，本文有 error 與 field，和物件的寫入介面同一個格式', async () => {
    const id = await create();
    const res = await put(id, { premises: { exclusiveArea: -1 } });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'exclusiveArea' });
  });

  it('登記標示的面積最多兩位小數（#1492）：v7 回 400 並寫明是哪一項，v6 的存檔照舊', async () => {
    const mark = { ...FILLED_PREMISES_MARK, exclusiveArea: 45.678 };
    const res = await put(await create(), { premises: mark });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'exclusiveArea', error: '專有部分面積共計最多兩位小數' });
    const v6 = await create(6);
    expect((await put(v6, { premises: mark, premisesTerms: { partArea: 20.123 } })).status).toBe(200);
    expect((await read(v6)).fields).toMatchObject({ premises: { exclusiveArea: 45.678 }, premisesTerms: { partArea: 20.123 } });
  });

  it('值整理過再存：去掉空字串與 null、前後空白；null 是清除', async () => {
    const id = await create();
    await put(id, { premisesTerms: { scope: 'whole', otherNote: ' 另有儲藏室 ', partFloor: '' }, partyA: { phone: ' 0912-000-111 ', kind: null }, propertyBuildingNo: ' 01234-000 ' });
    const fields = (await read(id)).fields;
    expect(fields.premisesTerms).toEqual({ scope: 'whole', otherNote: '另有儲藏室' });
    expect(fields.partyA).toEqual({ phone: '0912-000-111' });
    expect(fields.propertyBuildingNo).toBe('01234-000');
    await put(id, { premisesTerms: null, partyA: null, propertyBuildingNo: null });
    const cleared = (await read(id)).fields;
    for (const key of ['premisesTerms', 'partyA', 'propertyBuildingNo']) expect(cleared).not.toHaveProperty(key);
  });
});

describe('premises 是空物件和沒有這個鍵視為同一件事', () => {
  it('草稿沒有 premises、存 {}：不寫鍵，合約內容沒有改動，審閱期的交付日不被清空', async () => {
    const id = await create();
    await put(id, READY);
    await put(id, { premises: null });
    await readyToSend(id);
    const delivered = await reviewDelivered(id);
    expect(delivered).not.toBeNull();
    const before = await rawFields(id);
    expect((await put(id, { premises: {} })).status).toBe(200);
    expect(await rawFields(id)).toBe(before);
    expect(await reviewDelivered(id)).toBe(delivered);
  });

  it('草稿原本有內容、存 {}：清成沒有這個鍵', async () => {
    const id = await create();
    await put(id, READY);
    expect((await put(id, { premises: {} })).status).toBe(200);
    expect((await read(id)).fields).not.toHaveProperty('premises');
  });

  it('兩種寫法的檢查結果相同', async () => {
    const id = await create();
    await put(id, { ...READY, premises: null });
    const none = (await checkSend(id)).reasons.map((r) => r.field);
    await put(id, { premises: {} });
    expect((await checkSend(id)).reasons.map((r) => r.field)).toEqual(none);
  });
});

describe('整理後是空的就拿掉那個鍵，內容沒變時審閱期的交付日不被清空（#1337 第 7、8 項）', () => {
  const setFields = async (id: string, patch: Record<string, unknown>) =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [id, JSON.stringify(patch)]));

  it('重新帶入：物件沒有登記標示、草稿原本存的是空物件，按重新帶入內容沒變，交付日留著', async () => {
    const id = await create();
    await put(id, READY);
    await put(id, { premises: null });
    await setFields(id, { premises: {} });
    await readyToSend(id);
    const delivered = await reviewDelivered(id);
    expect(delivered).not.toBeNull();
    const before = await rawFields(id);
    const res = await reloadRoute(new NextRequest('http://localhost/api/contracts/x/premises/reload', { method: 'POST' }), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await rawFields(id)).toBe(before);
    expect(await reviewDelivered(id)).toBe(delivered);
  });

  it('租賃標的的契約項目、出租人與承租人的聯絡資料存成空物件：不寫這些鍵，內容沒變，交付日留著', async () => {
    const id = await create();
    await put(id, BASE);
    await readyToSend(id);
    const delivered = await reviewDelivered(id);
    expect(delivered).not.toBeNull();
    const before = await rawFields(id);
    for (const empty of [{ premisesTerms: {} }, { partyA: {} }, { partyB: {} }, { premisesTerms: { scope: null, otherNote: '' }, partyA: { phone: ' ', kind: null } }]) {
      expect((await put(id, empty)).status).toBe(200);
      expect(await rawFields(id)).toBe(before);
      expect(await reviewDelivered(id)).toBe(delivered);
    }
  });

  it('承租人 Email 空白的既有草稿（沒有記錄原本的 Email）、與 Email 沒變的草稿：存檔時內容沒變，不多寫 partyBEmail，交付日留著（#1337 第二段）', async () => {
    const LESSEE = { registeredAddress: '新北市（示範）板橋區測試街 20 號', mailingAddress: '新北市（示範）板橋區測試街 20 號 5 樓', phone: '0922000222' };
    for (const tenantEmail of ['', 'tenant@example.com']) {
      const id = await create();
      await put(id, { ...BASE, tenantEmail, partyB: LESSEE });
      await readyToSend(id);
      const delivered = await reviewDelivered(id);
      expect(delivered).not.toBeNull();
      const before = await rawFields(id);
      const res = await put(id, { ...BASE, tenantEmail, partyB: { ...LESSEE } });
      expect(res.status).toBe(200);
      expect(await rawFields(id)).toBe(before);
      expect(await reviewDelivered(id)).toBe(delivered);
      expect(before).not.toContain('partyBEmail');
    }
  });

  it('原本有內容、存成空物件：整個鍵拿掉', async () => {
    const id = await create();
    await put(id, READY);
    expect((await put(id, { premisesTerms: {}, partyA: {}, partyB: {} })).status).toBe(200);
    const fields = (await read(id)).fields;
    for (const key of ['premisesTerms', 'partyA', 'partyB']) expect(fields, key).not.toHaveProperty(key);
  });
});

describe('複製為新草稿沿用來源契約的登記標示', () => {
  it('修約時業者改過的登記標示留著，不從物件重新帶入', async () => {
    const id = await create();
    const edited = { ...FILLED_PREMISES_MARK, mainUse: '業者改過的用途' };
    await put(id, { ...READY, premises: edited });
    await readyToSend(id);
    await checkThenSend(id);
    expect((await voidRoute(new NextRequest('http://localhost/api/contracts/x/void', { method: 'POST', body: JSON.stringify({ reason: '改租金' }) }), ctx(id))).status).toBe(200);
    const copied = await copyRoute(new NextRequest('http://localhost/api/contracts/x/copy', { method: 'POST' }), ctx(id));
    expect(copied.status).toBe(201);
    const fields = (await read((await json(copied)).data.id)).fields;
    expect(fields.premises).toEqual(edited);
    expect(fields.premisesTerms).toEqual(FILLED_PREMISES_TERMS);
    expect(fields.partyA).toEqual(READY.partyA);
  });
});
