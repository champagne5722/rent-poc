import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { attachValidMandate } from '@/lib/case-store/entry-test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { setMailer } from '@/lib/mailer';
import { createMockMailer, type MockMailer } from '@/lib/mailer/mock-mailer';
import { REPAIR_RECORD_FOOTER_NOTE } from '@/lib/pdf-repair-record';
import { readPdfItems, squash } from '@/lib/pdf-text-kit';
import { countOpenRepairsByUnit } from '@/lib/repairs';
import type { OrgRole, RequestContext } from '@/lib/request-context';
import { POST as postForward } from './[id]/repair-forwards/route';
import { GET as getExport, POST as postExport } from './[id]/repairs/export/route';
import { GET as getList, POST as postCreate } from './[id]/repairs/route';
import { GET as getOne, PATCH as patchDetails } from './[id]/repairs/[repairId]/route';
import { POST as postNote } from './[id]/repairs/[repairId]/notes/route';
import { POST as postPhoto } from './[id]/repairs/[repairId]/photos/route';
import { GET as getPhoto } from './[id]/repairs/[repairId]/photos/[photoId]/route';
import { POST as postTransition } from './[id]/repairs/[repairId]/transition/route';

// 修繕紀錄的主辦組織 route（MIL-133）。接縫是 route handler 的 response body。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。照片寫進記憶體版的 FileStore。
// 承租人報修的 repository 方法（reportRepairByLessee）另在 src/lib/repairs/tenant-repairs.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const stored = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => stored.get(key) ?? null,
    exists: async (key: string) => stored.has(key),
    delete: async (key: string) => {
      stored.delete(key);
    },
  }),
}));

// 附件上限與結果稽核寫入失敗，由個別測試開關
const attachmentLimit = vi.hoisted(() => ({ value: 10 * 1024 * 1024 }));
const resultAuditFails = vi.hoisted(() => ({ value: false }));
vi.mock('@/lib/mailer/types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/mailer/types')>();
  return Object.defineProperty({ ...original }, 'MAIL_ATTACHMENT_MAX_BYTES', { get: () => attachmentLimit.value, enumerable: true });
});
vi.mock('@/lib/repairs/export', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/repairs/export')>();
  return {
    ...original,
    auditRepairExportResult: (...args: Parameters<typeof original.auditRepairExportResult>) => {
      if (resultAuditFails.value) throw new Error('稽核寫入失敗（測試）');
      return original.auditRepairExportResult(...args);
    },
  };
});

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
let mailer: MockMailer;
beforeEach(async () => {
  await kit.reset();
  // actAs 的固定帳號真的是 A 組織的成員：他被記成自管租賃與轉租的出租人，要是組織成員才算數（migration 0610）
  await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
  actAs(kit.orgA);
  stored.clear();
  mailer = createMockMailer();
  setMailer(mailer);
});
afterAll(() => setMailer(undefined));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, repairId: string) => ({ params: Promise.resolve({ id, repairId }) });
const photoCtx = (id: string, repairId: string, photoId: string) => ({ params: Promise.resolve({ id, repairId, photoId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
function formReq(fields: Record<string, string>, files: Array<{ field: string; bytes: Uint8Array; name: string; type: string }> = []) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append(f.field, new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
}
const jpegForm = (fields: Record<string, string> = {}) => formReq(fields, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]);

interface SeedOptions {
  state?: string;
  kind?: 'lease' | 'management';
  businessType?: string | null;
  caseKind?: string;
  contractStatus?: string;
  lessees?: string[];
  annex?: unknown[];
  withContract?: boolean;
  withUnit?: boolean;
  /**
   * 代管租賃案件的委託（MIL-245 的凍結規則：主辦組織的寫入要有有效的委託）。
   * `no_repair`（預設）：有效的委託，範圍不含修繕。`full`：有效的委託，範圍含修繕。`none`：沒有委託，案件被凍結。
   */
  mandate?: 'no_repair' | 'full' | 'none';
}

const ANNEX = [
  { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
  { movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
];

/** 在 orgA 建一個案件、合約與成員。出租人是 actAs 的帳號（TEST_PARTY_ID）。回傳案件、承租人的 party ID 與租賃單位。 */
async function seedCase(opts: SeedOptions = {}): Promise<{ caseId: string; lessees: Record<string, string>; unitId: string | null }> {
  const caseId = newUlid();
  const orgId = kit.orgA;
  const lessees: Record<string, string> = {};
  let unitId: string | null = null;
  await withTx({ kind: 'org', orgId }, async (tx) => {
    const kind = opts.kind ?? 'lease';
    await tx.query(
      kind === 'management'
        ? `INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`
        : opts.caseKind
          ? `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, $3, ${opts.businessType == null ? 'NULL' : `'${opts.businessType}'`}, '${opts.caseKind}', '某某路 3 樓')`
          : opts.businessType
            ? `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, '${opts.businessType}', '某某路 3 樓')`
            : `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '某某路 3 樓')`,
      [caseId, orgId, opts.state ?? 'active'],
    );
    if (opts.withUnit) {
      unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '修繕路由測試地址']);
      await tx.query(`UPDATE org.cases SET rental_unit_id = $2 WHERE id = $1`, [caseId, unitId]);
    }
    if (opts.withContract !== false && kind === 'lease') {
      const contractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
        contractId,
        orgId,
        caseId,
        opts.contractStatus ?? 'completed',
        JSON.stringify({ equipmentAnnex: opts.annex ?? ANNEX }),
      ]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    }
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    if (kind === 'lease') {
      for (const [i, email] of (opts.lessees ?? ['lessee1@example.com']).entries()) {
        const partyId = await findOrCreateParty(tx, email, `承租人${i + 1}`);
        await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
        lessees[email] = partyId;
      }
    }
  });
  if (opts.businessType === 'managed' && (opts.kind ?? 'lease') === 'lease' && !opts.caseKind && opts.mandate !== 'none') {
    const scopes = opts.mandate === 'full' ? ['repair', 'handover', 'rent_collection', 'deposit_management'] : ['handover', 'rent_collection', 'deposit_management'];
    const attached = await attachValidMandate(kit, { practiceOrgId: orgId, leaseCaseId: caseId, scopes });
    unitId = attached.granted.unitId;
  }
  return { caseId, lessees, unitId };
}

const asOrg = (orgId: string, partyId: string, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });

const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

const auditActions = () =>
  inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'repair.%' ORDER BY seq`)).rows.map((r) => r.action));

async function createRepair(caseId: string, body: Record<string, unknown> = { description: '水龍頭漏水' }): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await postCreate(jsonReq('POST', body), ids(caseId));
  expect(res.status).toBe(201);
  return (await json(res)).data;
}

const transition = (caseId: string, repairId: string, body: unknown) => postTransition(jsonReq('POST', body), rec(caseId, repairId));

/**
 * 直接寫一筆「已轉知屋主」。代管業者的轉知 route 只開給代管案件，而代管案件的處理（transition、照片、處理過程）要等 MIL-212 的委託事實載入器，
 * 所以要驗「轉知紀錄不能改狀態」，就在自管案件直接放一筆，再打處理的 route。
 */
async function insertForwarded(caseId: string): Promise<string> {
  const id = newUlid();
  await inA((tx) =>
    tx.query(
      `INSERT INTO org.repair_records (id, org_id, case_id, record_kind, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
       VALUES ($1, $2, $3, 'forwarded_to_owner', $4, 'host', '已轉知', '2026-11-20', $4)`,
      [id, kit.orgA, caseId, TEST_PARTY_ID],
    ),
  );
  return id;
}

describe('POST /api/cases/[id]/repairs：主辦組織登錄修繕紀錄', () => {
  it('201：已報修，報修人是登錄的人（host），沒有費用與付款方，寫稽核', async () => {
    const { caseId } = await seedCase();
    const view = await createRepair(caseId, { description: '水龍頭漏水', location: '廚房' });
    expect(view.record).toMatchObject({
      caseId,
      kind: 'repair',
      state: 'reported',
      reporterPartyId: TEST_PARTY_ID,
      reporterRelation: 'host',
      reportChannel: 'platform',
      description: '水龍頭漏水',
      location: '廚房',
      annexRow: null,
      cost: null,
      payer: null,
      handlerPartyId: null,
    });
    expect(view.record.reportedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(view.photos).toEqual([]);
    expect(view.internalNotes).toEqual([]);
    expect(await auditActions()).toEqual(['repair.create']);
  });

  it('租賃單位：從案件複製，之後不再變', async () => {
    const { caseId, unitId } = await seedCase({ withUnit: true });
    const view = await createRepair(caseId);
    expect(view.record.rentalUnitId).toBe(unitId);
  });

  it('連結設備附件列：快照那一列（含修繕責任），列序號是合約凍結陣列的 0 起算索引', async () => {
    const { caseId } = await seedCase();
    const view = await createRepair(caseId, { description: '冰箱不冷', annexRowNo: 1 });
    expect(view.record.annexRow).toEqual({ rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' });
    const again = (await json(await getOne(getReq(), rec(caseId, view.record.id)))).data;
    expect(again.record.annexRow).toEqual({ rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' });
  });

  it('設備附件沒有這一列：400 unknown_annex_row。合約還沒完成：409 no_completed_contract', async () => {
    const { caseId } = await seedCase();
    const res = await postCreate(jsonReq('POST', { description: 'x', annexRowNo: 5 }), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('unknown_annex_row');
    const pending = await seedCase({ contractStatus: 'draft' });
    const res2 = await postCreate(jsonReq('POST', { description: 'x', annexRowNo: 0 }), ids(pending.caseId));
    expect(res2.status).toBe(409);
    expect((await json(res2)).code).toBe('no_completed_contract');
    // 不連結設備附件時，合約還沒完成也能登錄
    expect((await postCreate(jsonReq('POST', { description: 'x' }), ids(pending.caseId))).status).toBe(201);
  });

  it('指定報修人：必須是案件目前有效的承租人，記為承租人關係與指定的管道', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const view = await createRepair(caseId, { description: '電話報修', channel: 'phone', reportedOn: '2026-11-20', reporterPartyId: lessees['b@example.com'] });
    expect(view.record).toMatchObject({ reporterPartyId: lessees['b@example.com'], reporterRelation: 'co_lessee', reportChannel: 'phone', reportedOn: '2026-11-20', reporterName: '承租人2' });
    const bad = await postCreate(jsonReq('POST', { description: 'x', reporterPartyId: newUlid() }), ids(caseId));
    expect(bad.status).toBe(400);
    expect((await json(bad)).code).toBe('unknown_reporter');
    const lessorAsReporter = await postCreate(jsonReq('POST', { description: 'x', reporterPartyId: TEST_PARTY_ID }), ids(caseId));
    expect(lessorAsReporter.status).toBe(400);
  });

  it.each([
    ['包租案件', { caseKind: 'master_lease', businessType: null }],
    ['轉租案件', { caseKind: 'sublease', businessType: null }],
  ])('%s：主辦組織（包租業）處理', async (_label, seed) => {
    const { caseId } = await seedCase(seed);
    expect((await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId))).status).toBe(201);
  });

  it('租賃代管案件沒有生效中的委託：代管業者不能處理修繕，回應與案件不存在逐位元相同（範圍含與不含修繕的對照在 on-behalf.route.test.ts）', async () => {
    const { caseId } = await seedCase({ businessType: 'managed', mandate: 'none' });
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('委託管理案件沒有承租人，不適用（動作表擋下，回案件不存在）', async () => {
    const { caseId } = await seedCase({ kind: 'management' });
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('案件不在營運中（草稿、結案）：寫入被擋下', async () => {
    for (const state of ['draft', 'closed']) {
      const { caseId } = await seedCase({ state });
      expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId))), state).toEqual(NOT_FOUND);
    }
    for (const state of ['move_out', 'settling']) {
      const { caseId } = await seedCase({ state });
      expect((await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId))).status, state).toBe(201);
    }
  });

  it('權限：viewer 被拒，別的組織被拒，承租人身分被拒，ID 格式錯誤與案件不存在同一個回應', async () => {
    const { caseId } = await seedCase();
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, requestId: 't' });
    expect((await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId))).status).toBe(403);
    actAs(kit.orgA);
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids('not-a-ulid')))).toEqual(NOT_FOUND);
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(newUlid())))).toEqual(NOT_FOUND);
    expect(await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.repair_records`)).rows)).toEqual([]);
  });

  it('輸入錯誤：400', async () => {
    const { caseId } = await seedCase();
    for (const body of [{}, { description: '' }, { description: 'x', state: 'completed' }, { description: 'x', cost: 100 }, { description: 'x', annexRowNo: -1 }]) {
      expect((await postCreate(jsonReq('POST', body), ids(caseId))).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('POST /api/cases/[id]/repairs/[repairId]/transition：狀態轉移', () => {
  it('開始處理：處理中，處理者是呼叫的人，寫稽核', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const res = await transition(caseId, id, { type: 'start' });
    expect(res.status).toBe(200);
    const record = (await json(res)).data.record;
    expect(record).toMatchObject({ state: 'in_progress', handlerPartyId: TEST_PARTY_ID, handlerName: '路由測試帳號' });
    expect(record.startedAt).not.toBeNull();
    expect(await auditActions()).toEqual(['repair.create', 'repair.start']);
  });

  it('完成：費用得為 0，付款方、完成日、墊付人與償還方式都記下，稽核只放費用與付款方', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const res = await transition(caseId, id, {
      type: 'complete',
      cost: 0,
      payer: 'lessee',
      repairedBy: '王師傅水電行',
      advancedBy: 'lessee',
      settlementMethod: 'rent_deduction',
      settlementOn: '2099-12-31',
    });
    expect(res.status).toBe(200);
    const record = (await json(res)).data.record;
    expect(record).toMatchObject({
      state: 'completed',
      cost: 0,
      payer: 'lessee',
      repairedBy: '王師傅水電行',
      advancedBy: 'lessee',
      settlementMethod: 'rent_deduction',
      settlementOn: '2099-12-31',
      handlerPartyId: TEST_PARTY_ID,
    });
    expect(record.completedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(record.completedAt).not.toBeNull();
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'repair.complete'`)).rows);
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toEqual({ caseId, cost: 0, payer: 'lessee' });
  });

  it('完成時缺費用或付款方、費用不合法：422，狀態不變', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ type: 'complete', payer: 'lessor' }, 'cost_required'],
      [{ type: 'complete', cost: 100 }, 'payer_required'],
      [{ type: 'complete', cost: -1, payer: 'lessor' }, 'invalid_cost'],
      [{ type: 'complete', cost: 10.5, payer: 'lessor' }, 'invalid_cost'],
      [{ type: 'complete', cost: '100', payer: 'lessor' }, 'invalid_cost'],
      [{ type: 'complete', cost: 100, payer: 'agency' }, 'invalid_payer'],
    ];
    for (const [body, code] of cases) {
      const res = await transition(caseId, id, body);
      expect({ body, status: res.status, code: (await json(res)).code }).toEqual({ body, status: 422, code });
    }
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.record.state).toBe('reported');
  });

  it('完成日不得早於報修日', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId, { description: 'x', reportedOn: '2026-11-20' })).record.id;
    const res = await transition(caseId, id, { type: 'complete', cost: 1, payer: 'lessor', completedOn: '2026-11-19' });
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe('completed_before_reported');
    expect((await transition(caseId, id, { type: 'complete', cost: 1, payer: 'lessor', completedOn: '2026-11-20' })).status).toBe(200);
  });

  it('取消：未完成的紀錄得取消，可以附原因', async () => {
    const { caseId } = await seedCase();
    const a = (await createRepair(caseId)).record.id;
    const b = (await createRepair(caseId)).record.id;
    await transition(caseId, b, { type: 'start' });
    for (const id of [a, b]) {
      const res = await transition(caseId, id, { type: 'cancel', reason: '房客自己修好了' });
      expect(res.status).toBe(200);
      expect((await json(res)).data.record).toMatchObject({ state: 'cancelled', cancelReason: '房客自己修好了' });
    }
  });

  it('只能往前：開始兩次、完成後再開始、完成後取消、取消後完成，都是 409', async () => {
    const { caseId } = await seedCase();
    const a = (await createRepair(caseId)).record.id;
    await transition(caseId, a, { type: 'start' });
    expect((await transition(caseId, a, { type: 'start' })).status).toBe(409);
    await transition(caseId, a, { type: 'complete', cost: 500, payer: 'owner' });
    for (const body of [{ type: 'start' }, { type: 'cancel' }, { type: 'complete', cost: 1, payer: 'lessor' }]) {
      const res = await transition(caseId, a, body);
      expect({ body, status: res.status, code: (await json(res)).code }).toEqual({ body, status: 409, code: 'invalid_transition' });
    }
    const b = (await createRepair(caseId)).record.id;
    await transition(caseId, b, { type: 'cancel' });
    expect((await transition(caseId, b, { type: 'complete', cost: 1, payer: 'lessor' })).status).toBe(409);
  });

  it('完成與取消之後整列不得修改：處理過程、照片都 409', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    await transition(caseId, id, { type: 'complete', cost: 0, payer: 'lessor' });
    const patch = await patchDetails(jsonReq('PATCH', { lessorResponse: '改' }), rec(caseId, id));
    expect(patch.status).toBe(409);
    expect((await json(patch)).code).toBe('immutable');
    stored.clear();
    const photo = await postPhoto(jpegForm(), rec(caseId, id));
    expect(photo.status).toBe(409);
    expect(stored.size).toBe(0);
  });

  it('輸入錯誤 400。不存在的紀錄、別案件的紀錄 404', async () => {
    const { caseId } = await seedCase();
    const other = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    for (const body of [{}, { type: 'reopen' }, { type: 'start', cost: 1 }, { type: 'complete', cost: 1, payer: 'lessor', completedOn: '2026-02-30' }]) {
      expect((await transition(caseId, id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await transition(caseId, newUlid(), { type: 'start' })).status).toBe(404);
    expect((await transition(other.caseId, id, { type: 'start' })).status).toBe(404);
    expect((await transition(caseId, 'nope', { type: 'start' })).status).toBe(404);
  });

  it('權限：viewer 與別的組織被拒', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await transition(caseId, id, { type: 'start' }))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await transition(caseId, id, { type: 'start' }))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.record.state).toBe('reported');
  });
});

describe('PATCH /api/cases/[id]/repairs/[repairId]：處理過程的欄位', () => {
  it('記下通知、催告、期限、回應、影響範圍，平台不判斷期限是否相當，稽核只放欄位名稱', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const res = await patchDetails(
      jsonReq('PATCH', {
        liabilityBasis: 'annex_item',
        lessorNotifiedOn: '2026-11-20',
        lessorNotifiedVia: 'phone',
        demandOn: '2026-11-22',
        demandVia: 'registered_letter',
        demandDeadline: '2026-11-23',
        lessorResponse: '屋主說下週處理',
        lessorRespondedOn: '2026-11-24',
        entryNoticeOn: '2026-11-25',
        impactScope: '廚房不能使用',
        impactFrom: '2026-11-20',
        lesseeTerminatedOn: null,
      }),
      rec(caseId, id),
    );
    expect(res.status).toBe(200);
    expect((await json(res)).data.record).toMatchObject({
      liabilityBasis: 'annex_item',
      lessorNotifiedOn: '2026-11-20',
      demandOn: '2026-11-22',
      demandDeadline: '2026-11-23',
      lessorResponse: '屋主說下週處理',
      impactScope: '廚房不能使用',
      lesseeTerminatedOn: null,
    });
    const audit = await inA(async (tx) => (await tx.query<{ payload: { fields: string[] } }>(`SELECT payload FROM audit.events WHERE action = 'repair.update'`)).rows);
    expect(audit[0].payload.fields).toContain('demandDeadline');
    expect(JSON.stringify(audit[0].payload)).not.toContain('屋主說下週處理');
  });

  it('期限早於催告日：422。報修內容、費用、狀態不是能改的欄位：400', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    await patchDetails(jsonReq('PATCH', { demandOn: '2026-11-22' }), rec(caseId, id));
    const res = await patchDetails(jsonReq('PATCH', { demandDeadline: '2026-11-21' }), rec(caseId, id));
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe('inconsistent_dates');
    for (const body of [{ description: '改' }, { cost: 1 }, { state: 'completed' }, { payer: 'lessor' }, {}]) {
      expect((await patchDetails(jsonReq('PATCH', body), rec(caseId, id))).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('處理中的紀錄仍能改。不存在的紀錄 404', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    await transition(caseId, id, { type: 'start' });
    expect((await patchDetails(jsonReq('PATCH', { lessorResponse: '處理中' }), rec(caseId, id))).status).toBe(200);
    expect((await patchDetails(jsonReq('PATCH', { lessorResponse: 'x' }), rec(caseId, newUlid()))).status).toBe(404);
  });
});

describe('照片', () => {
  it('上傳：寫進 FileStore，key 含 org_id，只存 key 與 SHA-256，回應沒有 key，稽核不放檔名', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const res = await postPhoto(jpegForm({ caption: '漏水處' }), rec(caseId, id));
    expect(res.status).toBe(201);
    const photo = (await json(res)).data;
    expect(photo).toMatchObject({ recordId: id, caption: '漏水處', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: JPEG.byteLength });
    expect(JSON.stringify(photo)).not.toContain('org/');
    expect([...stored.keys()]).toHaveLength(1);
    expect([...stored.keys()][0]).toMatch(new RegExp(`^org/${kit.orgA}/repair/${id}/[0-9A-Z]{26}\\.jpg$`));
    const row = (await inA((tx) => tx.query<{ object_key: string; sha256: string }>(`SELECT object_key, sha256 FROM org.repair_photos WHERE id = $1`, [photo.id]))).rows[0];
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'repair.photo_add'`)).rows);
    expect(JSON.stringify(audit[0].payload)).not.toContain('a.jpg');
  });

  it('不是 JPEG 或 PNG、沒帶檔案、說明太長：400，不寫檔', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    expect((await postPhoto(formReq({}, [{ field: 'photo', bytes: new Uint8Array([1, 2, 3]), name: 'a.gif', type: 'image/gif' }]), rec(caseId, id))).status).toBe(400);
    expect((await postPhoto(formReq({ caption: 'x' }), rec(caseId, id))).status).toBe(400);
    expect((await postPhoto(jpegForm({ caption: 'a'.repeat(201) }), rec(caseId, id))).status).toBe(400);
    expect(stored.size).toBe(0);
  });

  it('每筆紀錄最多 20 張，第 21 張 409 且不寫檔', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    for (let i = 0; i < 20; i += 1) expect((await postPhoto(jpegForm(), rec(caseId, id))).status).toBe(201);
    stored.clear();
    const res = await postPhoto(jpegForm(), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('too_many');
    expect(stored.size).toBe(0);
  });

  it('已轉知屋主的紀錄沒有照片（409）；不存在的紀錄 404，都不寫檔', async () => {
    const { caseId } = await seedCase();
    const forward = await insertForwarded(caseId);
    const res = await postPhoto(jpegForm(), rec(caseId, forward));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_a_repair');
    expect((await postPhoto(jpegForm(), rec(caseId, newUlid()))).status).toBe(404);
    expect(stored.size).toBe(0);
  });

  it('下載：先 authorize()，再讀 FileStore 並核對 SHA-256。內容被換掉時 404', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const photo = (await json(await postPhoto(jpegForm(), rec(caseId, id)))).data.id as string;
    const res = await getPhoto(getReq(), photoCtx(caseId, id, photo));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
    // 換掉檔案內容：SHA-256 不符，不提供下載
    const key = [...stored.keys()][0];
    stored.set(key, new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9]));
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
  });

  it('下載：別的組織、別案件的 ID、不存在的照片都是 404', async () => {
    const { caseId } = await seedCase();
    const other = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const photo = (await json(await postPhoto(jpegForm(), rec(caseId, id)))).data.id as string;
    expect((await getPhoto(getReq(), photoCtx(caseId, id, newUlid()))).status).toBe(404);
    expect((await getPhoto(getReq(), photoCtx(other.caseId, id, photo))).status).toBe(404);
    asOrg(kit.orgB, newUlid());
    expect(await snap(await getPhoto(getReq(), photoCtx(caseId, id, photo)))).toEqual(NOT_FOUND);
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, requestId: 't' });
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(403);
  });
});

describe('內部備註', () => {
  it('出租方新增與讀取。完成之後仍能新增。稽核不放內容', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    const res = await postNote(jsonReq('POST', { body: '廠商報價 3000，等屋主點頭' }), rec(caseId, id));
    expect(res.status).toBe(201);
    expect((await json(res)).data).toMatchObject({ recordId: id, authorName: '路由測試帳號', body: '廠商報價 3000，等屋主點頭' });
    await transition(caseId, id, { type: 'complete', cost: 3000, payer: 'owner' });
    expect((await postNote(jsonReq('POST', { body: '完工後補記' }), rec(caseId, id))).status).toBe(201);
    const view = (await json(await getOne(getReq(), rec(caseId, id)))).data;
    expect(view.internalNotes.map((n: { body: string }) => n.body)).toEqual(['廠商報價 3000，等屋主點頭', '完工後補記']);
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'repair.note_add'`)).rows);
    expect(JSON.stringify(audit)).not.toContain('廠商報價');
  });

  it('輸入錯誤 400，不存在的紀錄 404，viewer 與別的組織被拒', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    expect((await postNote(jsonReq('POST', { body: '  ' }), rec(caseId, id))).status).toBe(400);
    expect((await postNote(jsonReq('POST', { body: 'x', extra: 1 }), rec(caseId, id))).status).toBe(400);
    expect((await postNote(jsonReq('POST', { body: 'x' }), rec(caseId, newUlid()))).status).toBe(404);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await postNote(jsonReq('POST', { body: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await postNote(jsonReq('POST', { body: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
  });
});

describe('POST /api/cases/[id]/repair-forwards：已轉知屋主', () => {
  it('代管案件：代管業者記一筆，狀態固定已報修，轉知日是今天，寫稽核', async () => {
    const { caseId } = await seedCase({ businessType: 'managed' });
    const res = await postForward(jsonReq('POST', { description: '房客說浴室漏水', lessorNotifiedVia: 'phone', lessorResponse: '屋主說下週找師傅' }), ids(caseId));
    expect(res.status).toBe(201);
    const record = (await json(res)).data.record;
    expect(record).toMatchObject({
      kind: 'forwarded_to_owner',
      state: 'reported',
      lessorNotifiedVia: 'phone',
      lessorResponse: '屋主說下週找師傅',
      reporterRelation: 'host',
      handlerPartyId: null,
      cost: null,
    });
    expect(record.lessorNotifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await auditActions()).toEqual(['repair.forward']);
  });

  it('轉知紀錄不能改狀態，也不能改處理過程（409 not_a_repair）', async () => {
    const { caseId } = await seedCase();
    const forward = await insertForwarded(caseId);
    for (const body of [{ type: 'start' }, { type: 'cancel' }, { type: 'complete', cost: 0, payer: 'owner' }]) {
      const t = await transition(caseId, forward, body);
      expect({ body, status: t.status, code: (await json(t)).code }).toEqual({ body, status: 409, code: 'not_a_repair' });
    }
    const patch = await patchDetails(jsonReq('PATCH', { lessorResponse: '改' }), rec(caseId, forward));
    expect(patch.status).toBe(409);
    expect((await json(patch)).code).toBe('not_a_repair');
  });

  it('委託範圍不含修繕時，代管業者不能處理修繕，仍能記轉知', async () => {
    const { caseId } = await seedCase({ businessType: 'managed' });
    expect(await snap(await postCreate(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    expect((await postForward(jsonReq('POST', { description: 'x' }), ids(caseId))).status).toBe(201);
  });

  it('委託無效（沒有生效中的委託）時，連記轉知也被凍結，回應與案件不存在逐位元相同（MIL-245）', async () => {
    const { caseId } = await seedCase({ businessType: 'managed', mandate: 'none' });
    expect(await snap(await postForward(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postForward(jsonReq('POST', { description: 'x' }), ids(newUlid())))).toEqual(NOT_FOUND);
    expect(await auditActions()).toEqual([]);
  });

  it('可以指向同一個案件的修繕紀錄；指向不存在、別案件或另一筆轉知紀錄是 400', async () => {
    const { caseId, unitId } = await seedCase({ businessType: 'managed' });
    const other = await seedCase({ businessType: 'managed' });
    // 代管案件的修繕紀錄由承租人報修，這裡直接寫一筆來當被指向的對象。紀錄的租賃單位必須與案件相同（觸發器）
    const repairId = newUlid();
    const otherRepairId = newUlid();
    await inA(async (tx) => {
      for (const [id, c, unit] of [[repairId, caseId, unitId], [otherRepairId, other.caseId, other.unitId]] as const) {
        await tx.query(
          `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, $5, 'host', '承租人報修', $5)`,
          [id, kit.orgA, c, unit, TEST_PARTY_ID],
        );
      }
    });
    const ok = await postForward(jsonReq('POST', { description: '已轉知', relatedRecordId: repairId }), ids(caseId));
    expect(ok.status).toBe(201);
    const okRecord = (await json(ok)).data.record;
    expect(okRecord.relatedRecordId).toBe(repairId);
    const forwardId = okRecord.id as string;
    for (const relatedRecordId of [newUlid(), otherRepairId, forwardId]) {
      const res = await postForward(jsonReq('POST', { description: 'x', relatedRecordId }), ids(caseId));
      expect({ relatedRecordId, status: res.status, code: (await json(res)).code }).toEqual({ relatedRecordId, status: 400, code: 'unknown_related' });
    }
  });

  it('只有代管案件的主辦組織能記：自管、包租、轉租的主辦組織、viewer、別的組織都被拒', async () => {
    for (const seed of [{}, { caseKind: 'master_lease', businessType: null }, { caseKind: 'sublease', businessType: null }]) {
      const { caseId } = await seedCase(seed);
      expect(await snap(await postForward(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    }
    const { caseId } = await seedCase({ businessType: 'managed' });
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await postForward(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await postForward(jsonReq('POST', { description: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('輸入錯誤 400', async () => {
    const { caseId } = await seedCase({ businessType: 'managed' });
    for (const body of [{}, { description: '' }, { description: 'x', state: 'completed' }, { description: 'x', lessorNotifiedOn: '2026-02-30' }]) {
      expect((await postForward(jsonReq('POST', body), ids(caseId))).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('讀取與不洩漏', () => {
  it('列表：新的在前，含轉知紀錄與照片清單。別案件的紀錄不出現', async () => {
    const { caseId } = await seedCase();
    const other = await seedCase();
    const first = (await createRepair(caseId, { description: '第一筆' })).record.id;
    const second = (await createRepair(caseId, { description: '第二筆' })).record.id;
    await postPhoto(jpegForm(), rec(caseId, first));
    await createRepair(other.caseId);
    const list = (await json(await getList(getReq(), ids(caseId)))).data as Array<{ record: { id: string }; photos: unknown[] }>;
    expect(list.map((v) => v.record.id)).toEqual([second, first]);
    expect(list[1].photos).toHaveLength(1);
  });

  it('別的組織讀不到、寫不到', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    asOrg(kit.orgB, newUlid());
    expect(await snap(await getList(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await getOne(getReq(), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await patchDetails(jsonReq('PATCH', { lessorResponse: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await transition(caseId, id, { type: 'cancel' }))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.record.state).toBe('reported');
  });

  it('屋主（別的組織、出租人關係）：讀得到紀錄與費用，但內部備註是 null，也寫不進去（F2）', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    await postNote(jsonReq('POST', { body: '內部記事只給主辦組織' }), rec(caseId, id));
    const photo = (await json(await postPhoto(jpegForm(), rec(caseId, id)))).data.id as string;
    await transition(caseId, id, { type: 'complete', cost: 3200, payer: 'lessor' });
    // 主辦組織自己讀得到內部備註
    expect((await json(await getList(getReq(), ids(caseId)))).data[0].internalNotes).toHaveLength(1);
    // TEST_PARTY_ID 是案件的出租人關係。以別的組織的身分呼叫，等於屋主以自己的組織讀業者的案件
    asOrg(kit.orgB, TEST_PARTY_ID);
    const listRes = await getList(getReq(), ids(caseId));
    const listText = await listRes.clone().text();
    const list = (await json(listRes)).data;
    expect(list).toHaveLength(1);
    expect(list[0].internalNotes).toBeNull();
    expect(listText).not.toContain('內部記事只給主辦組織');
    expect(list[0].record).toMatchObject({ cost: 3200, payer: 'lessor' });
    const oneRes = await getOne(getReq(), rec(caseId, id));
    expect((await json(oneRes.clone())).data.internalNotes).toBeNull();
    expect(await oneRes.text()).not.toContain('內部記事只給主辦組織');
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(200);
    expect(await snap(await patchDetails(jsonReq('PATCH', { lessorResponse: '偷改' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await transition(caseId, id, { type: 'cancel' }))).toEqual(NOT_FOUND);
    expect(await snap(await postNote(jsonReq('POST', { body: '偷寫' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await postCreate(jsonReq('POST', { description: '偷建' }), ids(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.record.lessorResponse).toBe('');
  });

  it('承租人（以案件成員身分讀）：沒有內部備註，費用、付款方、墊付人、償還方式與日期被濾掉（F4）', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['lessee1@example.com', 'co@example.com'] });
    const lessorPaid = (await createRepair(caseId, { description: '出租人付款' })).record.id;
    await postNote(jsonReq('POST', { body: '承租人不得看到的備註' }), rec(caseId, lessorPaid));
    await transition(caseId, lessorPaid, {
      type: 'complete',
      cost: 4800,
      payer: 'lessor',
      advancedBy: 'lessor',
      settlementMethod: 'reimbursement',
      settlementOn: '2099-12-31',
      repairedBy: '甲水電',
    });
    const lessorRecord = (await json(await getOne(getReq(), rec(caseId, lessorPaid)))).data.record;
    expect(lessorRecord).toMatchObject({ cost: 4800, payer: 'lessor', advancedBy: 'lessor', settlementMethod: 'reimbursement', settlementOn: '2099-12-31' });

    for (const email of ['lessee1@example.com', 'co@example.com']) {
      asOrg(kit.orgB, lessees[email]);
      const res = await getList(getReq(), ids(caseId));
      const text = await res.clone().text();
      const view = (await json(res)).data[0];
      // 承租人讀到的是白名單形狀（MIL-141）：沒有 internalNotes 欄位，也沒有別人的 party ID
      expect(view.internalNotes).toBeUndefined();
      expect(text).not.toContain('承租人不得看到的備註');
      for (const key of ['reporterPartyId', 'createdByPartyId', 'handlerPartyId', 'rentalUnitId']) expect(view.record).not.toHaveProperty(key);
      expect(view.record.reportedByMe).toBe(false);
      for (const partyId of [TEST_PARTY_ID, ...Object.values(lessees)]) expect(text).not.toContain(partyId);
      expect(view.record).toMatchObject({ state: 'completed', cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null });
      expect(text).not.toContain('4800');
      expect(text).not.toContain('2099-12-31');
      const one = (await json(await getOne(getReq(), rec(caseId, lessorPaid)))).data;
      expect(one.record).toMatchObject({ cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null });
      expect(one.internalNotes).toBeUndefined();
      expect(one.record).not.toHaveProperty('reporterPartyId');
      const meta = (await json(await getList(getReq(), ids(caseId)))).meta;
      expect(meta).toEqual({ canManage: false, canForward: false, canOwnerHandle: false });
    }
    actAs(kit.orgA);
  });

  it('承租人：付款方是承租人，或墊付人是承租人時照實回傳費用（民法第 430 條，F4 例外）', async () => {
    const { caseId, lessees } = await seedCase();
    const paidByLessee = (await createRepair(caseId, { description: '承租人付款' })).record.id;
    await transition(caseId, paidByLessee, { type: 'complete', cost: 1500, payer: 'lessee' });
    const advancedByLessee = (await createRepair(caseId, { description: '承租人墊付' })).record.id;
    await transition(caseId, advancedByLessee, { type: 'complete', cost: 2600, payer: 'lessor', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2099-01-31' });
    const ownerPaid = (await createRepair(caseId, { description: '屋主付款' })).record.id;
    await transition(caseId, ownerPaid, { type: 'complete', cost: 900, payer: 'owner' });
    asOrg(kit.orgB, lessees['lessee1@example.com']);
    const byId = new Map(((await json(await getList(getReq(), ids(caseId)))).data as Array<{ record: Record<string, unknown> }>).map((v) => [v.record.id as string, v.record]));
    expect(byId.get(paidByLessee)).toMatchObject({ cost: 1500, payer: 'lessee' });
    expect(byId.get(advancedByLessee)).toMatchObject({ cost: 2600, payer: 'lessor', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2099-01-31' });
    expect(byId.get(ownerPaid)).toMatchObject({ cost: null, payer: null });
    actAs(kit.orgA);
  });

  it('承租人（以案件成員身分讀）：列表與單筆都經白名單形狀，reportedByMe 依登入者而定，主辦組織的回應不變（MIL-141）', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['lessee1@example.com', 'co@example.com'] });
    const reportedByCo = (await createRepair(caseId, { description: '共同承租人報的', channel: 'phone', reporterPartyId: lessees['co@example.com'] })).record.id;
    // 主辦組織讀：仍是完整形狀，含報修人的 party ID 與內部備註
    const hostView = (await json(await getOne(getReq(), rec(caseId, reportedByCo)))).data;
    expect(hostView.record.reporterPartyId).toBe(lessees['co@example.com']);
    expect(hostView.internalNotes).not.toBeNull();

    const cases: Array<[string, boolean]> = [
      ['lessee1@example.com', false],
      ['co@example.com', true],
    ];
    for (const [email, mine] of cases) {
      asOrg(kit.orgB, lessees[email]);
      const listRes = await getList(getReq(), ids(caseId));
      const listText = await listRes.clone().text();
      const listed = (await json(listRes)).data[0];
      expect(listed.record.reportedByMe).toBe(mine);
      const oneRes = await getOne(getReq(), rec(caseId, reportedByCo));
      const oneText = await oneRes.clone().text();
      const one = (await json(oneRes)).data;
      expect(one.record.reportedByMe).toBe(mine);
      for (const view of [listed, one]) {
        for (const key of ['reporterPartyId', 'createdByPartyId', 'handlerPartyId', 'rentalUnitId']) expect(view.record).not.toHaveProperty(key);
        expect(view).not.toHaveProperty('internalNotes');
      }
      for (const text of [listText, oneText]) {
        expect(text).not.toContain(TEST_PARTY_ID);
        expect(text).not.toContain('reporterPartyId');
      }
    }
    actAs(kit.orgA);
  });

  it('GET 列表帶 annexRows：合約凍結的設備附件列，序號、名稱、數量與修繕責任（F1）。合約未完成是空陣列', async () => {
    const { caseId } = await seedCase();
    const body = await json(await getList(getReq(), ids(caseId)));
    expect(body.annexRows).toEqual([
      { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
      { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
    ]);
    const draft = await seedCase({ contractStatus: 'draft' });
    expect((await json(await getList(getReq(), ids(draft.caseId)))).annexRows).toEqual([]);
    const none = await seedCase({ withContract: false });
    expect((await json(await getList(getReq(), ids(none.caseId)))).annexRows).toEqual([]);
    // 單筆 GET 不帶這兩個欄位
    const id = (await createRepair(caseId)).record.id;
    const one = await json(await getOne(getReq(), rec(caseId, id)));
    expect(one).not.toHaveProperty('annexRows');
    expect(one).not.toHaveProperty('meta');
  });

  it('GET 列表帶 meta：主辦組織 admin 與 staff 能寫，viewer、結案、屋主、別的組織不能（F3）', async () => {
    const { caseId } = await seedCase();
    const read = async () => (await json(await getList(getReq(), ids(caseId)))).meta;
    expect(await read()).toEqual({ canManage: true, canForward: false, canOwnerHandle: false });
    asOrg(kit.orgA, TEST_PARTY_ID, 'staff');
    expect(await read()).toEqual({ canManage: true, canForward: false, canOwnerHandle: false });
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await read()).toEqual({ canManage: false, canForward: false, canOwnerHandle: false });
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await read()).toEqual({ canManage: false, canForward: false, canOwnerHandle: false });
    actAs(kit.orgA);
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]));
    expect(await read()).toEqual({ canManage: false, canForward: false, canOwnerHandle: false });
  });

  it('GET 列表的 meta：代管案件的主辦組織在委託範圍不含修繕時不能處理但能轉知；委託無效時兩者都不能', async () => {
    const { caseId } = await seedCase({ businessType: 'managed' });
    expect((await json(await getList(getReq(), ids(caseId)))).meta).toEqual({ canManage: false, canForward: true, canOwnerHandle: false });
    const frozen = await seedCase({ businessType: 'managed', mandate: 'none' });
    expect((await json(await getList(getReq(), ids(frozen.caseId)))).meta).toEqual({ canManage: false, canForward: false, canOwnerHandle: false });
  });

  it('轉租案件的所有權人（owner 關係）讀不到', async () => {
    const { caseId } = await seedCase({ caseKind: 'sublease', businessType: null });
    await createRepair(caseId);
    const ownerParty = newUlid();
    await inA(async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner133@example.com', '所有權人')`, [ownerParty]);
      await insertCaseMember(tx, caseId, { partyId: ownerParty, relation: 'owner' }, PAST);
    });
    asOrg(kit.orgB, ownerParty);
    expect(await snap(await getList(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('承租人身分（party 脈絡）不能用主辦組織的 route（403）', async () => {
    const { caseId, lessees } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: lessees['lessee1@example.com'], requestId: 't' });
    expect((await getList(getReq(), ids(caseId))).status).toBe(403);
    expect((await getOne(getReq(), rec(caseId, id))).status).toBe(403);
    expect((await transition(caseId, id, { type: 'cancel' })).status).toBe(403);
  });

  it('結案後仍讀得到，寫入被拒', async () => {
    const { caseId } = await seedCase();
    const id = (await createRepair(caseId)).record.id;
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]));
    expect((await getList(getReq(), ids(caseId))).status).toBe(200);
    expect(await snap(await transition(caseId, id, { type: 'cancel' }))).toEqual(NOT_FOUND);
    expect(await snap(await postNote(jsonReq('POST', { body: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
  });
});

describe('countOpenRepairsByUnit：未完成修繕數（給屋主總覽）', () => {
  it('未完成是已報修與處理中，依租賃單位分組。已完成、已取消與轉知紀錄不算', async () => {
    const { caseId, unitId } = await seedCase({ withUnit: true, businessType: 'managed', caseKind: 'lease' });
    const self = await seedCase({ withUnit: true });
    // 代管案件的修繕紀錄直接寫入（代管業者的處理要等 MIL-212 的載入器）
    const insert = async (c: string, unit: string | null, state: string) => {
      const id = newUlid();
      await inA(async (tx) => {
        await tx.query(
          `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, created_by_party_id)
           VALUES ($1, $2, $3, $4, $5, 'host', '報修', $5)`,
          [id, kit.orgA, c, unit, TEST_PARTY_ID],
        );
        if (state === 'in_progress') await tx.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now() WHERE id = $1`, [id]);
        if (state === 'completed')
          await tx.query(
            `UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = (now() AT TIME ZONE 'Asia/Taipei')::date, cost = 0, payer = 'lessor' WHERE id = $1`,
            [id],
          );
        if (state === 'cancelled') await tx.query(`UPDATE org.repair_records SET state = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);
      });
      return id;
    };
    await insert(caseId, unitId, 'reported');
    await insert(caseId, unitId, 'in_progress');
    await insert(caseId, unitId, 'completed');
    await insert(caseId, unitId, 'cancelled');
    await postForward(jsonReq('POST', { description: '已轉知' }), ids(caseId));
    await createRepair(self.caseId);
    const counts = await inA((tx) => countOpenRepairsByUnit(tx));
    expect(counts).toEqual({ [unitId!]: 2, [self.unitId!]: 1 });
    expect(await inA((tx) => countOpenRepairsByUnit(tx, [self.unitId!]))).toEqual({ [self.unitId!]: 1 });
    expect(await inA((tx) => countOpenRepairsByUnit(tx, []))).toEqual({});
  });

  it('別的組織數不到。屋主以自己的組織加 party（出租人關係）數得到那個案件的，其他案件數不到', async () => {
    const { caseId, unitId } = await seedCase({ withUnit: true });
    const other = await seedCase({ withUnit: true });
    await createRepair(caseId);
    await createRepair(other.caseId);
    // other 案件的出租人是同一個 TEST_PARTY_ID，所以另建一個只屬於 caseId 的屋主
    const ownerParty = newUlid();
    await inA(async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-count@example.com', '屋主')`, [ownerParty]);
      await insertCaseMember(tx, caseId, { partyId: ownerParty, relation: 'lessor' }, PAST);
    });
    // 自管租賃的出租人是主辦組織自己的人：要還是主辦組織的成員，成員列才算數（migration 0610）
    await joinOrg(kit, kit.orgA, ownerParty);
    await joinOrg(kit, kit.orgB, ownerParty);
    expect(await withTx({ kind: 'org', orgId: kit.orgB }, (tx) => countOpenRepairsByUnit(tx))).toEqual({});
    expect(await withTx({ kind: 'org', orgId: kit.orgB, partyId: newUlid() }, (tx) => countOpenRepairsByUnit(tx))).toEqual({});
    expect(await withTx({ kind: 'org', orgId: kit.orgB, partyId: ownerParty }, (tx) => countOpenRepairsByUnit(tx))).toEqual({ [unitId!]: 1 });
  });
});

// --- #1036：R3、R4、R6 ----------------------------------------------------------------------------------------------

/** 直接寫一筆承租人報修的紀錄（代管業者的處理被擋時，用它準備「已有紀錄」的情境）。 */
async function insertReported(caseId: string, reporterPartyId: string, unitId: string | null): Promise<string> {
  const id = newUlid();
  await inA((tx) =>
    tx.query(
      `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, created_by_party_id)
       VALUES ($1, $2, $3, $5, $4, 'lessee', '承租人報修', $4)`,
      [id, kit.orgA, caseId, reporterPartyId, unitId],
    ),
  );
  return id;
}

describe('R3：修繕的狀態規則（#1036）', () => {
  it('已報修的紀錄可以不經處理中直接完成或取消；完成必須同時有費用與付款方，費用 0 合法', async () => {
    const { caseId } = await seedCase();
    const a = (await createRepair(caseId)).record.id;
    expect((await transition(caseId, a, { type: 'complete', cost: 0, payer: 'lessor' })).status).toBe(200);
    const b = (await createRepair(caseId)).record.id;
    expect((await transition(caseId, b, { type: 'complete', payer: 'lessor' })).status).toBe(422);
    expect((await transition(caseId, b, { type: 'complete', cost: 0 })).status).toBe(422);
    expect((await transition(caseId, b, { type: 'cancel' })).status).toBe(200);
    expect(await inA(async (tx) => (await tx.query<{ state: string; cost: number | null }>(`SELECT state, cost FROM org.repair_records WHERE id = $1`, [a])).rows[0])).toEqual({ state: 'completed', cost: 0 });
  });

  it('沒有任何 API 能讓狀態倒退：已完成、已取消、處理中的紀錄都回不到已報修', async () => {
    const { caseId } = await seedCase();
    const done = (await createRepair(caseId)).record.id;
    await transition(caseId, done, { type: 'complete', cost: 0, payer: 'owner' });
    const cancelled = (await createRepair(caseId)).record.id;
    await transition(caseId, cancelled, { type: 'cancel' });
    const working = (await createRepair(caseId)).record.id;
    await transition(caseId, working, { type: 'start' });
    for (const id of [done, cancelled, working]) {
      expect((await patchDetails(jsonReq('PATCH', { state: 'reported' }), rec(caseId, id))).status).toBe(400);
    }
    const states = await inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.repair_records ORDER BY id`)).rows.map((r) => r.state));
    expect(states).toEqual(['completed', 'cancelled', 'in_progress']);
  });

  it('代管案件、委託範圍不含修繕：業者能讀，不能處理（狀態、備註、照片、處理過程），能記已轉知屋主', async () => {
    const { caseId, lessees, unitId } = await seedCase({ businessType: 'managed' });
    const repairId = await insertReported(caseId, lessees['lessee1@example.com'], unitId);
    const list = await getList(getReq(), ids(caseId));
    expect(list.status).toBe(200);
    const body = await json(list);
    expect(body.data.map((v: any) => v.record.id)).toEqual([repairId]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(body.meta).toEqual({ canManage: false, canForward: true, canOwnerHandle: false });
    expect((await getOne(getReq(), rec(caseId, repairId))).status).toBe(200);
    for (const res of [
      await transition(caseId, repairId, { type: 'start' }),
      await transition(caseId, repairId, { type: 'cancel' }),
      await patchDetails(jsonReq('PATCH', { impactScope: 'x' }), rec(caseId, repairId)),
      await postNote(jsonReq('POST', { body: 'x' }), rec(caseId, repairId)),
      await postPhoto(jpegForm(), rec(caseId, repairId)),
    ]) {
      expect(await snap(res)).toEqual(NOT_FOUND);
    }
    const forward = await postForward(jsonReq('POST', { description: '已通知屋主', relatedRecordId: repairId }), ids(caseId));
    expect(forward.status).toBe(201);
    expect(await auditActions()).toEqual(['repair.forward']);
    expect(await inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.repair_records WHERE id = $1`, [repairId])).rows[0].state)).toBe('reported');
  });

  it('代管案件、委託範圍含修繕：業者能處理，完成時費用 0 合法，稽核標示代操作', async () => {
    const { caseId } = await seedCase({ businessType: 'managed', mandate: 'full' });
    const id = (await createRepair(caseId)).record.id;
    const res = await transition(caseId, id, { type: 'complete', cost: 0, payer: 'owner' });
    expect({ status: res.status, body: res.status === 200 ? null : await res.text() }).toEqual({ status: 200, body: null });
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'repair.complete'`)).rows);
    expect(audit.map((a) => a.payload)).toEqual([expect.objectContaining({ cost: 0, payer: 'owner', onBehalf: true })]);
  });
});

describe('R6：業者代承租人建立報修（#1036）', () => {
  it('自管案件：業者代共同承租人建立，管道是電話，報修人是那位承租人，建立者是業者的人', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const view = await createRepair(caseId, { description: '馬桶漏水', location: '浴室', channel: 'phone', reporterPartyId: lessees['b@example.com'] });
    expect(view.record).toMatchObject({
      state: 'reported',
      reporterPartyId: lessees['b@example.com'],
      reporterRelation: 'co_lessee',
      reportChannel: 'phone',
      createdByPartyId: TEST_PARTY_ID,
    });
    expect(await auditActions()).toEqual(['repair.create']);
  });

  it('代管案件、委託範圍含修繕：代承租人建立，稽核標示代操作', async () => {
    const { caseId, lessees } = await seedCase({ businessType: 'managed', mandate: 'full' });
    const view = await createRepair(caseId, { description: '電話報修', channel: 'phone', reporterPartyId: lessees['lessee1@example.com'] });
    expect(view.record).toMatchObject({ reporterRelation: 'lessee', reportChannel: 'phone' });
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'repair.create'`)).rows);
    expect(audit.map((a) => a.payload)).toEqual([expect.objectContaining({ channel: 'phone', reporterRelation: 'lessee', onBehalf: true })]);
  });

  it('不是這個案件的承租人（出租人、別人）不能被指定為報修人；已離開案件的承租人也不行', async () => {
    const { caseId, lessees } = await seedCase();
    await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() - interval '1 second') WHERE party_id = $1`, [lessees['lessee1@example.com']]));
    for (const reporterPartyId of [TEST_PARTY_ID, newUlid(), lessees['lessee1@example.com']]) {
      const res = await postCreate(jsonReq('POST', { description: 'x', channel: 'phone', reporterPartyId }), ids(caseId));
      expect({ reporterPartyId, status: res.status, code: (await json(res)).code }).toEqual({ reporterPartyId, status: 400, code: 'unknown_reporter' });
    }
  });
});

describe('R4：轉租的修繕紀錄匯出 PDF 寄給承租人（#1036）', () => {
  const sublease = { caseKind: 'sublease', businessType: null } as const;
  const pdfOf = (mail: { files: Array<{ content: Uint8Array }> }) => mail.files[0].content;

  const exportAudit = () =>
    inA(async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'repair.export_%' ORDER BY seq`)).rows);

  async function seedRecords(caseId: string) {
    const lessor = (await createRepair(caseId, { description: '廚房水龍頭漏水', location: '廚房' })).record.id;
    await transition(caseId, lessor, { type: 'complete', cost: 1800, payer: 'lessor' });
    const tenantPays = (await createRepair(caseId, { description: '紗窗破損', location: '陽台' })).record.id;
    await transition(caseId, tenantPays, { type: 'complete', cost: 650, payer: 'lessee' });
    const cancelled = (await createRepair(caseId, { description: '燈泡不亮', location: '客廳' })).record.id;
    await transition(caseId, cancelled, { type: 'cancel', reason: '房客自己換好了' });
    await createRepair(caseId, { description: '冷氣不冷', location: '主臥' });
    await postNote(jsonReq('POST', { body: '內部備註：廠商預計下週到' }), rec(caseId, lessor));
  }

  it('寄給案件目前有效的每位承租人：附件是 PDF，檔名與種類正確，稽核只放數量與雜湊，不放收件地址', async () => {
    const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com', 'b@example.com'] });
    await seedRecords(caseId);
    const res = await postExport(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    expect(data).toMatchObject({ recordCount: 4, sent: 2, failed: 0 });
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(['a@example.com', 'b@example.com']);
    for (const mail of mailer.sent) {
      expect(mail.kind).toBe('repair.export');
      expect(mail.from).toBeTruthy();
      expect(mail.attachments).toHaveLength(1);
      expect(mail.attachments![0]).toMatchObject({ contentType: 'application/pdf' });
      expect(mail.attachments![0].filename).toMatch(/\.pdf$/);
      expect(Buffer.from(pdfOf(mail).slice(0, 5)).toString()).toBe('%PDF-');
    }
    const audit = await exportAudit();
    expect(audit.map((a) => a.action)).toEqual(['repair.export_prepare', 'repair.export_send']);
    const [prepare, result] = audit.map((a) => a.payload);
    expect(prepare).toMatchObject({ caseId, recordCount: 4, recipientCount: 2, byteSize: pdfOf(mailer.sent[0]).byteLength });
    expect(result).toMatchObject({ caseId, recordCount: 4, sent: 2, failed: 0, attemptId: prepare.attemptId, sha256: prepare.sha256 });
    expect(String(prepare.sha256)).toMatch(/^[0-9a-f]{64}$/);
    // 轉租案件沒有代操作：稽核不帶 onBehalf。只限轉租由 not_applicable 的測試鎖住
    expect(prepare.onBehalf).toBeUndefined();
    expect(result.onBehalf).toBeUndefined();
    expect(JSON.stringify(audit)).not.toContain('@');
    expect(data.sha256).toBe(prepare.sha256);
  });

  it('PDF 內容是承租人看得到的版本：有報修內容與狀態，沒有內部備註；費用只在付款方是承租人時出現', async () => {
    const { caseId } = await seedCase(sublease);
    await seedRecords(caseId);
    await postExport(jsonReq('POST'), ids(caseId));
    const pages = await readPdfItems(pdfOf(mailer.sent[0]));
    const text = squash(pages.flat().map((i) => i.str).join(''));
    for (const expected of ['修繕紀錄', '某某路3樓', '廚房水龍頭漏水', '紗窗破損', '燈泡不亮', '冷氣不冷', '已完成', '已取消', '已報修', '房客自己換好了']) {
      expect(text, expected).toContain(squash(expected));
    }
    expect(text).not.toContain(squash('內部備註'));
    expect(text).not.toContain(squash('廠商預計下週到'));
    // 費用與付款方只出現在付款方是承租人的那一筆。不比對數字的寫法，只數欄位標籤
    const body = text.replace(squash(REPAIR_RECORD_FOOTER_NOTE), ''); // 頁尾說明文字含「費用」二字
    expect(body.split('費用').length - 1).toBe(1);
    expect(body.split('付款方').length - 1).toBe(1);
    expect(body).toContain('付款方承租人');
    expect(body).not.toContain('付款方出租人');
  });

  it('墊付人是承租人時，費用與墊付人照實顯示（民法第 430 條），付款方不是承租人也一樣', async () => {
    const { caseId } = await seedCase(sublease);
    const id = (await createRepair(caseId, { description: '承租人先墊付換水龍頭' })).record.id;
    await transition(caseId, id, { type: 'complete', cost: 777, payer: 'lessor', advancedBy: 'lessee', settlementMethod: 'reimbursement' });
    await postExport(jsonReq('POST'), ids(caseId));
    const text = squash((await readPdfItems(pdfOf(mailer.sent[0]))).flat().map((i) => i.str).join(''));
    expect(text).toContain('費用777元');
    expect(text).toContain('付款方出租人');
    expect(text).toContain('墊付人承租人');
  });

  it('已離開案件的承租人收不到信，仍在案件的承租人收得到', async () => {
    const { caseId, lessees } = await seedCase({ ...sublease, lessees: ['stay@example.com', 'gone@example.com'] });
    await createRepair(caseId);
    await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() - interval '1 second') WHERE party_id = $1`, [lessees['gone@example.com']]));
    const res = await postExport(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(201);
    expect(mailer.sent.map((m) => m.to)).toEqual(['stay@example.com']);
  });

  it('唯讀角色（viewer）能下載，不能寄送', async () => {
    const { caseId } = await seedCase(sublease);
    await createRepair(caseId);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    const res = await getExport(getReq(), ids(caseId));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(await snap(await postExport(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    expect(mailer.sent).toEqual([]);
  });

  it('同一案件、同一份 PDF 5 分鐘內再寄回 409 duplicate_export，不寄信；紀錄有變動（PDF 不同）就能再寄', async () => {
    const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com'] });
    await createRepair(caseId);
    expect((await postExport(jsonReq('POST'), ids(caseId))).status).toBe(201);
    const again = await postExport(jsonReq('POST'), ids(caseId));
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'duplicate_export' });
    expect(mailer.sent).toHaveLength(1);
    await createRepair(caseId, { description: '新的報修' });
    expect((await postExport(jsonReq('POST'), ids(caseId))).status).toBe(201);
    expect(mailer.sent).toHaveLength(2);
    // 別的案件不受影響
    const other = await seedCase({ ...sublease, lessees: ['a@example.com'] });
    await createRepair(other.caseId);
    expect((await postExport(jsonReq('POST'), ids(other.caseId))).status).toBe(201);
  });

  it('PDF 超過附件上限：413 attachment_too_large，請業者改用下載；不寄信、不寫準備稽核', async () => {
    const { caseId } = await seedCase(sublease);
    await createRepair(caseId);
    attachmentLimit.value = 1000;
    try {
      const res = await postExport(jsonReq('POST'), ids(caseId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 413, code: 'attachment_too_large' });
    } finally {
      attachmentLimit.value = 10 * 1024 * 1024;
    }
    expect(mailer.sent).toEqual([]);
    expect(await exportAudit()).toEqual([]);
    expect((await getExport(getReq(), ids(caseId))).status).toBe(200);
  });

  describe('經手人被移出組織（議題 #1789）：準備紀錄提交就成立', () => {
    /** 有自己帳號的管理員：成員資格照這裡寫的，被移除就是被移除。 */
    async function ownAdmin(): Promise<Extract<RequestContext, { kind: 'org' }>> {
      const [userId, partyId] = [newUlid(), newUlid()];
      await kit.asOwner(async (db) => {
        await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '經手人')`, [partyId, `${partyId.toLowerCase()}@example.com`]);
        await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
        await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgA, userId]);
      });
      return { kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId, partyId, role: 'admin', requestId: 'test' };
    }
    const removeFromOrg = (who: { userId: string }) => kit.asOwner((db) => db.query('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [kit.orgA, who.userId]));

    it('信寄出之後、寫結果之前被移除：寄送結果照樣記下，回應沒有警示；他的下一個動作被拒絕', async () => {
      const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com'] });
      await createRepair(caseId);
      const sender = await ownAdmin();
      actAsContext(sender, { member: false });
      const send = mailer.send.bind(mailer);
      vi.spyOn(mailer, 'send').mockImplementationOnce(async (mail) => {
        await removeFromOrg(sender);
        return send(mail);
      });
      const res = await postExport(jsonReq('POST'), ids(caseId));
      expect(res.status).toBe(201);
      const data = (await json(res)).data;
      expect(data).toMatchObject({ sent: 1, failed: 0 });
      expect(data.auditWarning).toBeUndefined();
      const audit = await exportAudit();
      expect(audit.map((a) => a.action)).toEqual(['repair.export_prepare', 'repair.export_send']);
      expect(audit[1].payload).toMatchObject({ attemptId: audit[0].payload.attemptId, sent: 1, failed: 0 });
      expect((await postExport(jsonReq('POST'), ids(caseId))).status).toBe(401);
      expect(mailer.sent).toHaveLength(1);
    });

    it('匯出之前就被移除：不成立，不寄信，沒有任何紀錄', async () => {
      const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com'] });
      await createRepair(caseId);
      const sender = await ownAdmin();
      await removeFromOrg(sender);
      actAsContext(sender, { member: false });
      expect((await postExport(jsonReq('POST'), ids(caseId))).status).toBe(401);
      expect(mailer.sent).toEqual([]);
      expect(await exportAudit()).toEqual([]);
    });
  });

  it('結果稽核寫入失敗：信已寄出，仍回 201 並帶 auditWarning；準備稽核已留下', async () => {
    const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com'] });
    await createRepair(caseId);
    resultAuditFails.value = true;
    try {
      const res = await postExport(jsonReq('POST'), ids(caseId));
      expect(res.status).toBe(201);
      expect((await json(res)).data).toMatchObject({ sent: 1, failed: 0, auditWarning: true });
    } finally {
      resultAuditFails.value = false;
    }
    expect(mailer.sent).toHaveLength(1);
    expect((await exportAudit()).map((a) => a.action)).toEqual(['repair.export_prepare']);
  });

  it('PDF 同一天同樣內容位元組相同（防重複靠它）', async () => {
    const { caseId } = await seedCase(sublease);
    await createRepair(caseId);
    const a = new Uint8Array(await (await getExport(getReq(), ids(caseId))).arrayBuffer());
    const b = new Uint8Array(await (await getExport(getReq(), ids(caseId))).arrayBuffer());
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('GET 回 PDF 檔下載（不寄信、不寫稽核）；內容與寄出的一致規則相同', async () => {
    const { caseId } = await seedCase(sublease);
    await seedRecords(caseId);
    const res = await getExport(getReq(), ids(caseId));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename\*=UTF-8''/);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from((await res.arrayBuffer()).slice(0, 5)).toString()).toBe('%PDF-');
    expect(mailer.sent).toEqual([]);
    expect(await auditActions()).not.toContain('repair.export_send');
  });

  it('只適用轉租案件；沒有修繕紀錄不寄；沒有能收信的承租人不寄。都不寫稽核', async () => {
    const self = await seedCase();
    await createRepair(self.caseId);
    const empty = await seedCase(sublease);
    const unreachable = await seedCase({ ...sublease, lessees: ['proxy@owner.invalid'] });
    await createRepair(unreachable.caseId);
    const result = async (caseId: string) => {
      const res = await postExport(jsonReq('POST'), ids(caseId));
      return { status: res.status, code: (await json(res)).code };
    };
    expect(await result(self.caseId)).toEqual({ status: 409, code: 'not_applicable' });
    expect(await result(empty.caseId)).toEqual({ status: 409, code: 'no_records' });
    expect(await result(unreachable.caseId)).toEqual({ status: 409, code: 'no_recipient' });
    expect((await getExport(getReq(), ids(self.caseId))).status).toBe(409);
    expect(mailer.sent).toEqual([]);
    expect(await exportAudit()).toEqual([]);
  });

  it('寄信失敗：全部失敗回 502，結果稽核 sent 為 0，可以立刻重試；部分失敗回 201，稽核記寄出與失敗的人數', async () => {
    const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com', 'b@example.com'] });
    await createRepair(caseId);
    const failing: MockMailer = { ...mailer, send: async () => { throw new Error('寄信失敗（測試）'); } };
    setMailer(failing);
    const all = await postExport(jsonReq('POST'), ids(caseId));
    expect({ status: all.status, code: (await json(all)).code }).toEqual({ status: 502, code: 'send_failed' });
    expect((await exportAudit()).map((a) => [a.action, a.payload.sent ?? null])).toEqual([['repair.export_prepare', null], ['repair.export_send', 0]]);

    setMailer(mailer);
    mailer.reset();
    mailer.failNext();
    const partial = await postExport(jsonReq('POST'), ids(caseId));
    expect(partial.status).toBe(201);
    expect((await json(partial)).data).toMatchObject({ sent: 1, failed: 1 });
    const audit = await exportAudit();
    expect(audit.at(-1)!.payload).toMatchObject({ sent: 1, failed: 1 });
  });

  it('權限：viewer、別的組織、承租人身分、不存在的案件都被拒，不寄信、不寫稽核', async () => {
    const { caseId } = await seedCase({ ...sublease, lessees: ['a@example.com'] });
    await createRepair(caseId);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await postExport(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await postExport(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await getExport(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, requestId: 't' });
    expect((await postExport(jsonReq('POST'), ids(caseId))).status).toBe(403);
    actAs(kit.orgA);
    expect(await snap(await postExport(jsonReq('POST'), ids('not-a-ulid')))).toEqual(NOT_FOUND);
    expect(await snap(await postExport(jsonReq('POST'), ids(newUlid())))).toEqual(NOT_FOUND);
    expect(mailer.sent).toEqual([]);
    expect(await exportAudit()).toEqual([]);
  });
});
