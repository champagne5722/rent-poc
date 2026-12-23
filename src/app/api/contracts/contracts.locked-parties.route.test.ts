import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadContractWizard } from '@/lib/contract-wizard-load';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT as putContract } from './[id]/route';
import { POST } from './route';

// MIL-212 畫面段甲，補丁二：業者在草稿裡改不了出租人或委託人（甲方）。
// 租賃代管合約的出租人由案件的 lessor 成員帶入，PUT 時保留建立時的值。接縫是 POST /api/contracts 與 PUT /api/contracts/[id]。
// 自管租賃合約沒有鎖：出租人由業者自己填。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, fields: Record<string, unknown>) =>
  putContract(new NextRequest('http://localhost/api/x', { method: 'PUT', body: JSON.stringify({ fields }) }), ctx(id));
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
const fieldsOf = async (contractId: string, orgId = kit.orgA) =>
  (await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [contractId])).rows))[0].fields;

describe('出租人欄位的鎖（補丁二）', () => {
  it('租賃代管合約：PUT 帶別的出租人姓名與 email，伺服器保留建立時帶入的委託人', async () => {
    // 代管租賃案件的主辦組織寫入要有生效中的委託（MIL-245 的凍結規則）：備一份真正生效的，委託人是另一個 party
    const mandator = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人')`, [mandator, `mandator-${mandator.toLowerCase()}@example.com`]));
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandator });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: mandator, scopes: ['repair'] });
    const { propertyId } = granted;
    const created = await post({ property_id: propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    const before = await fieldsOf(id);
    expect(before.landlordName).toBe('王大明');
    expect(before.landlordEmail).toMatch(/^mandator-/);

    const res = await put(id, { landlordName: '冒名者', landlordEmail: 'fake@example.com', tenantName: '承租人甲', tenantEmail: 'tenant@example.com' });
    expect(res.status).toBe(200);
    const after = await fieldsOf(id);
    expect(after.landlordName).toBe(before.landlordName);
    expect(after.landlordEmail).toBe(before.landlordEmail);
    // 承租人不在鎖內，照常存
    expect(after.tenantName).toBe('承租人甲');
    // 畫面端經精靈的載入資料拿到同一份判斷，欄位停用
    const wizard = await loadContractWizard(id);
    expect(wizard.kind === 'ok' && wizard.lockedPartyRoles).toEqual(['party_a']);
  });

  it('自管租賃合約：出租人沒有整個鎖，Email 照屋主自己填的存；姓名是核對過的姓名，請求裡的值不收（#1286）', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgB });
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const created = await post({ property_id: propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    const res = await put(id, { landlordName: '自己填的出租人', landlordEmail: 'own@example.com' });
    expect(res.status).toBe(200);
    expect(await fieldsOf(id, kit.orgB)).toMatchObject({ landlordName: '王大明', landlordEmail: 'own@example.com' });
    const wizard = await loadContractWizard(id);
    expect(wizard.kind === 'ok' && wizard.lockedPartyRoles).toEqual([]);
  });
});
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const created = await post({ property_id: propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    const res = await put(id, { landlordName: '自己填的出租人', landlordEmail: 'own@example.com' });
    expect(res.status).toBe(200);
    expect(await fieldsOf(id, kit.orgB)).not.toMatchObject({ landlordName: '自己填的出租人' });
    expect(await fieldsOf(id, kit.orgB)).toMatchObject({ landlordName: '王大明' });
    const wizard = await loadContractWizard(id);
    expect(wizard.kind === 'ok' && wizard.lockedPartyRoles).toEqual(['party_a']);
  });
});
