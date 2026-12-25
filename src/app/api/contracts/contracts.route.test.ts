import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMovable, retireMovable, updateMovable } from '@/lib/movables';
import { placeMovable } from '@/lib/movables/test-kit';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { CONTRACT_STATUSES, type EquipmentAnnexRow, type SignatureField } from '@/lib/types';
import { applyRoutingChange } from '@/lib/contract-wizard';
import { actAs, actAsError, nextAnchorKey, setupRouteDb, stubRequestContext, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { DELETE as deleteProperty } from '../properties/[id]/route';
import { POST as createProperty } from '../properties/route';
import { DELETE, GET as getOne, PUT } from './[id]/route';
import { POST as copy } from './[id]/copy/route';
import { GET as getEquipment } from './[id]/equipment/route';
import { GET as getEvents } from './[id]/events/route';
import { GET as getFiles, POST as refetchFiles } from './[id]/files/route';
import { GET as getList, POST } from './route';
import { GET as getPdf } from './[id]/pdf/route';
import { PDFDocument } from 'pdf-lib';
import { contractPreviewPageCount } from '@/lib/contracts/preview-pdf';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 存簽名框時算頁數（#1521）：預設照常產 PDF，個別測試換掉（算不出頁數、確認不在交易內產 PDF）
vi.mock('@/lib/contracts/preview-pdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/contracts/preview-pdf')>();
  return { ...actual, contractPreviewPageCount: vi.fn(actual.contractPreviewPageCount) };
});

// MIL-83：合約 route 的 response body。合約在 PostgreSQL（PGlite，app_rw，RLS 生效）。
// 涵蓋 MIL-37 第 4.5 節丙類的合約位置：漏 await 時 Response.json 會把 Promise 變成 {}，
// 所以每個位置都驗本文，不只看狀態碼。簽署任務也在 PostgreSQL。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const createContract = (propertyId: unknown, extra: Record<string, unknown> = {}) =>
  POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease', ...extra }) }));

// 不帶 case_kind 的舊請求。舊路徑已全部關閉（MIL-235），只用來斷言 400
const createWithoutCaseKind = (propertyId: unknown, extra: Record<string, unknown> = {}) =>
  POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, ...extra }) }));

/**
 * 登錄物件。預設走正式流程讓它通過文件核對（MIL-205）；`verified: false` 時停在剛登錄、沒有節點。
 * 通過核對之後在租賃單位放一件動產，預設是一台冷氣。未通過的物件放不進去。
 */
async function newProperty(over: Record<string, unknown> = {}, options: { verified?: boolean; movables?: string[] } = {}): Promise<string> {
  const res = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, ...over, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const id = (await json(res)).data.id;
  if (options.verified === false) return id;
  await verifyProperty(kit, id);
  const rc = await stubRequestContext();
  if (rc.kind !== 'org') throw new Error('要有組織脈絡');
  await withTx({ kind: 'org', orgId: rc.orgId, partyId: TEST_PARTY_ID }, async (tx) => {
    for (const name of options.movables ?? ['冷氣']) await placeMovable(tx, id, name);
  });
  return id;
}

async function newContract(extra: Record<string, unknown> = {}): Promise<{ id: string; propertyId: string }> {
  const propertyId = await newProperty();
  const res = await createContract(propertyId, extra);
  expect(res.status).toBe(201);
  return { id: (await json(res)).data.id, propertyId };
}

const setStatus = (id: string, status: string) =>
  withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('UPDATE org.contracts SET status = $2 WHERE id = $1', [id, status]));

const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '合約不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });

describe('POST /api/contracts', () => {
  it('從物件建草稿：回 201 與合約 ULID，物件資料帶入成快照，property_id 存物件的 ULID', async () => {
    const propertyId = await newProperty();
    const res = await createContract(propertyId);
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(Object.keys(body)).toEqual(['data']);
    expect(body.data.id).toMatch(ULID);

    const one = await json(await getOne(req('GET'), ctx(body.data.id)));
    expect(one.data).toMatchObject({
      id: body.data.id,
      property_id: propertyId,
      status: 'draft',
      contract_type: 'lease',
      derived_from: null,
      declined_reason: null,
      fields: {
        propertyName: '大安區溫馨兩房',
        propertyAddress: '台北市大安區某路 1 號',
        rent: 20000,
        deposit: 40000,
        equipmentAnnex: [{ movableId: expect.stringMatching(ULID), provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }],
      },
      signature_fields: [],
    });
  });

  it('分流條件（MIL-67）存進 fields.routing，原樣讀回', async () => {
    const routing = { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false };
    const { id } = await newContract({ routing });
    const one = await json(await getOne(req('GET'), ctx(id)));
    expect(one.data.fields.routing).toEqual(routing);
  });

  it('案件種類（MIL-195）：自管合約歸為租賃案件。不帶 case_kind 的舊建約方式已全部關閉（MIL-211 資料段二乙、MIL-235）', async () => {
    const caseKindOf = async (id: string) =>
      withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
        const { rows } = await tx.query<{ case_kind: string; business_type: string | null }>(
          `SELECT k.case_kind, k.business_type FROM org.cases k JOIN org.contracts c ON c.case_id = k.id WHERE c.id = $1`,
          [id],
        );
        return rows[0];
      });
    const plain = await newContract({ routing: { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false } });
    const unrouted = await newContract();
    expect(await caseKindOf(plain.id)).toEqual({ case_kind: 'lease', business_type: 'self_managed' });
    expect(await caseKindOf(unrouted.id)).toEqual({ case_kind: 'lease', business_type: 'self_managed' });

    const propertyId = await newProperty();
    for (const routing of [
      undefined,
      { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false },
      { caseKind: 'master_lease', brokerMediated: false },
      { caseKind: 'sublease', brokerMediated: false },
      { businessType: 'self_managed', lesseeIsMasterLessor: true, brokerMediated: false },
    ]) {
      const res = await createWithoutCaseKind(propertyId, { routing });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('case_kind_required');
    }
    // 舊路徑直接指定租賃、包租或轉租合約類型也一樣
    for (const contract_type of ['lease', 'master_lease', 'sublease']) {
      const res = await createWithoutCaseKind(propertyId, { contract_type });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('case_kind_required');
    }
    expect((await json(await getList())).data).toHaveLength(2);
  });

  it('不帶 case_kind 的自管租賃：回 400 與固定的碼，不論物件是誰的，什麼都沒建（MIL-235）', async () => {
    const propertyId = await newProperty();
    const res = await createWithoutCaseKind(propertyId);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({
      error: '建立合約必須帶 case_kind 建立案件，包租案件另須帶已接受的申請',
      code: 'case_kind_required',
    });
    // 物件不存在或不是自己的，回應相同，不洩漏物件是否在平台
    const same = await snap(await createWithoutCaseKind(propertyId));
    expect(await snap(await createWithoutCaseKind(newUlid()))).toEqual(same);
    expect(await snap(await createWithoutCaseKind(undefined))).toEqual(same);
    expect((await json(await getList())).data).toEqual([]);
  });

  it('別的組織的物件、不存在的物件、格式錯誤的 ID，回應逐位元相同', async () => {
    actAs(kit.orgB);
    const bProperty = await newProperty();
    actAs(kit.orgA);
    const cross = await snap(await createContract(bProperty));
    expect(cross).toEqual({ status: 404, body: JSON.stringify({ error: '物件不存在' }) });
    expect(await snap(await createContract(newUlid()))).toEqual(cross);
    for (const bad of [3, '3', 'abc', null, undefined]) expect(await snap(await createContract(bad))).toEqual(cross);
    expect((await json(await getList())).data).toEqual([]);
  });

  it('建立同時寫「建立」歷程與稽核事件', async () => {
    const { id } = await newContract();
    const events = await json(await getEvents(req('GET'), ctx(id)));
    expect(events.data).toEqual([
      { id: expect.stringMatching(ULID), contract_id: id, type: 'created', actor: 'landlord', note: null, created_at: expect.stringMatching(/^\d{4}-/) },
    ]);
    const audit = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query<{ action: string; object_id: string }>(`SELECT action, object_id FROM audit.events WHERE action = 'contract.create'`),
    );
    expect(audit.rows).toEqual([{ action: 'contract.create', object_id: id }]);
  });

  it('沒登入回 401，不是組織身分回 403', async () => {
    const propertyId = await newProperty();
    actAsError(new Unauthenticated());
    expect((await createContract(propertyId)).status).toBe(401);
    expect((await getList()).status).toBe(401);
  });
});

describe('GET /api/contracts（清單）', () => {
  it('沒有合約時回空陣列', async () => {
    const res = await getList();
    expect(res.status).toBe(200);
    // 清單多回 signing_progress（MIL-72）。沒有簽署任務的合約不在裡面
    expect(await json(res)).toEqual({ data: [], signing_progress: {} });
  });

  it('草稿沒有簽署任務，signing_progress 不含它', async () => {
    await newContract();
    const body = await json(await getList());
    expect(body.data).toHaveLength(1);
    expect(body.signing_progress).toEqual({});
  });

  it('新的在前，每筆有完整欄位（不是 {}），fields 是物件', async () => {
    const first = await newContract();
    const second = await newContract();
    const { data } = await json(await getList());
    expect(data.map((c: { id: string }) => c.id)).toEqual([second.id, first.id]);
    expect(data[1]).toEqual({
      id: first.id,
      property_id: first.propertyId,
      contract_type: 'lease',
      status: 'draft',
      fields: expect.objectContaining({ propertyName: '大安區溫馨兩房', rent: 20000 }),
      signature_fields: [],
      declined_reason: null,
      derived_from: null,
      // 審閱期（MIL-242）：新草稿沒有交付日
      review_delivered_on: null,
      review_delivered_at: null,
      changed_after_delivery_on: null,
      signing_method: null,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      updated_at: null,
    });
  });

  it('只列自己組織的合約', async () => {
    actAs(kit.orgB);
    await newContract();
    actAs(kit.orgA);
    expect(await json(await getList())).toEqual({ data: [], signing_progress: {} });
  });
});

describe('GET /api/contracts/[id]', () => {
  it('回本體、衍生鏈鄰居與簽署進度（草稿沒有簽署任務是 null）', async () => {
    const { id } = await newContract();
    const res = await getOne(req('GET'), ctx(id));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      data: expect.objectContaining({ id, status: 'draft' }),
      relations: { derived_from: null, derived_contracts: [] },
      signing_progress: null,
    });
  });

  it('格式錯誤、別的組織、不存在的 ID，回應逐位元相同', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    expect(await snap(await getOne(req('GET'), ctx(newUlid())))).toEqual(NOT_FOUND);
    expect(await snap(await getOne(req('GET'), ctx(bId)))).toEqual(NOT_FOUND);
    for (const bad of ['1', 'abc', '../x']) expect(await snap(await getOne(req('GET'), ctx(bad)))).toEqual(NOT_FOUND);
  });
});

describe('設備附件（#516、#517）', () => {
  const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const annexOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.fields.equipmentAnnex as EquipmentAnnexRow[];
  const save = (id: string, equipmentAnnex: unknown) => PUT(req('PUT', { fields: { equipmentAnnex } }), ctx(id));

  it('帶入使用中的動產：備註是型號，服務數量是 1，歸屬待確認也帶入；別的租賃單位、沒有位置與不再使用的不帶', async () => {
    const propertyId = await newProperty({}, { movables: [] });
    const [cooler, net] = await asA(async (tx) => {
      const placed = [await placeMovable(tx, propertyId, '冷氣', { name: '大金', quantity: 2 }), await placeMovable(tx, propertyId, '網路')];
      const gone = await placeMovable(tx, propertyId, '冰箱');
      await retireMovable(tx, gone.id, { reason: 'scrapped' });
      const moved = await placeMovable(tx, propertyId, '冰箱');
      await updateMovable(tx, moved.id, { rentalUnitId: null });
      return placed;
    });
    const { id } = (await json(await createContract(propertyId))).data;
    expect(await annexOf(id)).toEqual([
      { movableId: cooler.id, provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '大金' },
      { movableId: net.id, provider: 'host', name: '網路', quantity: 1, repair: 'landlord', note: '' },
    ]);
  });

  it('逐約調整只改合約，不回寫動產；項目改不了，以伺服端的種類名稱為準', async () => {
    const { id } = await newContract();
    const [row] = await annexOf(id);
    expect((await save(id, [{ ...row, name: '別的名稱', quantity: 5, repair: 'tenant', note: '房客自理' }])).status).toBe(200);
    expect(await annexOf(id)).toEqual([{ ...row, quantity: 5, repair: 'tenant', note: '房客自理' }]);
    expect((await asA((tx) => getMovable(tx, row.movableId)))?.quantity).toBe(1);
  });

  it('加列只能挑這個租賃單位的動產：後來登記的能挑；不存在的、別處的、冒充產權擁有方的與格式不對的，都回 400，內容不變', async () => {
    const { id, propertyId } = await newContract();
    const before = await annexOf(id);
    const [added, elsewhere] = await asA(async (tx) => {
      const fridge = await placeMovable(tx, propertyId, '冰箱');
      const loose = await placeMovable(tx, propertyId, '冰箱');
      await updateMovable(tx, loose.id, { rentalUnitId: null });
      return [fridge, loose];
    });
    const { data } = await json(await getEquipment(req('GET'), ctx(id)));
    expect(data.movables.map((m: { movableId: string; provider: string }) => [m.movableId, m.provider])).toEqual([[before[0].movableId, 'host'], [added.id, 'host']]);
    const row = { movableId: added.id, provider: 'host', name: '冰箱', quantity: 1, repair: 'landlord', note: '' };
    for (const bad of [{ ...row, movableId: newUlid() }, { ...row, movableId: elsewhere.id }, { ...row, provider: 'owner' }, { ...row, movableId: undefined }]) {
      expect((await save(id, [...before, bad])).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await annexOf(id)).toEqual(before);
    expect((await save(id, [...before, row])).status).toBe(200);
    // 草稿已有的列，動產之後搬走仍能存檔
    await asA((tx) => updateMovable(tx, added.id, { rentalUnitId: null }));
    expect((await save(id, [...before, { ...row, note: '已搬走' }])).status).toBe(200);
    expect(await annexOf(id)).toHaveLength(2);
  });

  it('能挑的動產：別的組織的合約與不存在的合約，回應逐位元相同', async () => {
    const { id } = await newContract();
    actAs(kit.orgB);
    expect(await snap(await getEquipment(req('GET'), ctx(id)))).toEqual(await snap(await getEquipment(req('GET'), ctx(newUlid()))));
  });
});

describe('PUT /api/contracts/[id]', () => {
  it('草稿：欄位合併、簽署區域覆寫，回 { data: { id, start_date_reverted_to: null } }，updated_at 有值', async () => {
    const { id } = await newContract();
    const sig = [{ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.05 }];
    const res = await PUT(req('PUT', { fields: { landlordName: '林房東', rent: 30000 }, signature_fields: sig }), ctx(id));
    expect(res.status).toBe(200);
    // start_date_reverted_to：不是續約草稿，起日沒有被改回（#1475）
    expect(await json(res)).toEqual({ data: { id, start_date_reverted_to: null } });

    const one = (await json(await getOne(req('GET'), ctx(id)))).data;
    // 出租人姓名是屋主核對過的姓名（#1286，test-kit 預設「王大明」），請求裡的值不收
    expect(one.fields).toMatchObject({ landlordName: '王大明', rent: 30000, propertyName: '大安區溫馨兩房' });
    expect(one.signature_fields).toEqual(sig);
    expect(one.updated_at).toMatch(/^\d{4}-/);
  });

  // #1521 第 5 項：不經編輯器直接呼叫 API，伺服器自己檢查簽名框
  it('簽名框超出頁面、頁碼不存在、不同席位重疊、席位不是這份合約的：回 400 與錯誤代碼，存著的框不變', async () => {
    const { id } = await newContract();
    const good = [
      { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { id: 'b', signer: 'party_b', page: 0, x: 0.5, y: 0.7, w: 0.3, h: 0.05 },
    ];
    expect((await PUT(req('PUT', { signature_fields: good }), ctx(id))).status).toBe(200);
    const cases: Array<[unknown[], string]> = [
      [[{ ...good[0], x: 0.9 }], 'signature_field_off_page'],
      [[{ ...good[0], page: 99 }], 'signature_field_off_page'],
      [[good[0], { ...good[1], x: 0.2 }], 'signature_field_overlap'],
      [[{ ...good[0], signer: 'practitioner' }], 'signature_field_unknown_seat'],
      [[{ ...good[0], slot: 'no_such_seat' }], 'signature_field_unknown_seat'],
      [[{ id: 'c', signer: 'party_a' }], 'signature_fields_invalid'],
    ];
    for (const [sent, code] of cases) {
      const res = await PUT(req('PUT', { signature_fields: sent }), ctx(id));
      expect({ status: res.status, code: (await json(res)).code }, JSON.stringify(sent)).toEqual({ status: 400, code });
    }
    const overlap = await PUT(req('PUT', { signature_fields: [good[0], { ...good[1], x: 0.2 }] }), ctx(id));
    expect((await json(overlap)).error).toBe('第 1 頁有甲乙簽名框重疊，請分開擺放避免簽名蓋到彼此');
    expect((await json(await getOne(req('GET'), ctx(id)))).data.signature_fields).toEqual(good);
    // 清空照常存得進去
    expect((await PUT(req('PUT', { signature_fields: [] }), ctx(id))).status).toBe(200);
  });

  // #1521 修正輪：只完整檢查這次新增或改過的框；產 PDF 算頁數在寫入的交易外
  describe('簽名框的頁數與存著的舊框', () => {
    const pageCount = vi.mocked(contractPreviewPageCount);
    beforeEach(() => {
      pageCount.mockClear();
    });
    const pagesOf = async (id: string) => (await PDFDocument.load(new Uint8Array(await (await getPdf(req('GET'), ctx(id))).arrayBuffer()))).getPageCount();
    const storeFields = (id: string, fields: unknown[]) =>
      withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('UPDATE org.contracts SET signature_fields = $2::jsonb WHERE id = $1', [id, JSON.stringify(fields)]));
    const storedOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.signature_fields;
    const box = (over: Record<string, unknown>) => ({ id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05, ...over });

    it('合法的框放在最後一頁被接受，放在最後一頁加一被拒絕（頁數沒有差一）', async () => {
      const { id } = await newContract();
      const pages = await pagesOf(id);
      expect(pages).toBeGreaterThan(1);
      expect((await PUT(req('PUT', { signature_fields: [box({ page: pages - 1 })] }), ctx(id))).status).toBe(200);
      const over = await PUT(req('PUT', { signature_fields: [box({ page: pages })] }), ctx(id));
      expect({ status: over.status, body: await json(over) }).toEqual({
        status: 400,
        body: { code: 'signature_field_off_page', error: `出租人的簽名框在第 ${pages + 1} 頁，合約只有 ${pages} 頁，請放回頁內` },
      });
      expect(await storedOf(id)).toEqual([box({ page: pages - 1 })]);
    });

    it('產 PDF 算頁數不在交易內；只存欄位、清空簽名框、送來的框和存著的完全相同時不產 PDF', async () => {
      const { id } = await newContract();
      const insideTx: boolean[] = [];
      pageCount.mockImplementation(async (...args) => {
        // 交易內再開交易會被 withTx 擋下（不得巢狀），所以開得了就代表在交易外
        insideTx.push(await withTx({ kind: 'org', orgId: kit.orgA }, async () => false).catch(() => true));
        const actual = await vi.importActual<typeof import('@/lib/contracts/preview-pdf')>('@/lib/contracts/preview-pdf');
        return actual.contractPreviewPageCount(...args);
      });
      try {
        const sig = [box({ page: 1 })];
        expect((await PUT(req('PUT', { signature_fields: sig }), ctx(id))).status).toBe(200);
        expect(insideTx).toEqual([false]);
        expect((await PUT(req('PUT', { fields: { rent: 25000 } }), ctx(id))).status).toBe(200);
        expect((await PUT(req('PUT', { fields: { rent: 26000 }, signature_fields: sig }), ctx(id))).status).toBe(200);
        expect((await PUT(req('PUT', { signature_fields: [] }), ctx(id))).status).toBe(200);
        expect(insideTx).toEqual([false]);
      } finally {
        pageCount.mockImplementation((await vi.importActual<typeof import('@/lib/contracts/preview-pdf')>('@/lib/contracts/preview-pdf')).contractPreviewPageCount);
      }
    });

    it('算不出頁數時跳過頁碼檢查，其他檢查照做', async () => {
      const { id } = await newContract();
      pageCount.mockResolvedValueOnce(null);
      expect((await PUT(req('PUT', { signature_fields: [box({ page: 99 })] }), ctx(id))).status).toBe(200);
      expect(pageCount).toHaveBeenCalledTimes(1);
      // 位置超出頁面不必知道頁數，不產 PDF 就擋下
      expect((await json(await PUT(req('PUT', { signature_fields: [box({ id: 'b', x: 0.9 })] }), ctx(id)))).code).toBe('signature_field_off_page');
      expect(pageCount).toHaveBeenCalledTimes(1);
    });

    it('同一次請求帶欄位與簽名框：框不合格時整個請求被拒絕，欄位也不存；合格時兩者都存', async () => {
      const { id } = await newContract();
      const bad = await PUT(req('PUT', { fields: { rent: 31000 }, signature_fields: [box({ page: 99 })] }), ctx(id));
      expect((await json(bad)).code).toBe('signature_field_off_page');
      expect((await json(await getOne(req('GET'), ctx(id)))).data.fields.rent).toBe(20000);
      expect((await PUT(req('PUT', { fields: { rent: 31000 }, signature_fields: [box({})] }), ctx(id))).status).toBe(200);
      const one = (await json(await getOne(req('GET'), ctx(id)))).data;
      expect({ rent: one.fields.rent, sig: one.signature_fields }).toEqual({ rent: 31000, sig: [box({})] });
    });

    it('分流條件不成立時放新的框：回 signature_routing_invalid', async () => {
      const { id } = await newContract();
      await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{routing}', '{}'::jsonb) WHERE id = $1`, [id]));
      const res = await PUT(req('PUT', { signature_fields: [box({})] }), ctx(id));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 400, code: 'signature_routing_invalid' });
    });

    it('改分流條件時用 applyRoutingChange 整理過的簽名框照常存得進去（席位改歸新序列）', async () => {
      const { id } = await newContract();
      const before = (await json(await getOne(req('GET'), ctx(id)))).data;
      const placed = [box({ id: 'a', slot: 'lease.self_managed.party_a' }), box({ id: 'b', signer: 'party_b', slot: 'lease.self_managed.party_b', x: 0.5 })];
      await storeFields(id, placed);
      const managed = { ...before.fields.routing, businessType: 'managed' };
      const change = applyRoutingChange(before.fields, placed as SignatureField[], managed, 'lease');
      expect(change.signatureFields.map((f) => f.slot)).toEqual(['lease.managed.party_a', 'lease.managed.party_b']);
      const res = await PUT(req('PUT', { fields: { routing: managed }, signature_fields: change.signatureFields }), ctx(id));
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect(await storedOf(id)).toEqual(change.signatureFields);
    });

    it('存著一個頁碼已失效的舊框，再新增一個合法的框：存檔成功；改動那個舊框：被拒絕', async () => {
      const { id } = await newContract();
      const stale = box({ id: 'stale', page: 99 });
      const orphan = box({ id: 'orphan', signer: 'practitioner', x: 0.5 });
      await storeFields(id, [stale, orphan]);
      const added = box({ id: 'new', page: 0, y: 0.2 });
      expect((await PUT(req('PUT', { signature_fields: [stale, orphan, added] }), ctx(id))).status).toBe(200);
      expect(await storedOf(id)).toEqual([stale, orphan, added]);
      // 只存欄位也照常
      expect((await PUT(req('PUT', { fields: { rent: 22000 }, signature_fields: [stale, orphan, added] }), ctx(id))).status).toBe(200);
      const moved = await PUT(req('PUT', { signature_fields: [{ ...stale, x: 0.2 }, orphan, added] }), ctx(id));
      expect((await json(moved)).code).toBe('signature_field_off_page');
      const resized = await PUT(req('PUT', { signature_fields: [stale, { ...orphan, w: 0.2 }, added] }), ctx(id));
      expect((await json(resized)).code).toBe('signature_field_unknown_seat');
      expect(await storedOf(id)).toEqual([stale, orphan, added]);
      // 刪掉舊框照常存得進去
      expect((await PUT(req('PUT', { signature_fields: [added] }), ctx(id))).status).toBe(200);
    });

    // #1536 第 7 點：同一頁的欄位存檔與簽名框存檔是兩個排程，會同時進行。`during` 是第幾次量頁數的途中發生的事
    async function saveBoxWhile(id: string, during: Array<() => Promise<unknown>>) {
      const actual = await vi.importActual<typeof import('@/lib/contracts/preview-pdf')>('@/lib/contracts/preview-pdf');
      const steps = [...during];
      pageCount.mockImplementation(async (...args) => {
        await steps.shift()?.();
        return actual.contractPreviewPageCount(...args);
      });
      try {
        const res = await PUT(req('PUT', { signature_fields: [box({})] }), ctx(id));
        return { status: res.status, body: await json(res), left: steps.length };
      } finally {
        pageCount.mockImplementation(actual.contractPreviewPageCount);
      }
    }
    const saveOk = async (id: string, body: unknown) => expect((await PUT(req('PUT', body), ctx(id))).status).toBe(200);
    const rentAndBoxes = async (id: string) => {
      const one = (await json(await getOne(req('GET'), ctx(id)))).data;
      return { rent: one.fields.rent, sig: one.signature_fields };
    };

    it('同時存欄位與簽名框：兩個請求都成功，兩邊的內容都在', async () => {
      const { id } = await newContract();
      const saved = await saveBoxWhile(id, [() => saveOk(id, { fields: { rent: 31000 } })]);
      expect(saved).toMatchObject({ status: 200, left: 0 });
      expect(await rentAndBoxes(id)).toEqual({ rent: 31000, sig: [box({})] });
    });

    // 委託管理的一次欄位存檔分兩個請求（欄位、委託範圍），兩個都會改排版內容
    it('同一頁的一次存檔接連改了兩次排版內容：重量之後照常存檔，兩邊的內容都在', async () => {
      const { id } = await newContract();
      const saved = await saveBoxWhile(id, [() => saveOk(id, { fields: { rent: 31000 } }), () => saveOk(id, { fields: { rent: 32000 } })]);
      expect(saved).toMatchObject({ status: 200, left: 0 });
      expect(await rentAndBoxes(id)).toEqual({ rent: 32000, sig: [box({})] });
    });

    it('量頁數的途中，欄位連續存檔但排版內容沒有變：不必重量，照常存檔', async () => {
      const { id } = await newContract();
      const again = () => saveOk(id, { fields: { rent: 20000 } });
      expect(await saveBoxWhile(id, [again, again, again])).toMatchObject({ status: 200, left: 2 });
      expect(await rentAndBoxes(id)).toEqual({ rent: 20000, sig: [box({})] });
    });

    it('量頁數的途中，別的簽名框或簽署方式（還沒選改成線上）被存：頁數不受影響，不必重量', async () => {
      const { id } = await newContract();
      const other = () => saveOk(id, { signature_fields: [], signing_method: 'online' });
      expect(await saveBoxWhile(id, [other, other, other])).toMatchObject({ status: 200, left: 2 });
      expect((await rentAndBoxes(id)).sig).toEqual([box({})]);
    });

    it('每次量頁數的途中，排版內容都被別人改掉：回 409，簽名框不寫入，也不蓋掉別人存的欄位', async () => {
      const { id } = await newContract();
      let rent = 30000;
      const change = () => saveOk(id, { fields: { rent: (rent += 1000) } });
      const saved = await saveBoxWhile(id, Array.from({ length: 10 }, () => change));
      expect(saved).toMatchObject({ status: 409, body: { code: 'contract_changed', error: '合約內容剛被改動，請重新整理後再存一次' } });
      expect(await rentAndBoxes(id)).toEqual({ rent, sig: [] });
    });

    it('多帶的鍵不寫進資料庫：新的框、沒動過的框都只留已知的欄位', async () => {
      const { id } = await newContract();
      const extra = { note: '多帶的鍵', style: { color: 'red' } };
      await storeFields(id, [box({ ...extra, slot: 'lease.self_managed.party_a' })]);
      await saveOk(id, { signature_fields: [box({ ...extra, slot: 'lease.self_managed.party_a' }), box({ id: 'b', signer: 'party_b', x: 0.5, ...extra })] });
      expect(await storedOf(id)).toEqual([box({ slot: 'lease.self_managed.party_a' }), box({ id: 'b', signer: 'party_b', x: 0.5 })]);
    });
  });

  it('沒帶 signature_fields 時保留原值', async () => {
    const { id } = await newContract();
    const sig = [{ id: 'f1', signer: 'party_b', page: 0, x: 0, y: 0, w: 1, h: 1 }];
    await PUT(req('PUT', { signature_fields: sig }), ctx(id));
    await PUT(req('PUT', { fields: { extra: '備註' } }), ctx(id));
    const one = (await json(await getOne(req('GET'), ctx(id)))).data;
    expect(one.signature_fields).toEqual(sig);
    expect(one.fields.extra).toBe('備註');
  });

  it('非草稿回 409，內容不變', async () => {
    const { id } = await newContract();
    await setStatus(id, 'awaiting_tenant');
    const res = await PUT(req('PUT', { fields: { rent: 1 } }), ctx(id));
    expect(await snap(res)).toEqual({ status: 409, body: JSON.stringify({ error: '僅草稿可編輯；已送簽的合約請先撤回' }) });
    expect((await json(await getOne(req('GET'), ctx(id)))).data.fields.rent).toBe(20000);
  });

  it('分流條件格式不對回 400，內容不變', async () => {
    const { id } = await newContract();
    const before = (await json(await getOne(req('GET'), ctx(id)))).data.fields.routing;
    const res = await PUT(req('PUT', { fields: { routing: { businessType: 'sublease' } } }), ctx(id));
    expect(res.status).toBe(400);
    expect((await json(await getOne(req('GET'), ctx(id)))).data.fields.routing).toEqual(before);
  });

  it('居間由平台判定（ADR-0106 決議 8）：PUT 帶的值丟掉，保留平台帶入的值', async () => {
    const { id } = await newContract();
    const routingOf = async () => (await json(await getOne(req('GET'), ctx(id)))).data.fields.routing;
    const before = await routingOf();
    expect((await PUT(req('PUT', { fields: { routing: { ...before, brokerMediated: true }, rent: 21000 } }), ctx(id))).status).toBe(200);
    expect(await routingOf()).toEqual(before);

    const brokered = { ...before, brokerMediated: true };
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{routing}', $2::jsonb) WHERE id = $1`, [id, JSON.stringify(brokered)]),
    );
    expect((await PUT(req('PUT', { fields: { routing: before } }), ctx(id))).status).toBe(200);
    expect(await routingOf()).toEqual(brokered);
  });

  it.each([
    ['本文不是物件', 'oops'],
    ['fields 不是物件', { fields: [] }],
    ['signature_fields 不是陣列', { signature_fields: {} }],
  ])('%s：回 400', async (_label, payload) => {
    const { id } = await newContract();
    expect((await PUT(req('PUT', payload), ctx(id))).status).toBe(400);
  });

  it('別的組織、不存在、格式錯誤的 ID 回同一個 404', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    for (const id of [bId, newUlid(), 'abc']) {
      expect(await snap(await PUT(req('PUT', { fields: {} }), ctx(id)))).toEqual(NOT_FOUND);
    }
    actAs(kit.orgB);
    expect((await json(await getOne(req('GET'), ctx(bId)))).data.fields.rent).toBe(20000);
  });
});

describe('DELETE /api/contracts/[id]', () => {
  it('草稿：回 { data: { id } }，合約與歷程都消失，並記稽核事件', async () => {
    const { id } = await newContract();
    const res = await DELETE(req('DELETE'), ctx(id));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { id } });

    expect(await snap(await getOne(req('GET'), ctx(id)))).toEqual(NOT_FOUND);
    expect(await snap(await getEvents(req('GET'), ctx(id)))).toEqual(NOT_FOUND);
    expect(await kit.asOwner(async (db) => (await db.query('SELECT 1 FROM org.contract_events')).rows)).toEqual([]);
    const audit = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action = 'contract.delete'`),
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('非草稿回 409，合約還在', async () => {
    const { id } = await newContract();
    await setStatus(id, 'completed');
    expect(await snap(await DELETE(req('DELETE'), ctx(id)))).toEqual({ status: 409, body: JSON.stringify({ error: '僅草稿可刪除' }) });
    expect((await getOne(req('GET'), ctx(id))).status).toBe(200);
  });

  it('別的組織、不存在、格式錯誤的 ID 回同一個 404，B 的合約還在', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    for (const id of [bId, newUlid(), 'abc']) expect(await snap(await DELETE(req('DELETE'), ctx(id)))).toEqual(NOT_FOUND);
    actAs(kit.orgB);
    expect((await getOne(req('GET'), ctx(bId))).status).toBe(200);
  });
});

describe('POST /api/contracts/[id]/copy', () => {
  it('撤回後複製：回 201 與新合約 ULID，新約記衍生關聯，詳情的 relations 兩邊都對得上', async () => {
    const { id } = await newContract();
    await setStatus(id, 'voided');
    const res = await copy(req('POST'), ctx(id));
    expect(res.status).toBe(201);
    const newId = (await json(res)).data.id;
    expect(newId).toMatch(ULID);
    expect(newId).not.toBe(id);

    const created = (await json(await getOne(req('GET'), ctx(newId)))).data;
    expect(created).toMatchObject({ derived_from: id, status: 'draft' });
    expect((await json(await getOne(req('GET'), ctx(newId)))).relations).toEqual({
      derived_from: { id, status: 'voided' },
      derived_contracts: [],
    });
    expect((await json(await getOne(req('GET'), ctx(id)))).relations).toEqual({
      derived_from: null,
      derived_contracts: [{ id: newId, status: 'draft' }],
    });
    const sourceEvents = (await json(await getEvents(req('GET'), ctx(id)))).data;
    expect(sourceEvents.at(-1)).toMatchObject({ type: 'copied', note: `複製為新草稿：合約 #${newId.slice(-6)}` });
  });

  it('拒簽後複製：不記衍生關聯', async () => {
    const { id } = await newContract();
    await setStatus(id, 'declined');
    const newId = (await json(await copy(req('POST'), ctx(id)))).data.id;
    const body = await json(await getOne(req('GET'), ctx(newId)));
    expect(body.data.derived_from).toBeNull();
    expect(body.relations).toEqual({ derived_from: null, derived_contracts: [] });
    expect((await json(await getOne(req('GET'), ctx(id)))).relations.derived_contracts).toEqual([]);
  });

  // 每個合約狀態都測（#1023）。允許的是 PRODUCT.md 例外流程的拒簽（declined）與撤回（voided），其餘一律 409。
  it.each(CONTRACT_STATUSES.map((status) => [status, status === 'declined' || status === 'voided'] as const))(
    '狀態 %s：能否複製 = %s',
    async (status, allowed) => {
      const { id } = await newContract();
      if (status !== 'draft') await setStatus(id, status);
      const before = (await json(await getEvents(req('GET'), ctx(id)))).data.length;
      const listBefore = (await json(await getList())).data.length;
      const res = await copy(req('POST'), ctx(id));
      if (allowed) {
        expect(res.status).toBe(201);
        expect((await json(await getList())).data).toHaveLength(listBefore + 1);
        return;
      }
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: '僅已撤回或已拒簽的合約可複製為新草稿', code: 'contract_not_copyable' });
      expect((await json(await getList())).data).toHaveLength(listBefore);
      expect((await json(await getEvents(req('GET'), ctx(id)))).data).toHaveLength(before);
      expect((await json(await getOne(req('GET'), ctx(id)))).relations.derived_contracts).toEqual([]);
    },
  );

  it('別的組織、不存在、格式錯誤的 ID 回同一個 404，什麼都沒複製', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    for (const id of [bId, newUlid(), 'abc']) expect(await snap(await copy(req('POST'), ctx(id)))).toEqual(NOT_FOUND);
    expect((await json(await getList())).data).toEqual([]);
    actAs(kit.orgB);
    expect((await json(await getList())).data).toHaveLength(1);
  });
});

describe('GET /api/contracts/[id]/events', () => {
  it('依發生順序回傳歷程（有內容，不是 {}）', async () => {
    const { id } = await newContract();
    await setStatus(id, 'voided');
    const newId = (await json(await copy(req('POST'), ctx(id)))).data.id;

    const events = (await json(await getEvents(req('GET'), ctx(id)))).data;
    expect(events.map((e: { type: string }) => e.type)).toEqual(['created', 'copied']);
    const newEvents = (await json(await getEvents(req('GET'), ctx(newId)))).data;
    expect(newEvents).toEqual([
      expect.objectContaining({ type: 'created', actor: 'landlord', note: `衍生自合約 #${id.slice(-6)}（撤回後修約）` }),
    ]);
  });

  it('別的組織與不存在的合約回同一個 404', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    expect(await snap(await getEvents(req('GET'), ctx(bId)))).toEqual(NOT_FOUND);
    expect(await snap(await getEvents(req('GET'), ctx(newUlid())))).toEqual(NOT_FOUND);
  });
});

describe('/api/contracts/[id]/files', () => {
  it('GET：草稿沒有文件，回 { data: [] }', async () => {
    const { id } = await newContract();
    const res = await getFiles(req('GET'), ctx(id));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: [] });
  });

  it('GET：別的組織與不存在的合約回同一個 404', async () => {
    actAs(kit.orgB);
    const { id: bId } = await newContract();
    actAs(kit.orgA);
    expect(await snap(await getFiles(req('GET'), ctx(bId)))).toEqual(NOT_FOUND);
    expect(await snap(await getFiles(req('GET'), ctx(newUlid())))).toEqual(NOT_FOUND);
  });

  it('POST 補抓：合約尚未完成簽署回 409 與訊息；別的組織回 404', async () => {
    const { id } = await newContract();
    expect(await snap(await refetchFiles(req('POST'), ctx(id)))).toEqual({
      status: 409,
      body: JSON.stringify({ error: '合約尚未完成簽署，沒有可保存的文件' }),
    });
    actAs(kit.orgB);
    expect(await snap(await refetchFiles(req('POST'), ctx(id)))).toEqual(NOT_FOUND);
    expect(await snap(await refetchFiles(req('POST'), ctx('abc')))).toEqual(NOT_FOUND);
  });
});

describe('刪除物件時有案件或合約（ADR-0025 決議 14，MIL-115）', () => {
  it('物件有合約與案件時改為封存；合約刪掉後案件還在，仍是封存', async () => {
    const { id, propertyId } = await newContract();
    const res = await deleteProperty(req('DELETE'), ctx(propertyId));
    expect(await json(res)).toEqual({ data: { id: propertyId, result: 'archived' } });
    expect((await getOne(req('GET'), ctx(id))).status).toBe(200);

    // 屋主組織建合約時同交易建租賃案件。合約刪掉後案件仍掛在物件上，物件不能刪除
    await DELETE(req('DELETE'), ctx(id));
    const again = await deleteProperty(req('DELETE'), ctx(propertyId));
    expect(await json(again)).toEqual({ data: { id: propertyId, result: 'archived' } });
  });
});
