import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedMandateCase, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { checkLeasingAuthorityPreconditions, type LeasingAuthoritySendFacts } from '@/lib/leasing-authority/preconditions';
import { CO_OWNER_CONSENT_NOT_MET_MESSAGE } from '@/lib/ownership/consent-threshold';
import { threeThirds, twoHalves } from '@/lib/ownership/outcome-cases';
import { loadLeasingAuthorityFacts } from '@/lib/ownership/send-facts';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { loadContractWizard } from '@/lib/contract-wizard-load';
import { loadSendInputs } from '@/lib/practitioner-assignment/send';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { GET as getContract } from './[id]/route';
import { POST } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-210 後半資料段二：業者的閘與權源接點。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。業者沒有任何所有權節點，物件的核對狀態與出租權源都來自申請。
// 四個呼叫點（建案、舊路徑建約、送簽與預覽、精靈）都經 getOwnershipGate，這裡逐一確認它們讀到同一個結果。
// 申請用 grantPropertyToPractice 備：屋主走真實流程登錄並核對，registry 寫一份已接受的申請，業者組織建來源列。
// 真實的接受流程在 practice-visibility.route.test.ts 與冒煙腳本。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
const preview = (id: string) => getPractitioners(new NextRequest('http://localhost/x'), ctx(id));

function actAsPractice(orgId = kit.orgA): void {
  actAsContext({ kind: 'org', orgId, orgKind: 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
}
function actAsOwner(orgId = kit.orgB): void {
  actAsContext({ kind: 'org', orgId, orgKind: 'owner', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
}

const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
const rows = <T>(orgId: string, sql: string, params: unknown[] = []) => asOrg(orgId, async (tx) => (await tx.query<T>(sql, params)).rows);

const endRequest = (requestId: string) =>
  kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [requestId]));

/** 送簽前提裡出租權源與物件核對的原因碼。 */
const AUTHORITY_CODES = ['no_primary_authority', 'primary_authority_pending', 'primary_authority_failed', 'primary_authority_lapsed', 'missing_documents', 'upstream_not_verified', 'property_not_verified'];
const reasonCodes = (body: Record<string, any>): string[] => (body.data.evaluation.reasons as Array<{ code: string }>).map((r) => r.code); // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

describe('業者接受申請後：建案、擬約、送簽前提', () => {
  it('租賃代管案件：在受託的整戶單位上建案、擬約，出租權源是 mandate_request，送簽前提的權源與物件核對都通過，業者沒有任何節點', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
    expect(await rows(kit.orgA, 'SELECT id FROM org.ownership_nodes')).toEqual([]);
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: granted.propertyId });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const { id } = (await json(created)).data as { id: string };

    // 送簽前提：出租權源是申請，狀態已核對，沒有文件要補
    const facts = await asOrg<LeasingAuthoritySendFacts | undefined>(kit.orgA, async (tx) =>
      loadLeasingAuthorityFacts(tx, { contract_type: 'lease', property_id: granted.propertyId }),
    );
    expect(facts?.primaryAuthority).toEqual({ id: granted.requestId, kind: 'mandate_request', status: 'verified', providedDocuments: [] });
    expect(facts?.propertyNotVerified).toBe(false);
    expect(checkLeasingAuthorityPreconditions(facts!)).toEqual({ blocked: false, reasons: [] });

    // 送簽預覽（與送簽用同一組事實）沒有任何權源或物件核對的原因
    const body = await json(await preview(id));
    expect(reasonCodes(body).filter((c) => AUTHORITY_CODES.includes(c))).toEqual([]);
    expect(reasonCodes(body)).not.toContain('co_owner_consent_below_threshold');
  });

  it('精靈、送簽預覽與送簽用的事實讀到同一個結果（四個呼叫點共用 getOwnershipGate）', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(1) });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    const { id } = (await json(created)).data as { id: string };
    const previewReasons = (await json(await preview(id))).data.evaluation.reasons;
    actAsPractice();
    const wizard = await loadContractWizard(id);
    expect(wizard.kind).toBe('ok');
    if (wizard.kind === 'ok') expect(JSON.stringify(wizard.practitioners?.evaluation.reasons)).toBe(JSON.stringify(previewReasons));
    const inputs = await asOrg<Awaited<ReturnType<typeof loadSendInputs>>>(kit.orgA, async (tx) => loadSendInputs(tx, id));
    expect((inputs.leasingAuthority as LeasingAuthoritySendFacts | undefined)?.primaryAuthority).toMatchObject({ kind: 'master_lease', status: 'verified' });
    expect(inputs.coOwnerConsent).toEqual({ status: 'practice', met: false });
  });

  it('包租案件：出租權源是 master_lease', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    expect(created.status).toBe(201);
    const facts = await asOrg<LeasingAuthoritySendFacts | undefined>(kit.orgA, async (tx) =>
      loadLeasingAuthorityFacts(tx, { contract_type: 'master_lease', property_id: granted.propertyId }),
    );
    expect(facts?.primaryAuthority).toMatchObject({ id: granted.requestId, kind: 'master_lease', status: 'verified' });
    expect(checkLeasingAuthorityPreconditions(facts!).blocked).toBe(false);
  });

  it('舊路徑（不帶 case_kind）已關閉：申請有效也回 400 與 case_kind_required，不建任何資料', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    actAsPractice();
    const created = await post({ contract_type: 'master_lease', property_id: granted.propertyId });
    expect(created.status).toBe(400);
    expect((await json(created)).code).toBe('case_kind_required');
    const counted = await asOrg<{ n: number }[]>(kit.orgA, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts')).rows);
    expect(counted[0].n).toBe(0);
  });

  it('屋主結束申請：建案被擋，與物件不存在的回應逐位元相同；已建的合約的送簽前提與沒有權源相同', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    expect(created.status).toBe(201);
    const { id } = (await json(created)).data as { id: string };
    expect(reasonCodes(await json(await preview(id))).filter((c) => AUTHORITY_CODES.includes(c))).toEqual([]);

    await endRequest(granted.requestId);

    actAsPractice();
    const missing = await snap(await post({ property_id: newUlid(), case_kind: 'master_lease' }));
    expect(await snap(await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }))).toEqual(missing);
    // 舊路徑已關閉：不論物件存不存在、申請有沒有結束，回應逐位元相同，不洩漏任何事實
    const legacyMissing = await snap(await post({ contract_type: 'master_lease', property_id: newUlid() }));
    expect(await snap(await post({ contract_type: 'master_lease', property_id: granted.propertyId }))).toEqual(legacyMissing);
    expect(legacyMissing.status).toBe(400);

    // 已建的合約：業者讀不到物件，送簽前提與「物件沒有通過核對」相同（沒有 primary_authority_* 之類能看出曾經有申請的原因）
    const after = reasonCodes(await json(await preview(id))).filter((c) => AUTHORITY_CODES.includes(c));
    expect(after).toEqual(['property_not_verified']);
    const facts = await asOrg<LeasingAuthoritySendFacts | undefined>(kit.orgA, async (tx) =>
      loadLeasingAuthorityFacts(tx, { contract_type: 'master_lease', property_id: granted.propertyId }),
    );
    expect(facts?.primaryAuthority).toBeNull();
    expect(facts?.propertyNotVerified).toBe(true);
  });

  it('申請失效（接受後 31 天沒送出合約）：與結束相同', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [granted.requestId]));
    actAsPractice();
    const missing = await snap(await post({ property_id: newUlid(), case_kind: 'master_lease' }));
    expect(await snap(await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }))).toEqual(missing);
  });
});

describe('共有的物件：業者送簽只得到布林', () => {
  const draftOn = async (granted: { propertyId: string; requestId: string }): Promise<string> => {
    actAsPractice();
    // 包租案件必須帶來源申請（MIL-211）
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    expect(created.status).toBe(201);
    return ((await json(created)).data as { id: string }).id;
  };

  it('王先生與弟弟共有（各 1/2），甲受王先生委託：送簽前提回沒達標，原因碼固定，回應沒有名單、人數與差距', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(1) });
    const id = await draftOn(granted);
    const body = await json(await preview(id));
    const consent = (body.data.evaluation.reasons as Array<Record<string, any>>).filter((r) => r.code.startsWith('co_owner_consent')); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(consent).toEqual([{ code: 'co_owner_consent_below_threshold', message: CO_OWNER_CONSENT_NOT_MET_MESSAGE }]);
    // 回應整份沒有屋主與共有人的資料
    const text = JSON.stringify(body);
    for (const secret of ['王○華', 'candidates', 'minimalRows', 'agreedShare', 'countGap', 'coOwnerConsent', kit.orgB, granted.ownerPropertyId]) expect(text).not.toContain(secret);

    // 送簽用的事實：只有布林
    const inputs = await asOrg<Awaited<ReturnType<typeof loadSendInputs>>>(kit.orgA, async (tx) => loadSendInputs(tx, id));
    expect(inputs.coOwnerConsent).toEqual({ status: 'practice', met: false });
  });

  it('各 1/3 三人，一人出面：回應與各 1/2 逐位元相同，業者看不出共有人數', async () => {
    const half = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(1) });
    const third = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: threeThirds(1), anchorKey: nextAnchorKey() });
    const reasonsOf = async (g: { propertyId: string; requestId: string }) => JSON.stringify((await json(await preview(await draftOn(g)))).data.evaluation.reasons.filter((r: { code: string }) => r.code.startsWith('co_owner_consent')));
    expect(await reasonsOf(half)).toBe(await reasonsOf(third));
  });

  it('單獨所有：沒有同意的原因；沒有所有權部的舊物件照舊不擋', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    const id = await draftOn(granted);
    const body = await json(await preview(id));
    expect(reasonCodes(body).filter((c) => c.startsWith('co_owner_consent'))).toEqual([]);
    const inputs = await asOrg<Awaited<ReturnType<typeof loadSendInputs>>>(kit.orgA, async (tx) => loadSendInputs(tx, id));
    expect(inputs.coOwnerConsent).toEqual({ status: 'practice', met: true });
  });

  it('租賃代管案件（屋主出租、業者代管）也用屋主的同意狀態', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', roster: twoHalves(1) });
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: granted.propertyId });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'lease' });
    expect(created.status).toBe(201);
    const { id } = (await json(created)).data as { id: string };
    const body = await json(await preview(id));
    expect(reasonCodes(body)).toContain('co_owner_consent_below_threshold');
  });

  it('兩位共有人各送一份申請給同一家業者：每份申請各依自己的屋主評估，各 1/2 一個人出面都沒達標', async () => {
    const orgC = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '弟弟', 'owner')`, [orgC]));
    const key = nextAnchorKey();
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(1), anchorKey: key });
    const second = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, ownerOrgId: orgC, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(2), anchorKey: key });
    const id = await draftOn(first);
    const inputs = await asOrg<Awaited<ReturnType<typeof loadSendInputs>>>(kit.orgA, async (tx) => loadSendInputs(tx, id));
    expect(inputs.coOwnerConsent).toEqual({ status: 'practice', met: false });
    expect(second.requestId).not.toBe(first.requestId);
  });
});

describe('業者不能自己植入節點或單位', () => {
  it('舊測試的寫法已不可行：業者組織沒有申請時，物件列不存在，建案與屋主的回應不因業者的嘗試而改變', async () => {
    actAsOwner();
    const ownerProperty = await createPropertyAt(kit, 'verified', { orgId: kit.orgB });
    const [{ rental_unit_id: unitId }] = await rows<{ rental_unit_id: string }>(kit.orgB, 'SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerProperty]);
    const read = async () => JSON.stringify(await rows(kit.orgB, 'SELECT id, rental_unit_id, name, source_request_id FROM org.properties ORDER BY id'));
    const before = await read();

    // 甲沒有申請：直接寫物件列被擋，與單位不存在相同
    const attempt = (id: string) =>
      asOrg(kit.orgA, (tx) =>
        tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'x', 'y')`, [newUlid(), kit.orgA, id]),
      ).then(
        () => null,
        (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }),
      );
    const missing = await attempt(newUlid());
    expect(missing?.code).toBe('23503');
    expect(await attempt(unitId)).toEqual(missing);
    expect(await rows(kit.orgA, 'SELECT id FROM org.properties')).toEqual([]);

    // 乙（屋主）的資料沒有任何變化，甲也讀不到錨點
    expect(await read()).toBe(before);
    expect(await rows(kit.orgA, 'SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).toEqual([]);
  });

  it('GET /api/contracts/[id] 以外的合約讀取不受影響：業者自己的合約，申請結束後仍然讀得到（快照）', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    actAsPractice();
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    const { id } = (await json(created)).data as { id: string };
    await endRequest(granted.requestId);
    actAsPractice();
    expect((await getContract(new NextRequest('http://localhost/x'), ctx(id))).status).toBe(200);
  });
});
