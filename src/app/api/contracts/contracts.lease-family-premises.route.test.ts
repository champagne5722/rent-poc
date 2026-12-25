import { NextRequest } from 'next/server';
import fs from 'node:fs';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { coveringMasterLeaseOf } from '@/lib/contracts/covering-master-lease';
import { DATA_DIR } from '@/lib/db';
import { FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from '@/lib/lease-premises/fixtures';
import { LAYOUT_DIAGRAM_PAGE_TITLE } from '@/lib/lease-premises/layout-diagram-page';
import { requestRightsScopeOf } from '@/lib/ownership/consent-facts';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { PUT as putPremises } from '../properties/[id]/premises/route';
import { DELETE as deleteDiagram, GET as getDiagram, POST as postDiagram } from './[id]/layout-diagram/route';
import { GET as pdfRoute } from './[id]/pdf/route';
import { POST as reloadRoute } from './[id]/premises/reload/route';
import { PUT as putContract } from './[id]/route';
import { POST } from './route';
import { checkSend } from './send-check-test-kit';

// 包租契約書 v6 與轉租契約書 v5 的租賃標的（#1317）：建立草稿時從哪裡帶入、帶不到時留空、存草稿、重新帶入、位置格局示意圖與送簽前檢查。
// 接縫是 route。新草稿綁的版本不變，新版本用 NEW_DRAFT_TEMPLATE_VERSIONS 指定。連線是 PGlite 的 app_rw，RLS 生效。姓名、地址都是假的。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-family-premises-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
let photo: Uint8Array;
beforeAll(async () => {
  kit = await setupRouteDb();
  photo = new Uint8Array(await sharp({ create: { width: 600, height: 400, channels: 3, background: '#336699' } }).jpeg().toBuffer());
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

const OWNER_PARTY = newUlid();
beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1317@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]));
  asPractice();
});

const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwnerOrg = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const put = (id: string, fields: Record<string, unknown>) => putContract(req('PUT', { fields }), ctx(id));
const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const stored = (id: string) => inPractice(async (tx) => (await tx.query<{ fields: Record<string, any> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields); // eslint-disable-line @typescript-eslint/no-explicit-any

type Type = 'master_lease' | 'sublease';
const LATEST = 'master_lease:6,sublease:5';
const HALF = roster('common', [row('王○明', '0001', [1, 2], true), row('王○華', '0002', [1, 2])]);

async function grant(input: { roster?: ReturnType<typeof roster>; mark?: unknown } = {}): Promise<GrantedProperty> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY, ...(input.roster ? { roster: input.roster } : {}) });
  if (input.mark) await writeMark(granted, input.mark);
  return granted;
}
/** 屋主在自己的物件上填登記標示。 */
async function writeMark(granted: GrantedProperty, mark: unknown): Promise<void> {
  asOwnerOrg();
  const res = await putPremises(req('PUT', { mark }), ctx(granted.ownerPropertyId));
  expect(res.status, await res.clone().text()).toBe(200);
  asPractice();
}
async function create(granted: GrantedProperty, type: Type, versions = LATEST): Promise<{ id: string; caseId: string }> {
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', versions);
  const res = await POST(req('POST', { property_id: granted.propertyId, case_kind: type, ...(type === 'master_lease' ? { request_id: granted.requestId } : {}) }));
  expect(res.status, await res.clone().text()).toBe(201);
  const data = (await json(res)).data;
  return { id: data.id, caseId: data.case_id };
}
/** 建包租草稿、存欄位、讓它生效，再建轉租草稿。 */
async function createSublease(granted: GrantedProperty, { master = {}, masterVersions = LATEST, versions = LATEST }: { master?: Record<string, unknown>; masterVersions?: string; versions?: string } = {}) {
  const lease = await create(granted, 'master_lease', masterVersions);
  if (Object.keys(master).length > 0) expect((await put(lease.id, master)).status).toBe(200);
  await activateCase(kit, kit.orgA, lease.caseId);
  return { masterId: lease.id, masterCaseId: lease.caseId, ...(await create(granted, 'sublease', versions)) };
}
const draftOf = async (type: Type, granted: GrantedProperty) => (type === 'master_lease' ? create(granted, type) : createSublease(granted));

describe.each(['master_lease', 'sublease'] as const)('%s：建立草稿時帶入', (type) => {
  it('登記標示取物件當時的那一份；專有部分建號取物件的建號', async () => {
    const { id } = await draftOf(type, await grant({ mark: FILLED_PREMISES_MARK }));
    const fields = await stored(id);
    expect(fields.premises).toEqual(FILLED_PREMISES_MARK);
    expect(fields.propertyBuildingNo).toMatch(/^\d+-\d+$/);
  });

  it('租賃範圍、車位使用時間、他項權利與查封不帶入，每份契約自己選', async () => {
    const { id } = await draftOf(type, await grant({ mark: FILLED_PREMISES_MARK }));
    expect(await stored(id)).not.toHaveProperty('premisesTerms');
  });

  it('物件沒有登記標示、沒有所有權部：草稿照常建立，兩個鍵都沒有，送簽前只提醒權利範圍是空的', async () => {
    const { id } = await draftOf(type, await grant());
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('premises');
    expect(fields).not.toHaveProperty('rightsScope');
    const check = await checkSend(id);
    expect(check.notices.map((n) => (n as { code: string }).code)).toContain('rights_scope_empty');
    expect(check.reasons.map((r) => r.field)).not.toContain('專有部分權利範圍');
  });

  it('權利範圍是出租人在來源申請上的應有部分；請求帶的值丟掉', async () => {
    const { id } = await draftOf(type, await grant({ roster: HALF }));
    expect((await stored(id)).rightsScope).toEqual({ kind: 'share', num: 1, den: 2 });
    expect((await put(id, { rightsScope: { kind: 'whole' } })).status).toBe(200);
    expect((await stored(id)).rightsScope).toEqual({ kind: 'share', num: 1, den: 2 });
    expect((await checkSend(id)).notices.map((n) => (n as { code: string }).code)).not.toContain('rights_scope_empty');
  });

  it('沒有權利範圍時，請求帶的值也丟掉，不會變成有值', async () => {
    const { id } = await draftOf(type, await grant());
    expect((await put(id, { rightsScope: { kind: 'whole' } })).status).toBe(200);
    expect(await stored(id)).not.toHaveProperty('rightsScope');
  });
});

describe('轉租從包租契約帶入', () => {
  const MASTER_TERMS = { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20, encumbrance: 'yes', encumbranceKind: '抵押權', seizure: 'yes', otherNote: '包租的其他' };

  it('只帶權利範圍；包租契約的租賃範圍、他項權利、查封與示意圖都不帶', async () => {
    const granted = await grant({ roster: HALF, mark: FILLED_PREMISES_MARK });
    const lease = await create(granted, 'master_lease');
    expect((await put(lease.id, { premisesTerms: MASTER_TERMS })).status).toBe(200);
    expect((await upload(lease.id)).status).toBe(201);
    await activateCase(kit, kit.orgA, lease.caseId);
    const fields = await stored((await create(granted, 'sublease')).id);
    expect(fields.rightsScope).toEqual({ kind: 'share', num: 1, den: 2 });
    expect(fields).not.toHaveProperty('premisesTerms');
    expect(fields).not.toHaveProperty('layoutDiagramId');
    expect(JSON.stringify(fields)).not.toMatch(/抵押權|包租的其他/);
  });

  it('涵蓋的包租契約是 v5：那一版沒有權利範圍，請求塞進去的值也不帶到轉租', async () => {
    const { id, masterId } = await createSublease(await grant({ roster: HALF }), { masterVersions: '', master: { rightsScope: { kind: 'whole' } } });
    expect((await stored(masterId)).templateVersion).toBe(5);
    expect(await stored(id)).not.toHaveProperty('rightsScope');
  });
});

describe('跨組織讀不到', () => {
  it('別的組織問同一個單位的包租契約、同一份申請的權利範圍：都沒有值，連包租案件的出租人本人也一樣', async () => {
    const granted = await grant({ roster: HALF });
    await createSublease(granted);
    expect(await inPractice((tx) => coveringMasterLeaseOf(tx, granted.unitId))).toMatchObject({ templateVersion: 6 });
    expect(await inPractice((tx) => requestRightsScopeOf(tx, granted.requestId, granted.unitId))).toEqual({ kind: 'share', num: 1, den: 2 });
    for (const partyId of [TEST_PARTY_ID, OWNER_PARTY]) {
      const inOther = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId }, fn);
      expect(await inOther((tx) => coveringMasterLeaseOf(tx, granted.unitId))).toBeUndefined();
      expect(await inOther((tx) => requestRightsScopeOf(tx, granted.requestId, granted.unitId))).toBeUndefined();
    }
  });

  it('包租契約還沒簽完、或案件不是生效中：不帶', async () => {
    const granted = await grant({ roster: HALF });
    const lease = await create(granted, 'master_lease');
    expect(await inPractice((tx) => coveringMasterLeaseOf(tx, granted.unitId))).toBeUndefined();
    await activateCase(kit, kit.orgA, lease.caseId);
    expect(await inPractice((tx) => coveringMasterLeaseOf(tx, granted.unitId))).toBeDefined();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [lease.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await inPractice((tx) => coveringMasterLeaseOf(tx, granted.unitId))).toBeUndefined();
  });
});

describe.each(['master_lease', 'sublease'] as const)('%s：存草稿與重新帶入', (type) => {
  it('標示、建號與租賃範圍存得進去；null 清掉', async () => {
    const { id } = await draftOf(type, await grant());
    expect((await put(id, { premises: FILLED_PREMISES_MARK, propertyBuildingNo: ' 01234-000 ', premisesTerms: { ...FILLED_PREMISES_TERMS, otherNote: null } })).status).toBe(200);
    expect(await stored(id)).toMatchObject({ premises: FILLED_PREMISES_MARK, propertyBuildingNo: '01234-000', premisesTerms: FILLED_PREMISES_TERMS });
    expect((await stored(id)).premisesTerms).not.toHaveProperty('otherNote');
    expect((await put(id, { premises: null, propertyBuildingNo: null, premisesTerms: null })).status).toBe(200);
    for (const key of ['premises', 'propertyBuildingNo', 'premisesTerms']) expect(await stored(id), key).not.toHaveProperty(key);
  });

  it.each([
    ['租賃範圍的選項不對', { premisesTerms: { scope: 'half' } }],
    ['不認得的契約項目', { premisesTerms: { hacked: 1 } }],
    ['建號太長', { propertyBuildingNo: '1'.repeat(300) }],
    ['登記標示的面積不是數字', { premises: { exclusiveArea: 'big' } }],
  ])('%s：回 400，草稿不變', async (_name, fields) => {
    const { id } = await draftOf(type, await grant());
    const before = await stored(id);
    expect((await put(id, fields)).status).toBe(400);
    expect(await stored(id)).toEqual(before);
  });

  it('重新帶入：用物件現在的登記標示整份取代草稿的', async () => {
    const granted = await grant();
    const { id } = await draftOf(type, granted);
    expect((await put(id, { premises: { ...FILLED_PREMISES_MARK, mainUse: '改過的用途' } })).status).toBe(200);
    await writeMark(granted, FILLED_PREMISES_MARK);
    const res = await reloadRoute(req('POST'), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await stored(id)).premises).toEqual(FILLED_PREMISES_MARK);
  });
});

const upload = (id: string) => {
  const form = new FormData();
  form.append('diagram', new File([new Uint8Array(photo)], '格局.jpg', { type: 'image/jpeg' }));
  return postDiagram(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), ctx(id));
};
const lastPage = async (id: string) => {
  const res = await pdfRoute(req('GET'), ctx(id));
  expect(res.status).toBe(200);
  return squash(pageText((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).at(-1)!));
};

describe.each(['master_lease', 'sublease'] as const)('%s：位置格局示意圖', (type) => {
  const PART = { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };

  it('出租一部分時必須上傳；上傳後印在最後一頁，標題下一行是門牌與租賃範圍；改成全部就不印', async () => {
    const { id } = await draftOf(type, await grant({ mark: FILLED_PREMISES_MARK }));
    expect((await put(id, { premisesTerms: PART })).status).toBe(200);
    expect((await checkSend(id)).reasons.map((r) => r.field)).toContain('租賃住宅位置格局示意圖');
    expect((await upload(id)).status).toBe(201);
    expect((await getDiagram(req('GET'), ctx(id))).status).toBe(200);
    expect((await checkSend(id)).reasons.map((r) => r.field)).not.toContain('租賃住宅位置格局示意圖');
    const page = await lastPage(id);
    expect(page).toContain(squash(LAYOUT_DIAGRAM_PAGE_TITLE));
    expect(page).toContain(squash('租賃範圍：第3層房間2間，面積20平方公尺'));
    expect((await put(id, { premisesTerms: FILLED_PREMISES_TERMS })).status).toBe(200);
    expect(await lastPage(id)).not.toContain(squash(LAYOUT_DIAGRAM_PAGE_TITLE));
    expect((await deleteDiagram(req('DELETE'), ctx(id))).status).toBe(200);
    expect(await stored(id)).not.toHaveProperty('layoutDiagramId');
  });
});

describe('新草稿現在綁的版本（包租 v5、轉租 v3）行為不變', () => {
  it.each(['master_lease', 'sublease'] as const)('%s：不帶入、不收、不檢查租賃標的，示意圖與重新帶入都擋下', async (type) => {
    const granted = await grant({ roster: HALF, mark: FILLED_PREMISES_MARK });
    const { id } = type === 'master_lease' ? await create(granted, type, '') : await createSublease(granted, { masterVersions: '', versions: '' });
    const keys = ['premises', 'propertyBuildingNo', 'premisesTerms', 'rightsScope', 'layoutDiagramId'];
    for (const key of keys) expect(await stored(id), key).not.toHaveProperty(key);
    expect((await put(id, { premises: { exclusiveArea: 'big' }, propertyBuildingNo: 1, premisesTerms: { hacked: 1 }, extra: 'x' })).status).toBe(200);
    for (const key of keys) expect(await stored(id), key).not.toHaveProperty(key);
    const diagram = await upload(id);
    expect([diagram.status, (await json(diagram)).code]).toEqual([400, 'layout_diagram_unsupported']);
    const reload = await reloadRoute(req('POST'), ctx(id));
    expect([reload.status, (await json(reload)).code]).toEqual([409, 'premises_reload_unsupported']);
    expect((await checkSend(id)).notices).toEqual([]);
  });
});
