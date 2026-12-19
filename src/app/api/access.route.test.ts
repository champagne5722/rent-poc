import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { POST as advance } from './mock/advance/route';
import { GET as getEquipment, POST as addEquipment } from './equipment-vocabulary/route';
import { DELETE as deleteContract, GET as getContract, PUT as putContract } from './contracts/[id]/route';
import { GET as getAuditTrail } from './contracts/[id]/audit-trail/route';
import { POST as copyContract } from './contracts/[id]/copy/route';
import { GET as getEvents } from './contracts/[id]/events/route';
import { GET as getFiles, POST as refetchFiles } from './contracts/[id]/files/route';
import { GET as getMandateItems, PUT as putMandateItems } from './contracts/[id]/mandate-items/route';
import { GET as getPdf } from './contracts/[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from './contracts/[id]/practitioners/route';
import { POST as resend } from './contracts/[id]/resend/route';
import { POST as reviewDelivery } from './contracts/[id]/review-delivery/route';
import { POST as send } from './contracts/[id]/send/route';
import { GET as getSigningLapses } from './contracts/[id]/signing-lapses/route';
import { GET as getSignLink } from './contracts/[id]/sign-link/route';
import { GET as getSignatureRecords } from './contracts/[id]/signature-records/route';
import { GET as getSignedPdf } from './contracts/[id]/signed-pdf/route';
import { POST as voidContract } from './contracts/[id]/void/route';
import { GET as listContracts, POST as createContract } from './contracts/route';
import { DELETE as deleteInvitation } from './org/invitations/[id]/route';
import { DELETE as removeMember, PATCH as patchMember } from './org/members/[userId]/route';
import { GET as listMembers, POST as inviteMember } from './org/members/route';
import { DELETE as deleteProperty, GET as getProperty, PUT as putProperty } from './properties/[id]/route';
import { POST as setAnchorKey } from './properties/[id]/anchor-key/route';
import { GET as listSubletUnits, POST as createSubletUnit } from './properties/[id]/sublet-units/route';
import { GET as listProperties, POST as createProperty } from './properties/route';

// MIL-108：物件、合約、成員管理 route 都經 authorize()。
// 驗證三件事：viewer 讀取成功、viewer 寫入被拒、別的組織的資料與不存在的資料回應逐位元相同（P0-02 AC1）。
// 連線是 PGlite 的 app_rw，RLS 生效。簽署模組用 mock 模式。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'access-route-')),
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

function actAsRole(orgId: string, role: OrgRole): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const FORBIDDEN = { status: 403, body: JSON.stringify({ error: '沒有權限執行此操作' }) };
const CONTRACT_NOT_FOUND = { status: 404, body: JSON.stringify({ error: '合約不存在' }) };
const PROPERTY_NOT_FOUND = { status: 404, body: JSON.stringify({ error: '物件不存在' }) };

const PROPERTY_BODY = { name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } };

/** 以 admin 在 org 建一份物件與合約草稿。 */
async function seed(orgId: string): Promise<{ propertyId: string; contractId: string }> {
  actAsRole(orgId, 'admin');
  // 每次用新的建號：兩個組織用同一個建號時，第二個組織的核對會停在待處理（ADR-0028 決議 4）
  const property = await json(await createProperty(req('POST', { ...PROPERTY_BODY, anchor: { key: nextAnchorKey() } })));
  const propertyId = property.data.id as string;
  await verifyProperty(kit, propertyId, { orgId });
  const contract = await json(await createContract(req('POST', { property_id: propertyId, case_kind: 'lease' })));
  return { propertyId, contractId: contract.data.id as string };
}

describe('viewer：讀取成功', () => {
  it('物件、設備詞彙庫、合約清單與詳情、歷程、簽署紀錄、指派選項、文件清單、PDF 預覽', async () => {
    const { propertyId, contractId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'viewer');

    expect((await listProperties()).status).toBe(200);
    expect((await getProperty(req('GET'), ctx(propertyId))).status).toBe(200);
    // 同一產權的單位（MIL-145）：唯讀角色讀得到
    expect((await listSubletUnits(req('GET'), ctx(propertyId))).status).toBe(200);
    expect((await getEquipment(req('GET'))).status).toBe(200);
    expect((await listContracts()).status).toBe(200);
    expect((await getContract(req('GET'), ctx(contractId))).status).toBe(200);
    expect((await getEvents(req('GET'), ctx(contractId))).status).toBe(200);
    expect((await getSignatureRecords(req('GET'), ctx(contractId))).status).toBe(200);
    expect((await getFiles(req('GET'), ctx(contractId))).status).toBe(200);
    // 指派選項與 PDF 預覽依賴分流條件與登錄，狀態可能是 200 或 400，重點是沒被權限擋下
    expect([200, 400]).toContain((await getPractitioners(req('GET'), ctx(contractId))).status);
    expect([200, 400]).toContain((await getPdf(req('GET'), ctx(contractId))).status);
  });

  it('成員列表', async () => {
    // 待處理邀請只給 admin 看，由 listMembers 過濾，orgs.test.ts 已涵蓋
    actAsRole(kit.orgA, 'viewer');
    expect((await listMembers()).status).toBe(200);
  });
});

describe('viewer：寫入被拒（有 ID 的物件與「不存在」同一個回應，建立類動作回 403）', () => {
  it('物件新增、修改、刪除，設備詞彙新增', async () => {
    const { propertyId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'viewer');

    expect(await snap(await createProperty(req('POST', PROPERTY_BODY)))).toEqual(FORBIDDEN);
    expect(await snap(await putProperty(req('PUT', PROPERTY_BODY), ctx(propertyId)))).toEqual(PROPERTY_NOT_FOUND);
    expect(await snap(await deleteProperty(req('DELETE'), ctx(propertyId)))).toEqual(PROPERTY_NOT_FOUND);
    expect(await snap(await addEquipment(req('POST', { name: '投影機', category_id: '01JBKQ0000000000000000000A' })))).toEqual(FORBIDDEN);

    actAsRole(kit.orgA, 'admin');
    expect((await json(await listProperties())).data).toHaveLength(1);
    expect((await json(await getProperty(req('GET'), ctx(propertyId)))).data.name).toBe(PROPERTY_BODY.name);
  });

  it('補建號、新增分租單位（MIL-143、145）', async () => {
    const { propertyId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'viewer');
    const key = { city: 'A', town: '01', section: '0001', buildingNo: '100', subNo: '0' };
    const sublet = { label: '301' };

    // 與不存在的物件同一個回應，且沒有任何資料被寫入
    expect(await snap(await setAnchorKey(req('POST', key), ctx(propertyId)))).toEqual(PROPERTY_NOT_FOUND);
    expect(await snap(await createSubletUnit(req('POST', sublet), ctx(propertyId)))).toEqual(PROPERTY_NOT_FOUND);
    expect(await snap(await createSubletUnit(req('POST', sublet), ctx(newUlid())))).toEqual(PROPERTY_NOT_FOUND);

    actAsRole(kit.orgA, 'admin');
    expect((await json(await listProperties())).data).toHaveLength(1);
    expect((await json(await listSubletUnits(req('GET'), ctx(propertyId)))).data).toHaveLength(1);
  });

  it('合約建立、修改、刪除、送簽、複製、指派、撤回、重寄、簽署連結、補抓文件、模擬簽署', async () => {
    const { propertyId, contractId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'viewer');

    // 建約從物件往下建（MIL-235）：沒有權限的物件與不存在的物件同一個回應，不洩漏物件是否在平台
    expect(await snap(await createContract(req('POST', { property_id: propertyId, case_kind: 'lease' })))).toEqual(PROPERTY_NOT_FOUND);
    expect(await snap(await createContract(req('POST', { property_id: newUlid(), case_kind: 'lease' })))).toEqual(PROPERTY_NOT_FOUND);
    // 指到合約的寫入，與不存在的合約同一個回應（ADR-0023 決議 6）
    const calls: Array<(id: string) => Promise<Response>> = [
      (id) => putContract(req('PUT', { fields: { landlordName: '改名' } }), ctx(id)),
      (id) => deleteContract(req('DELETE'), ctx(id)),
      (id) => send(req('POST'), ctx(id)),
      (id) => reviewDelivery(req('POST', { delivered_on: '2026-01-01' }), ctx(id)),
      (id) => copyContract(req('POST'), ctx(id)),
      (id) => putPractitioners(req('PUT', { assignments: [] }), ctx(id)),
      (id) => voidContract(req('POST', { reason: '測試撤回' }), ctx(id)),
      (id) => resend(req('POST'), ctx(id)),
      (id) => getSignLink(req('GET'), ctx(id)),
      (id) => refetchFiles(req('POST'), ctx(id)),
      (id) => advance(req('POST', { contract_id: id, event: 'signed' })),
    ];
    for (const [index, call] of calls.entries()) {
      expect(await snap(await call(contractId)), `第 ${index} 個`).toEqual(CONTRACT_NOT_FOUND);
      expect(await snap(await call(newUlid())), `第 ${index} 個`).toEqual(CONTRACT_NOT_FOUND);
    }

    // 合約沒被動過：仍是草稿，欄位沒被改，沒有複製出新合約
    actAsRole(kit.orgA, 'admin');
    const after = await json(await getContract(req('GET'), ctx(contractId)));
    expect(after.data.status).toBe('draft');
    expect(after.data.fields.landlordName).not.toBe('改名');
    expect((await json(await listContracts())).data).toHaveLength(1);
  });

  it('成員邀請、改角色、移除、撤銷邀請', async () => {
    actAsRole(kit.orgA, 'viewer');
    const someone = newUlid();
    expect((await inviteMember(req('POST', { email: 'x@example.com', role: 'staff' }))).status).toBe(403);
    expect((await patchMember(req('PATCH', { role: 'staff' }) as never, { params: Promise.resolve({ userId: someone }) })).status).toBe(403);
    expect((await removeMember(req('DELETE') as never, { params: Promise.resolve({ userId: someone }) })).status).toBe(403);
    expect((await deleteInvitation(req('DELETE') as never, { params: Promise.resolve({ id: someone }) })).status).toBe(403);
  });
});

// MIL-74、MIL-75 帶進來的 route。委託管理合約沒有案件，權限走 uncased_contract.*（MIL-108）；租賃合約有案件，走案件事實
describe('委託標的清單與簽署中失效紀錄', () => {
  async function seedManagement(orgId: string): Promise<{ propertyId: string; contractId: string }> {
    const { propertyId } = await seed(orgId);
    actAsRole(orgId, 'admin');
    // 舊的建立方式（contract_type 是 management）在 MIL-212 關閉，這裡直接寫一份沒有案件的舊草稿，驗證清單與失效紀錄的權限
    const { withTx } = await import('@/lib/pg/database');
    const { createContract: insertContract } = await import('@/lib/contracts');
    const { initialFieldsFor } = await import('@/lib/contract-types');
    const contractId = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, (tx) =>
      insertContract(tx, { property_id: null, fields: initialFieldsFor('management', {}), contract_type: 'management' }),
    );
    return { propertyId, contractId };
  }

  it('viewer 讀得到清單與失效紀錄，寫入與「不存在」同一個回應，清單沒被改', async () => {
    const { propertyId, contractId } = await seedManagement(kit.orgA);
    actAsRole(kit.orgA, 'admin');
    const put = await putMandateItems(req('PUT', { items: [{ propertyId, scopes: ['rent_collection'] }] }), ctx(contractId));
    expect(put.status).toBe(200);

    actAsRole(kit.orgA, 'viewer');
    const items = await json(await getMandateItems(req('GET'), ctx(contractId)));
    expect(items.data.items).toHaveLength(1);
    expect(await json(await getSigningLapses(req('GET'), ctx(contractId)))).toEqual({ data: [] });
    expect(await snap(await putMandateItems(req('PUT', { items: [] }), ctx(contractId)))).toEqual(CONTRACT_NOT_FOUND);
    expect(await snap(await putMandateItems(req('PUT', { items: [] }), ctx(newUlid())))).toEqual(CONTRACT_NOT_FOUND);

    actAsRole(kit.orgA, 'staff');
    expect((await json(await getMandateItems(req('GET'), ctx(contractId)))).data.items).toHaveLength(1);
    expect((await putMandateItems(req('PUT', { items: [] }), ctx(contractId))).status).toBe(200);
  });

  it('複製委託管理合約為新草稿：委託標的清單跟著複製；複製租賃合約時留在同一案件', async () => {
    const { propertyId, contractId } = await seedManagement(kit.orgA);
    await putMandateItems(req('PUT', { items: [{ propertyId, scopes: ['repair', 'handover'] }] }), ctx(contractId));
    await markVoided(kit.orgA, contractId);
    const copied = await copyContract(req('POST'), ctx(contractId));
    expect(copied.status).toBe(201);
    const newId = (await json(copied)).data.id as string;
    const items = (await json(await getMandateItems(req('GET'), ctx(newId)))).data.items;
    expect(items).toEqual([expect.objectContaining({ propertyId, scopes: ['repair', 'handover'] })]);

    const lease = await seed(kit.orgA);
    await markVoided(kit.orgA, lease.contractId);
    const leaseCopy = await json(await copyContract(req('POST'), ctx(lease.contractId)));
    const { withTx } = await import('@/lib/pg/database');
    const caseOf = (id: string) =>
      withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ case_id: string | null }>('SELECT case_id FROM org.contracts WHERE id = $1', [id])).rows[0].case_id);
    const caseId = await caseOf(lease.contractId);
    expect(caseId).not.toBeNull();
    expect(await caseOf(leaseCopy.data.id)).toBe(caseId);
  });

  it('舊的建立方式（contract_type 是 management）對所有角色都回 400：委託管理合約由業者從申請建立（MIL-212）', async () => {
    for (const role of ['viewer', 'staff', 'admin'] as const) {
      actAsRole(kit.orgA, role);
      const res = await createContract(req('POST', { contract_type: 'management' }));
      expect({ role, status: res.status, code: (await json(res)).code }).toEqual({ role, status: 400, code: 'management_requires_request' });
    }
  });

  it('租賃合約有案件：viewer 同樣讀得到失效紀錄，寫入被拒', async () => {
    const { contractId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'viewer');
    expect((await getSigningLapses(req('GET'), ctx(contractId))).status).toBe(200);
    expect(await snap(await putMandateItems(req('PUT', { items: [] }), ctx(contractId)))).toEqual(CONTRACT_NOT_FOUND);
  });

  it('管理合約不建租賃案件：org.contracts.case_id 是空的', async () => {
    const { contractId } = await seedManagement(kit.orgA);
    const { rows } = await (await import('@/lib/pg/database')).withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query<{ case_id: string | null }>('SELECT case_id FROM org.contracts WHERE id = $1', [contractId]),
    );
    expect(rows[0].case_id).toBeNull();
  });
});

// 複製只收已撤回與已拒簽的合約（#943）：測試直接把草稿設成已撤回，再走複製的 route
const markVoided = async (orgId: string, contractId: string) => {
  const { withTx } = await import('@/lib/pg/database');
  await withTx({ kind: 'org', orgId }, (tx) => tx.query("UPDATE org.contracts SET status = 'voided' WHERE id = $1", [contractId]));
};

describe('staff：寫入成功', () => {
  it('修改物件與合約草稿、送簽前的複製與指派', async () => {
    const { propertyId, contractId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'staff');
    expect((await putProperty(req('PUT', { ...PROPERTY_BODY, note: '改過' }), ctx(propertyId))).status).toBe(200);
    expect((await putContract(req('PUT', { fields: { landlordName: '林房東' } }), ctx(contractId))).status).toBe(200);
    await markVoided(kit.orgA, contractId);
    expect((await copyContract(req('POST'), ctx(contractId))).status).toBe(201);
  });

  it('新增分租單位（MIL-145）', async () => {
    const { propertyId } = await seed(kit.orgA);
    actAsRole(kit.orgA, 'staff');
    expect((await createSubletUnit(req('POST', { label: '301' }), ctx(propertyId))).status).toBe(201);
    expect((await json(await listSubletUnits(req('GET'), ctx(propertyId)))).data).toHaveLength(2);
  });

  it('staff 管理成員仍被拒（只有 admin）', async () => {
    actAsRole(kit.orgA, 'staff');
    expect((await inviteMember(req('POST', { email: 'x@example.com', role: 'staff' }))).status).toBe(403);
  });
});

describe('別的組織的資料與不存在的資料：回應逐位元相同（P0-02 AC1）', () => {
  // 每個以 ID 指到合約的 route。呼叫端換成別的組織的角色，看到的必須和不存在的 ID 一樣。
  const contractCalls: Array<[string, (id: string) => Promise<Response>]> = [
    ['GET 詳情', (id) => getContract(req('GET'), ctx(id))],
    ['PUT 修改', (id) => putContract(req('PUT', { fields: {} }), ctx(id))],
    ['DELETE 刪除', (id) => deleteContract(req('DELETE'), ctx(id))],
    ['POST 送簽', (id) => send(req('POST'), ctx(id))],
    ['POST 記錄交付日', (id) => reviewDelivery(req('POST', { delivered_on: '2026-01-01' }), ctx(id))],
    ['POST 複製', (id) => copyContract(req('POST'), ctx(id))],
    ['GET 指派', (id) => getPractitioners(req('GET'), ctx(id))],
    ['PUT 指派', (id) => putPractitioners(req('PUT', { assignments: [] }), ctx(id))],
    ['POST 撤回', (id) => voidContract(req('POST', { reason: '測試撤回' }), ctx(id))],
    ['POST 重寄', (id) => resend(req('POST'), ctx(id))],
    ['GET 簽署連結', (id) => getSignLink(req('GET'), ctx(id))],
    ['GET 文件清單', (id) => getFiles(req('GET'), ctx(id))],
    ['POST 補抓文件', (id) => refetchFiles(req('POST'), ctx(id))],
    ['GET 歷程', (id) => getEvents(req('GET'), ctx(id))],
    ['GET 簽署紀錄', (id) => getSignatureRecords(req('GET'), ctx(id))],
    ['GET PDF 預覽', (id) => getPdf(req('GET'), ctx(id))],
    ['GET 委託標的清單', (id) => getMandateItems(req('GET'), ctx(id))],
    ['PUT 委託標的清單', (id) => putMandateItems(req('PUT', { items: [] }), ctx(id))],
    ['GET 簽署中失效紀錄', (id) => getSigningLapses(req('GET'), ctx(id))],
    ['GET 已簽 PDF', (id) => getSignedPdf(req('GET'), ctx(id))],
    ['GET Audit Trail', (id) => getAuditTrail(req('GET'), ctx(id))],
    ['POST 模擬簽署', (id) => advance(req('POST', { contract_id: id, event: 'signed' }))],
  ];

  it.each(['admin', 'staff', 'viewer'] as const)('合約，呼叫端是 %s', async (role) => {
    const { contractId } = await seed(kit.orgA);
    actAsRole(kit.orgB, role);
    for (const [name, call] of contractCalls) {
      const other = await snap(await call(contractId));
      const missing = await snap(await call(newUlid()));
      expect(other, name).toEqual(CONTRACT_NOT_FOUND);
      expect(missing, name).toEqual(other);
    }
  });

  it.each(['admin', 'staff', 'viewer'] as const)('物件，呼叫端是 %s', async (role) => {
    const { propertyId } = await seed(kit.orgA);
    actAsRole(kit.orgB, role);
    const calls: Array<[string, (id: string) => Promise<Response>]> = [
      ['GET', (id) => getProperty(req('GET'), ctx(id))],
      ['PUT', (id) => putProperty(req('PUT', PROPERTY_BODY), ctx(id))],
      ['DELETE', (id) => deleteProperty(req('DELETE'), ctx(id))],
      ['GET 同產權單位', (id) => listSubletUnits(req('GET'), ctx(id))],
      ['POST 新增分租單位', (id) => createSubletUnit(req('POST', { label: '301' }), ctx(id))],
      ['POST 補建號', (id) => setAnchorKey(req('POST', { city: 'A', town: '01', section: '0001', buildingNo: '100', subNo: '0' }), ctx(id))],
    ];
    for (const [name, call] of calls) {
      const other = await snap(await call(propertyId));
      expect(other, name).toEqual(PROPERTY_NOT_FOUND);
      expect(await snap(await call(newUlid())), name).toEqual(other);
    }
  });

  it('別的組織的資料沒被動過', async () => {
    const { propertyId, contractId } = await seed(kit.orgA);
    actAsRole(kit.orgB, 'admin');
    await putProperty(req('PUT', { ...PROPERTY_BODY, name: '被改' }), ctx(propertyId));
    await deleteContract(req('DELETE'), ctx(contractId));
    actAsRole(kit.orgA, 'admin');
    expect((await json(await getProperty(req('GET'), ctx(propertyId)))).data.name).toBe(PROPERTY_BODY.name);
    expect((await getContract(req('GET'), ctx(contractId))).status).toBe(200);
  });
});
