import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postDecision } from '@/app/api/desk/co-owner-consents/[id]/decision/route';
import { POST as createContract } from '@/app/api/contracts/route';
import { GET as getPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { CONSENT_FILE_MAX_BYTES, FORM_REQUIREMENTS_NOTE } from '@/lib/co-owner-consent';
import { currentNoticeVersion } from '@/lib/consent';
import type { FileStore } from '@/lib/file-store';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { loadSendInputs } from '@/lib/practitioner-assignment/send';
import { withTx } from '@/lib/pg/database';
import { actAsContext, actAsError, actAsParty, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { Unauthenticated, type OrgRole } from '@/lib/request-context';
import { GET as getFile } from './[id]/units/[unitId]/co-owner-consents/[consentId]/file/route';
import { POST as postWithdraw } from './[id]/units/[unitId]/co-owner-consents/[consentId]/withdraw/route';
import { POST as postNotice } from './[id]/units/[unitId]/co-owner-consents/notice/route';
import { GET as listConsents, POST as uploadConsent } from './[id]/units/[unitId]/co-owner-consents/route';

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

// MIL-227 資料段二丙：屋主為業者主辦的申請補共有人同意書。接縫是
// /api/mandate-requests/[id]/units/[unitId]/co-owner-consents 底下的 route。
// 甲組織（orgA）是業者，乙組織（orgB）是屋主王先生（第 1 列，各 1/2），丙組織是無關的屋主組織。
// 資料庫函式本身的案例在 src/lib/pg/co-owner-consent-request.test.ts。

let orgC: string;
beforeAll(async () => {
  kit = await setupPracticeKit();
  held.kit = kit;
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  orgC = newUlid();
  await seedPracticeOrg(kit.kit, { orgId: kit.kit.orgA });
  await kit.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '丙方')`, [orgC]);
    for (const orgId of [kit.kit.orgB, orgC]) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, TEST_USER_ID]);
    }
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const json = (res: Response) => res.json() as Promise<Json>;
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const PDF = new TextEncoder().encode('%PDF-1.7\n同意書內容：王○華同意出租');
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
const idCtx = (id: string, unitId: string) => ({ params: Promise.resolve({ id, unitId }) });
const itemCtx = (id: string, unitId: string, consentId: string) => ({ params: Promise.resolve({ id, unitId, consentId }) });
const post = (body: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) });

function actAsOrg(orgId: string, orgKind: 'owner' | 'practice', role: OrgRole = 'admin'): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: orgKind === 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}
const actAsOwner = (orgId = kit.kit.orgB, role: OrgRole = 'admin') => actAsOrg(orgId, 'owner', role);
const actAsPractice = () => actAsOrg(kit.kit.orgA, 'practice');
async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

const list = (id: string, unitId: string) => listConsents(new NextRequest('http://localhost/x'), idCtx(id, unitId));
const notice = (id: string, unitId: string, decision: unknown = 'agree') => postNotice(post({ decision, version: currentNoticeVersion('co_owner_consent_pii') }), idCtx(id, unitId));
const noticeWith = (id: string, unitId: string, body: Json) => postNotice(post(body), idCtx(id, unitId));

interface UploadOptions {
  kind?: string | null;
  covered?: unknown;
  file?: { bytes: Uint8Array; name: string; type: string } | null;
}
function uploadForm(options: UploadOptions = {}): FormData {
  const form = new FormData();
  const kind = options.kind === undefined ? 'consent_letter' : options.kind;
  const covered = options.covered === undefined ? BROTHER : options.covered;
  const file = options.file === undefined ? { bytes: PDF, name: '同意書.pdf', type: 'application/pdf' } : options.file;
  if (kind !== null) form.set('kind', kind);
  if (covered !== null) form.set('covered_rows', typeof covered === 'string' ? covered : JSON.stringify(covered));
  if (file) form.set('file', new File([file.bytes as BlobPart], file.name, { type: file.type }));
  return form;
}
const upload = (id: string, unitId: string, options: UploadOptions = {}) =>
  uploadConsent(new NextRequest('http://localhost/x', { method: 'POST', body: uploadForm(options) }), idCtx(id, unitId));
const readFile = (id: string, unitId: string, consentId: string) => getFile(new NextRequest('http://localhost/x'), itemCtx(id, unitId, consentId));
const withdraw = (id: string, unitId: string, consentId: string) => postWithdraw(new NextRequest('http://localhost/x', { method: 'POST' }), itemCtx(id, unitId, consentId));

/** 業者（orgA）持有王先生（orgB，第 1 列，各 1/2）的物件，申請已接受。 */
async function wangRequest() {
  const granted = await grantPropertyToPractice(kit.kit, {
    practiceOrgId: kit.kit.orgA,
    kind: 'master_lease',
    submittedByPartyId: TEST_PARTY_ID,
    roster: twoHalves(1),
  });
  actAsOwner();
  return { requestId: granted.requestId, unitId: granted.unitId, propertyId: granted.propertyId };
}
const ready = async () => {
  const w = await wangRequest();
  expect((await notice(w.requestId, w.unitId)).status).toBe(200);
  return w;
};

const consentFiles = () => kit.storeFiles().filter((f) => f.includes('co-owner-consents'));
const auditActions = (orgId: string) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ action: string; object_id: string; payload: Json }>(`SELECT action, object_id, payload FROM audit.events ORDER BY seq`)).rows);
const VERIFY = { verdict: 'verify', template_version: 'v1', is_template: true, sign_lease: true, sign_pii: true, no_id_number: true };

describe('列表與告知', () => {
  it('還沒同意告知：notice.agreed 是 false，帶上傳說明、大小上限與這個單位的人數合計', async () => {
    const { requestId, unitId } = await wangRequest();
    const res = await list(requestId, unitId);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ request_id: requestId, rental_unit_id: unitId, consents: [], has_pending: false, requirements: FORM_REQUIREMENTS_NOTE, max_bytes: CONSENT_FILE_MAX_BYTES });
    expect(data.notice).toMatchObject({ notice_type: 'co_owner_consent_pii', version: currentNoticeVersion('co_owner_consent_pii'), agreed: false });
    expect(data.summary).toMatchObject({ status: 'evaluated', verified_count: 0, agreed_count: 1, total: 2, met: false });
    expect(JSON.stringify(data.summary)).not.toMatch(/王|row_no|holder/);
  });

  it('同意告知之後 agreed 為 true；反對之後是 false；格式錯誤 400。告知同意寫稽核事件，不放姓名', async () => {
    const { requestId, unitId } = await wangRequest();
    expect((await json(await notice(requestId, unitId))).data.notice.agreed).toBe(true);
    expect((await json(await notice(requestId, unitId, 'object'))).data.notice.agreed).toBe(false);
    expect((await notice(requestId, unitId, 'maybe')).status).toBe(400);
    const recorded = (await auditActions(kit.kit.orgB)).filter((e) => e.action === 'consent.record' && e.payload.notice_type === 'co_owner_consent_pii');
    expect(recorded.map((e) => e.payload.decision)).toEqual(['agree', 'object']);
    expect(JSON.stringify(recorded)).not.toMatch(/@|王/);
  });

  // MIL-262：同意紀錄記的版本必須等於使用者讀到的版本
  const current = currentNoticeVersion('co_owner_consent_pii');
  const consentRows = () =>
    withTx({ kind: 'org', orgId: kit.kit.orgB, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query("SELECT decision, notice_version FROM org.consent_records WHERE notice_type = 'co_owner_consent_pii' ORDER BY recorded_at")).rows,
    );

  it('同意與反對都記錄請求帶的版本', async () => {
    const { requestId, unitId } = await wangRequest();
    expect((await noticeWith(requestId, unitId, { decision: 'agree', version: current })).status).toBe(200);
    expect((await noticeWith(requestId, unitId, { decision: 'object', version: current })).status).toBe(200);
    expect(await consentRows()).toEqual([
      { decision: 'agree', notice_version: current },
      { decision: 'object', notice_version: current },
    ]);
  });

  it.each([
    ['不帶版本', undefined],
    ['舊版', current - 1],
    ['比現行版新的版本', current + 1],
    ['字串', String(current)],
  ])('%s：409 notice_stale，不寫同意紀錄與稽核事件', async (_name, version) => {
    const { requestId, unitId } = await wangRequest();
    for (const decision of ['agree', 'object']) {
      const res = await noticeWith(requestId, unitId, { decision, version });
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'notice_stale' });
    }
    expect(await consentRows()).toEqual([]);
    expect((await auditActions(kit.kit.orgB)).filter((e) => e.action === 'consent.record' && e.payload.notice_type === 'co_owner_consent_pii')).toEqual([]);
    expect((await json(await list(requestId, unitId))).data.notice.agreed).toBe(false);
  });

  it('不存在的申請：不帶版本也回 404，不因版本不同而洩漏目標是否存在', async () => {
    await wangRequest();
    const ghost = newUlid();
    const stale = await noticeWith(ghost, ghost, { decision: 'agree' });
    const valid = await notice(ghost, ghost);
    expect(stale.status).toBe(404);
    expect(await stale.text()).toBe(await valid.text());
  });
});

describe('上傳、撤下與讀原檔', () => {
  it('王先生選弟弟那一列：201，狀態待核對，檔案存在 FileStore，回應不含 key 與雜湊', async () => {
    const { requestId, unitId } = await ready();
    const res = await upload(requestId, unitId);
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ seq: 1, kind: 'consent_letter', status: 'pending_review', covered_row_nos: [2], file_name: '同意書.pdf', content_type: 'application/pdf', byte_size: PDF.length });
    expect(Object.keys(data).sort()).toEqual(
      ['byte_size', 'content_type', 'covered_row_nos', 'ended_reason', 'file_name', 'id', 'kind', 'period_end', 'period_start', 'reject_reason', 'resolved_at', 'seq', 'status', 'uploaded_at'].sort(),
    );
    expect(consentFiles()).toEqual([`org/${kit.kit.orgB}/co-owner-consents/${data.id}.pdf`]);
    const listed = (await json(await list(requestId, unitId))).data;
    expect(listed.has_pending).toBe(true);
    expect(listed.consents.map((c: Json) => c.id)).toEqual([data.id]);
    expect(JSON.stringify(listed)).not.toMatch(/object_key|sha256|王○華|request_id.*request_id/);
    // 稽核：payload 只放 ID、種類與數量
    const events = (await auditActions(kit.kit.orgB)).filter((e) => e.action === 'co_owner_consent.upload');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ object_id: data.id, payload: { request_id: requestId, rental_unit_id: unitId, kind: 'consent_letter', covered_count: 1, byte_size: PDF.length } });
    expect(JSON.stringify(events)).not.toMatch(/王○華|同意書\.pdf/);
  });

  it('沒有同意告知：403 consent_required，沒有寫檔', async () => {
    const { requestId, unitId } = await wangRequest();
    const res = await upload(requestId, unitId);
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('consent_required');
    expect(consentFiles()).toEqual([]);
  });

  it('再傳一份：409 pending_exists，沒有多寫檔。撤下後可以重傳，序號 2', async () => {
    const { requestId, unitId } = await ready();
    const first = (await json(await upload(requestId, unitId))).data;
    const blocked = await upload(requestId, unitId);
    expect(blocked.status).toBe(409);
    expect((await json(blocked)).code).toBe('pending_exists');
    expect(consentFiles()).toHaveLength(1);
    const gone = await withdraw(requestId, unitId, first.id);
    expect(gone.status).toBe(200);
    expect((await json(gone)).data).toEqual({ id: first.id, status: 'withdrawn' });
    expect(consentFiles()).toEqual([]);
    const second = await upload(requestId, unitId);
    expect(second.status).toBe(201);
    expect((await json(second)).data.seq).toBe(2);
    // 已撤下的不能再撤
    const again = await withdraw(requestId, unitId, first.id);
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('not_pending');
  });

  it.each([
    ['選自己的列', [{ row_no: 1, holder_masked: '王○明' }], 'signer_row'],
    ['選不存在的列', [{ row_no: 9, holder_masked: '王○華' }], 'row_not_on_roster'],
    ['姓名不符', [{ row_no: 2, holder_masked: '李○美' }], 'name_mismatch'],
    ['同一列選兩次', [BROTHER[0], BROTHER[0]], 'duplicate_row'],
    ['格式不對', '{"row_no":2}', 'malformed'],
    ['沒有選', [], 'none_selected'],
  ])('涵蓋的列有問題：%s，400，檔案寫了又刪掉，不留孤兒檔', async (_name, covered, code) => {
    const { requestId, unitId } = await ready();
    const res = await upload(requestId, unitId, { covered });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'covered_rows', code });
    expect(consentFiles()).toEqual([]);
    expect((await json(await list(requestId, unitId))).data.consents).toEqual([]);
  });

  it('檔案不合格、種類不認得：400，沒有寫檔', async () => {
    const { requestId, unitId } = await ready();
    expect(await json(await upload(requestId, unitId, { file: null }))).toMatchObject({ field: 'file', code: 'file_empty' });
    const text = await upload(requestId, unitId, { file: { bytes: new TextEncoder().encode('hello'), name: 'a.pdf', type: 'application/pdf' } });
    expect(await json(text)).toMatchObject({ field: 'file', code: 'file_bad_type' });
    expect((await upload(requestId, unitId, { kind: 'other' })).status).toBe(400);
    expect(consentFiles()).toEqual([]);
  });

  it('管理約定也能上傳', async () => {
    const { requestId, unitId } = await ready();
    const res = await upload(requestId, unitId, { kind: 'management_agreement' });
    expect(res.status).toBe(201);
    expect((await json(res)).data.kind).toBe('management_agreement');
  });

  it('申請已結束、失效、合約已送出：409 not_open，沒有寫檔；列表仍然讀得到', async () => {
    const { requestId, unitId } = await ready();
    await kit.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET contract_sent_at = now() WHERE id = $1`, [requestId]));
    for (const attempt of [0, 1, 2]) {
      if (attempt === 1) await kit.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET contract_sent_at = NULL, accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [requestId]));
      if (attempt === 2) await kit.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = now(), status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [requestId]));
      const res = await upload(requestId, unitId);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('not_open');
    }
    expect(consentFiles()).toEqual([]);
    expect((await list(requestId, unitId)).status).toBe(200);
  });

  it('讀原檔：200，內容與上傳相同，nosniff 與 no-store，每次開啟寫一筆 vault.read，payload 只放 ID。已撤下的讀不到', async () => {
    const { requestId, unitId } = await ready();
    const { data } = await json(await upload(requestId, unitId));
    const res = await readFile(requestId, unitId, data.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    expect((await readFile(requestId, unitId, data.id)).status).toBe(200);
    const reads = (await auditActions(kit.kit.orgB)).filter((e) => e.action === 'vault.read');
    expect(reads).toHaveLength(2);
    expect(reads[0]).toMatchObject({ payload: { request_id: requestId, rental_unit_id: unitId, reader: 'member' } });
    await withdraw(requestId, unitId, data.id);
    expect((await readFile(requestId, unitId, data.id)).status).toBe(404);
  });
});

describe('營運者核對之後：業者送簽前的檢查不再有 co_owner_consent_below_threshold', () => {
  it('屋主上傳、營運者通過：業者的草稿預覽少了原因，送簽用的事實 met 是 true；撤回之後又回來', async () => {
    const { requestId, unitId, propertyId } = await ready();
    actAsPractice();
    const created = await createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'master_lease', request_id: requestId }) }));
    expect(created.status).toBe(201);
    const contractId = ((await json(created)).data as { id: string }).id;
    const reasons = async () => ((await json(await getPractitioners(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: contractId }) }))).data.evaluation.reasons as Array<{ code: string }>).map((r) => r.code);
    const facts = () => withTx({ kind: 'org', orgId: kit.kit.orgA, partyId: TEST_PARTY_ID }, (tx) => loadSendInputs(tx, contractId));
    expect(await reasons()).toContain('co_owner_consent_below_threshold');
    expect((await facts()).coOwnerConsent).toEqual({ status: 'practice', met: false });

    actAsOwner();
    const { data } = await json(await upload(requestId, unitId));
    actAsPractice();
    expect(await reasons()).toContain('co_owner_consent_below_threshold');

    await actAsOperator();
    const verified = await postDecision(post(VERIFY), { params: Promise.resolve({ id: data.id }) });
    expect(verified.status).toBe(200);

    actAsPractice();
    expect(await reasons()).not.toContain('co_owner_consent_below_threshold');
    expect((await facts()).coOwnerConsent).toEqual({ status: 'practice', met: true });
    // 業者讀不到屋主的任何東西：預覽整份沒有姓名、列號、檔名
    const text = JSON.stringify(await json(await getPractitioners(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: contractId }) })));
    for (const secret of ['王○華', '同意書.pdf', data.id, 'candidates']) expect(text).not.toContain(secret);

    // 屋主看到合計達標
    actAsOwner();
    expect((await json(await list(requestId, unitId))).data).toMatchObject({ summary: { status: 'evaluated', verified_count: 1, agreed_count: 2, met: true }, consents: [{ status: 'verified' }] });
  });
});

describe('不洩漏與權限', () => {
  it('別人的申請、不存在的申請、不含這個單位、格式錯誤、業者與無關的屋主組織：各 route 回應逐位元相同（404）', async () => {
    const { requestId, unitId } = await ready();
    const mine = (await json(await upload(requestId, unitId))).data.id as string;
    const ghost = newUlid();
    const probeWith = async (id: string, unit: string, consent: string) => ({
      list: await snap(await list(id, unit)),
      notice: await snap(await notice(id, unit)),
      upload: await snap(await upload(id, unit)),
      file: await snap(await readFile(id, unit, consent)),
      withdraw: await snap(await withdraw(id, unit, consent)),
    });
    actAsOwner();
    const baseline = await probeWith(ghost, ghost, ghost);
    for (const [label, result] of Object.entries(baseline)) expect(result.status, label).toBe(404);
    // 屋主自己的申請，但單位不是這份申請含的
    expect(await probeWith(requestId, ghost, mine)).toEqual(baseline);
    // 屋主自己的申請與單位，但同意書不存在：讀原檔與撤下 404（列表、告知與上傳不看同意書 ID）
    const own = await probeWith(requestId, unitId, ghost);
    expect(own.file).toEqual(baseline.file);
    expect(own.withdraw).toEqual(baseline.withdraw);
    // 格式錯誤的 ID
    expect(await probeWith('x', unitId, mine)).toEqual(baseline);
    expect(await probeWith(requestId, 'x', mine)).toEqual(baseline);
    expect(await probeWith(requestId, unitId, 'x')).toMatchObject({ file: baseline.file, withdraw: baseline.withdraw });
    // 無關的屋主組織（丙）：同一份申請 ID
    actAsOwner(orgC);
    expect(await probeWith(requestId, unitId, mine)).toEqual(baseline);
    // 業者：同一份申請 ID
    actAsPractice();
    expect(await probeWith(requestId, unitId, mine)).toEqual(baseline);
    // 沒有任何東西被寫：屋主的同意書仍是一份待核對，只寫過一個檔
    actAsOwner();
    expect((await json(await list(requestId, unitId))).data.consents.map((c: Json) => c.status)).toEqual(['pending_review']);
    expect(consentFiles()).toHaveLength(1);
  });

  it('唯讀成員：各 route 403，與申請存不存在無關', async () => {
    const { requestId, unitId } = await ready();
    const mine = (await json(await upload(requestId, unitId))).data.id as string;
    actAsOwner(kit.kit.orgB, 'viewer');
    const ghost = newUlid();
    for (const [id, consent] of [[requestId, mine], [ghost, ghost]]) {
      expect((await list(id, unitId)).status).toBe(403);
      expect((await notice(id, unitId)).status).toBe(403);
      expect((await upload(id, unitId)).status).toBe(403);
      expect((await readFile(id, unitId, consent)).status).toBe(403);
      expect((await withdraw(id, unitId, consent)).status).toBe(403);
    }
  });

  it('承租人（不是組織身分）與沒登入：各 route 回應不分申請存不存在', async () => {
    const { requestId, unitId } = await ready();
    const mine = (await json(await upload(requestId, unitId))).data.id as string;
    const ghost = newUlid();
    const all = async (id: string, consent: string) => [
      await snap(await list(id, unitId)),
      await snap(await notice(id, unitId)),
      await snap(await upload(id, unitId)),
      await snap(await readFile(id, unitId, consent)),
      await snap(await withdraw(id, unitId, consent)),
    ];
    actAsParty();
    const tenantReal = await all(requestId, mine);
    expect(tenantReal.every((r) => r.status === 403)).toBe(true);
    expect(await all(ghost, ghost)).toEqual(tenantReal);
    actAsError(new Unauthenticated());
    const anonReal = await all(requestId, mine);
    expect(anonReal.every((r) => r.status === 401)).toBe(true);
    expect(await all(ghost, ghost)).toEqual(anonReal);
  });
});
