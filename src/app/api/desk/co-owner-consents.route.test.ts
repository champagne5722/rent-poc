import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postDecision } from '@/app/api/desk/co-owner-consents/[id]/decision/route';
import { POST as postEnd } from '@/app/api/desk/co-owner-consents/[id]/end/route';
import { GET as getFile } from '@/app/api/desk/co-owner-consents/[id]/file/route';
import { GET as getDetail } from '@/app/api/desk/co-owner-consents/[id]/route';
import { GET as listConsents, POST as uploadConsent } from '@/app/api/contracts/[id]/co-owner-consents/route';
import { POST as postNotice } from '@/app/api/contracts/[id]/co-owner-consents/notice/route';
import { POST as createRoute } from '@/app/api/contracts/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, nextAnchorKey, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import type { FileStore } from '@/lib/file-store';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const held = vi.hoisted(() => ({ kit: undefined as unknown as PracticeKit }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: (...args: Parameters<FileStore['write']>) => held.kit.store.write(...args),
    read: (...args: Parameters<FileStore['read']>) => held.kit.store.read(...args),
    exists: (...args: Parameters<FileStore['exists']>) => held.kit.store.exists(...args),
    delete: (...args: Parameters<FileStore['delete']>) => held.kit.store.delete(...args),
  }),
}));
let kit: PracticeKit;

// MIL-227 資料段二甲：審核台核對共有人同意書的 route（/api/desk/co-owner-consents/[id]）。
// 王先生是甲組織，弟弟是乙組織，各持二分之一。資料庫函式本身的案例在 src/lib/pg/co-owner-consent-review.test.ts。

beforeAll(async () => {
  kit = await setupPracticeKit();
  held.kit = kit;
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TEST_USER_ID, TEST_PARTY_ID]);
    for (const orgId of [kit.kit.orgA, kit.kit.orgB]) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, TEST_USER_ID]);
    }
  });
  actAs(kit.kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n同意書內容：王○華同意出租');
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
const TODAY = new Date().toISOString().slice(0, 10);
const post = (body: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) });

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

/** 王先生（甲）建立並核對通過一個帶所有權部的物件，備一份草稿合約，同意告知，上傳一份同意書。 */
async function wangUploaded() {
  actAs(kit.kit.orgA);
  const anchorKey = nextAnchorKey();
  const propertyId = await createPropertyAt(kit.kit, 'verified', { roster: twoHalves(1), anchorKey });
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(created.status).toBe(201);
  const contractId = (await json(created)).data.id as string;
  expect((await postNotice(post({ decision: 'agree', version: currentNoticeVersion('co_owner_consent_pii') }), ctx(contractId))).status).toBe(200);
  const form = new FormData();
  form.set('kind', 'consent_letter');
  form.set('covered_rows', JSON.stringify(BROTHER));
  form.set('file', new File([PDF as BlobPart], '同意書.pdf', { type: 'application/pdf' }));
  const uploaded = await uploadConsent(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(contractId));
  expect(uploaded.status).toBe(201);
  return { contractId, consentId: (await json(uploaded)).data.id as string, anchorKey };
}

const listOf = async (contractId: string) => (await json(await listConsents(new NextRequest('http://localhost/x'), ctx(contractId)))).data;
const auditOf = (orgId: string) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ action: string; actor_type: string; payload: Json }>(`SELECT action, actor_type, payload FROM audit.events ORDER BY seq`)).rows);

const VERIFY = { verdict: 'verify', template_version: 'v1', is_template: true, sign_lease: true, sign_pii: true, no_id_number: true };

describe('身分：只有平台營運者', () => {
  it('組織成員（含屋主自己）四個 route 都回 403，沒有任何寫入', async () => {
    const { consentId, contractId } = await wangUploaded();
    expect((await getDetail(new NextRequest('http://localhost/x'), ctx(consentId))).status).toBe(403);
    expect((await postDecision(post(VERIFY), ctx(consentId))).status).toBe(403);
    expect((await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: TODAY }), ctx(consentId))).status).toBe(403);
    expect((await getFile(new NextRequest('http://localhost/x'), ctx(consentId))).status).toBe(403);
    expect((await listOf(contractId)).consents[0].status).toBe('pending_review');
  });

  it('ID 格式不對：404，與不存在相同', async () => {
    await wangUploaded();
    await actAsOperator();
    for (const id of ['x', newUlid()]) {
      expect((await getDetail(new NextRequest('http://localhost/x'), ctx(id))).status).toBe(404);
      expect((await postDecision(post(VERIFY), ctx(id))).status).toBe(404);
      expect((await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: TODAY }), ctx(id))).status).toBe(404);
      expect((await getFile(new NextRequest('http://localhost/x'), ctx(id))).status).toBe(404);
    }
  });
});

describe('核對流程', () => {
  it('詳情、讀原檔（寫 vault.read）、通過、屋主看到人數合計、記錄撤回', async () => {
    const { consentId, contractId } = await wangUploaded();
    await actAsOperator();

    const detail = await getDetail(new NextRequest('http://localhost/x'), ctx(consentId));
    expect(detail.status).toBe(200);
    const { data } = await json(detail);
    expect(data.header).toMatchObject({ id: consentId, status: 'open', consentId, claimantOrgId: kit.kit.orgA });
    expect(data.preview).toMatchObject({
      consentId, contractId, kind: 'consent_letter', seq: 1, resolution: null, ended: false, problem: null,
      entries: [{ recordedRowNo: 2, currentRowNo: 2, holderMasked: '王○華', registrationSeq: '0002', share: { num: 1, den: 2 } }],
      fileUrl: `/api/desk/co-owner-consents/${consentId}/file`,
    });
    expect(JSON.stringify(data)).not.toMatch(/object_key|sha256|org\/.+co-owner-consents/);

    const file = await getFile(new NextRequest('http://localhost/x'), ctx(consentId));
    expect(file.status).toBe(200);
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(file.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
    const reads = (await auditOf(kit.kit.orgA)).filter((e) => e.action === 'vault.read');
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ actor_type: 'operator', payload: { contract_id: contractId, reader: 'operator' } });

    const verified = await postDecision(post({ ...VERIFY, period_start: '2026-11-01', period_end: '2099-10-31', scope_note: '文件另寫：期間得續約一次' }), ctx(consentId));
    expect(verified.status).toBe(200);
    expect((await json(verified)).data).toEqual({ outcome: 'verified' });
    expect((await postDecision(post(VERIFY), ctx(consentId))).status).toBe(409);

    actAs(kit.kit.orgA);
    const listed = await listOf(contractId);
    expect(listed.consents[0]).toMatchObject({ status: 'verified', reject_reason: null, ended_reason: null, period_start: '2026-11-01', period_end: '2099-10-31' });
    expect(listed.summary).toMatchObject({ status: 'evaluated', verified_count: 1, agreed_count: 2, total: 2, required_count: 2, met: true });
    expect(JSON.stringify(listed.summary)).not.toMatch(/王|row_no|holder/);

    await actAsOperator();
    const ended = await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: TODAY }), ctx(consentId));
    expect(ended.status).toBe(200);
    expect((await json(ended)).data).toEqual({ outcome: 'ended', after_signing: false });
    const again = await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: TODAY }), ctx(consentId));
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('already_ended');

    actAs(kit.kit.orgA);
    const after = await listOf(contractId);
    expect(after.consents[0]).toMatchObject({ status: 'ended', ended_reason: 'lease_consent_withdrawn' });
    expect(after.summary).toMatchObject({ verified_count: 0, agreed_count: 1, met: false });
    const actions = (await auditOf(kit.kit.orgA)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['co_owner_consent.upload', 'vault.read', 'co_owner_consent.verify', 'co_owner_consent.end']));
  });

  it('退回只收固定原因碼：自由文字 400，退回夾帶核對欄位 400，退回之後屋主看到原因碼', async () => {
    const { consentId, contractId } = await wangUploaded();
    await actAsOperator();
    expect(await json(await postDecision(post({ verdict: 'reject', reject_reason: '王先生說不行' }), ctx(consentId)))).toMatchObject({ field: 'reject_reason' });
    expect((await postDecision(post({ verdict: 'reject', reject_reason: 'unreadable', scope_note: '寫了姓名' }), ctx(consentId))).status).toBe(400);
    expect((await postDecision(post({ verdict: 'maybe' }), ctx(consentId))).status).toBe(400);
    const rejected = await postDecision(post({ verdict: 'reject', reject_reason: 'contains_id_number_or_copy' }), ctx(consentId));
    expect(rejected.status).toBe(200);
    expect((await json(rejected)).data).toEqual({ outcome: 'rejected' });
    actAs(kit.kit.orgA);
    const listed = await listOf(contractId);
    expect(listed.consents[0]).toMatchObject({ status: 'rejected', reject_reason: 'contains_id_number_or_copy' });
    expect(listed.summary).toMatchObject({ verified_count: 0, met: false });
  });

  it('通過的條件沒滿足：422 checks_failed 與 detail，什麼都沒寫；格式錯誤：400', async () => {
    const { consentId, contractId } = await wangUploaded();
    await actAsOperator();
    const failed = await postDecision(post({ ...VERIFY, sign_pii: false }), ctx(consentId));
    expect(failed.status).toBe(422);
    expect(await json(failed)).toMatchObject({ code: 'checks_failed', detail: 'sign_pii' });
    expect((await postDecision(post({ ...VERIFY, template_version: 'v9' }), ctx(consentId))).status).toBe(400);
    expect((await postDecision(post({ ...VERIFY, period_start: '2026-02-30' }), ctx(consentId))).status).toBe(400);
    expect((await postDecision(post({ ...VERIFY, scope_note: '備註 A123456789' }), ctx(consentId))).status).toBe(400);
    actAs(kit.kit.orgA);
    expect((await listOf(contractId)).consents[0].status).toBe('pending_review');
  });

  it('只有已通過的同意書能記錄撤回；請求日期在未來 400；原因碼不在清單 400', async () => {
    const { consentId } = await wangUploaded();
    await actAsOperator();
    const notVerified = await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: TODAY }), ctx(consentId));
    expect(notVerified.status).toBe(409);
    expect((await json(notVerified)).code).toBe('not_verified');
    expect((await postEnd(post({ reason: 'lease_consent_withdrawn', requested_on: '2999-01-01' }), ctx(consentId))).status).toBe(400);
    expect((await postEnd(post({ reason: '共有人不高興', requested_on: TODAY }), ctx(consentId))).status).toBe(400);
  });

  it('合約已送簽：重驗不過，422 recheck_failed 與 problem，營運者改用退回', async () => {
    const { consentId, contractId } = await wangUploaded();
    await kit.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await actAsOperator();
    const res = await postDecision(post(VERIFY), ctx(consentId));
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ code: 'recheck_failed', problem: 'contract_not_draft' });
    const rejected = await postDecision(post({ verdict: 'reject', reject_reason: 'covered_rows_mismatch' }), ctx(consentId));
    expect(rejected.status).toBe(200);
  });

  it('弟弟（乙）看不到這份合約的同意書：列表與王先生的合約不存在相同', async () => {
    const { contractId, anchorKey } = await wangUploaded();
    actAs(kit.kit.orgB);
    const propertyId = await createPropertyAt(kit.kit, 'verified', { roster: twoHalves(2), anchorKey });
    expect(propertyId).toBeTruthy();
    const mine = await listConsents(new NextRequest('http://localhost/x'), ctx(contractId));
    const missing = await listConsents(new NextRequest('http://localhost/x'), ctx(newUlid()));
    expect(mine.status).toBe(404);
    expect(await json(mine)).toEqual(await json(missing));
  });
});
