import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { FAKE_ACCOUNT, FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS as P } from '@/lib/lease-payment-terms/terms';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getOne, PUT as putContract } from './[id]/route';
import { POST } from './route';

// 包租契約書 v6 與轉租契約書 v5 的租金支付、費用負擔與雙方約定事項（#1316）。接縫是 route：存草稿、讀草稿、PDF、送簽前檢查與收款帳號的保護。
// 新草稿綁的版本不變（template-registry 的 NEW_DRAFT_VERSION_CAP），新版本用 NEW_DRAFT_TEMPLATE_VERSIONS 指定。連線是 PGlite 的 app_rw，RLS 生效。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());

const OWNER_PARTY = newUlid();
beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1316@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const put = (id: string, fields: Record<string, unknown>) => putContract(req('PUT', { fields }), ctx(id));
const read = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data;
type Q = { query: <R>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };
const asHost = <T,>(fn: (tx: Q) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => fn(tx as unknown as Q));
const stored = async (id: string) => asHost(async (tx) => (await tx.query<{ fields: Record<string, any> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields); // eslint-disable-line @typescript-eslint/no-explicit-any

type Type = 'master_lease' | 'sublease';
/** 還沒開放給新草稿的版本，與新草稿現在綁的版本。 */
const NEW_VERSION = { master_lease: 6, sublease: 5 } as const;

/** 業者建一份包租草稿；`sublease` 時包租生效後再建轉租草稿。`latest` 是 false 時綁新草稿現在的版本。 */
async function createDraft(type: Type, { latest = true }: { latest?: boolean } = {}): Promise<string> {
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', latest ? 'master_lease:6,sublease:5' : '');
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const master = await POST(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }));
  expect(master.status, await master.clone().text()).toBe(201);
  const { id: masterId, case_id: caseId } = (await json(master)).data;
  if (type === 'master_lease') return masterId;
  await activateCase(kit, kit.orgA, caseId, { startDate: '2027-01-01', endDate: '2029-12-31' });
  const sub = await POST(req('POST', { property_id: g.propertyId, case_kind: 'sublease' }));
  expect(sub.status, await sub.clone().text()).toBe(201);
  return (await json(sub)).data.id;
}

const TRANSFER = { ...FILLED_LEASE_PAYMENT_TERMS, electricityBilling: undefined, rentPayment: 'transfer' as const, transferBank: '測試銀行信義分行', transferAccountName: '王大明', transferAccount: FAKE_ACCOUNT };
const MASKED = '****-****-6789';

describe.each(['master_lease', 'sublease'] as const)('%s：存草稿', (type) => {
  it('新版本收 paymentTerms 與 leaseTerms，讀得回來；完整帳號不在合約欄位', async () => {
    const id = await createDraft(type);
    expect((await stored(id)).templateVersion).toBe(NEW_VERSION[type]);
    const leaseTerms = { earlyTermination: 'not_allowed', notarization: 'agreed', enforcement: 'not_agreed' };
    const res = await put(id, { paymentTerms: { ...TRANSFER, notarizationAgentFee: 1000, notarizationAgentFeePayer: 'split' }, leaseTerms });
    expect(res.status, await res.clone().text()).toBe(200);
    const { fields } = await read(id);
    expect(fields.leaseTerms).toEqual(leaseTerms);
    expect(fields.paymentTerms).toMatchObject({ rentPayment: 'transfer', transferAccount: FAKE_ACCOUNT, transferAccountMasked: MASKED, notarizationAgentFee: 1000, notarizationAgentFeePayer: 'split' });
    expect(JSON.stringify(await stored(id))).not.toContain(FAKE_ACCOUNT);
  });

  it.each([
    ['租金支付的選項不對', { paymentTerms: { rentPayment: 'cheque' } }, `${P.rentPayment}的選項有誤`],
    ['公證代辦費是負數', { paymentTerms: { notarizationAgentFee: -1 } }, `${P.notarizationAgentFee}必須是 0 以上的整數`],
    ['得否終止的選項不對', { leaseTerms: { earlyTermination: 'maybe' } }, '期限屆滿前得否終止租約的選項有誤'],
    ['不認得的約定事項', { leaseTerms: { hacked: 1 } }, '雙方約定事項有不認得的欄位'],
  ])('新版本的形狀檢查：%s 回 400，草稿不變', async (_name, fields, error) => {
    const id = await createDraft(type);
    const before = await stored(id);
    const res = await put(id, fields);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(error);
    expect(await stored(id)).toEqual(before);
  });

  it('新草稿現在綁的版本存檔行為不變：paymentTerms 丟掉、不檢查，不寫帳號表；leaseTerms 不檢查', async () => {
    const id = await createDraft(type, { latest: false });
    expect((await stored(id)).templateVersion).toBeLessThan(NEW_VERSION[type]);
    const res = await put(id, { paymentTerms: { ...TRANSFER, rentPayment: 'cheque' }, leaseTerms: { hacked: 1 }, extra: 'x' });
    expect(res.status).toBe(200);
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('paymentTerms');
    expect(fields).toMatchObject({ leaseTerms: { hacked: 1 }, extra: 'x' });
    expect(await asHost(async (tx) => (await tx.query('SELECT 1 FROM org.contract_payee_accounts')).rows)).toEqual([]);
  });
});

describe('供他人居住與室內裝修的同意', () => {
  it('包租收，轉租回 400（轉租公告沒有這兩項）', async () => {
    const leaseTerms = { otherUse: 'not_allowed', renovation: 'allowed', renovationCostPayer: 'party_b' };
    expect((await put(await createDraft('master_lease'), { leaseTerms })).status).toBe(200);
    const res = await put(await createDraft('sublease'), { leaseTerms });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('雙方約定事項有不認得的欄位');
  });
});
