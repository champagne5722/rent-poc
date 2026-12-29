import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '@/lib/pg/test-tx';
import { asCallerOf } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { EVIDENCE_MAX_BYTES } from '@/lib/practice-entities';
import {
  actAsAccount,
  cookieOf,
  establishProperty,
  expectSameResponse,
  json,
  jsonRequest,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  snapshot,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { DELETE as removeMember, PATCH as patchMember } from '../org/members/[userId]/route';
import { GET as getOwnership } from '../properties/[id]/ownership/route';
import { GET as getPropertiesRoute } from '../properties/route';
import { POST as postClaim } from './link/[code]/claim/route';
import { POST as postConfirm } from './[id]/confirm-draft/route';
import { GET as getOne } from './[id]/route';
import { attachTranscriptFlow } from '@/lib/mandate-requests/practice-files';
import { postSubmit } from './submit-test-kit';
import { GET as getTranscript, POST as postTranscript } from './[id]/transcript/route';
import { GET as getList, POST as postCreate } from './route';

// MIL-221：這個測試的物件多半是登錄申請。預設的物件列表只列已成立的物件，所以測試讀列表時帶 include=registrations
const getProperties = (request?: NextRequest) => getPropertiesRoute(request ?? new NextRequest('http://localhost/api/properties?include=registrations'));

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

// MIL-206 資料段第 3 步：業者代傳謄本、屋主同意個資告知才轉成屋主組織的謄本、原檔的保存與刪除、讀取稽核。

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
let owner: OwnerAccount;
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  owner = await ownerAccount(pk, 'wang@example.com');
  actAsAccount(practice, 'practice');
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const NO_UNIT = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const asPractice = (a: Account = practice) => actAsAccount(a, 'practice');
const asOwner = (o: OwnerAccount = owner) => actAsAccount(o, 'owner');

async function createOk(body: Record<string, unknown> = { kind: 'management', draft: sampleDraft() }) {
  asPractice();
  const res = await postCreate(jsonRequest('/api/mandate-requests', 'POST', body));
  expect(res.status).toBe(201);
  const data = (await json(res)).data;
  return { ...data, code: (data.link_path as string).replace('/request/', '') } as Record<string, any> & { id: string; code: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface UploadOptions {
  file?: { bytes: Uint8Array; name: string; type: string } | null;
  claimedOwner?: string | null;
  acquiredAt?: string | null;
}
function uploadForm(options: UploadOptions = {}): FormData {
  const form = new FormData();
  const { claimedOwner = '王大明', acquiredAt = '2020-01-01' } = options;
  const file = options.file === undefined ? { bytes: PDF, name: '謄本.pdf', type: 'application/pdf' } : options.file;
  if (claimedOwner !== null) form.set('claimed_owner', claimedOwner);
  if (acquiredAt !== null) form.set('acquired_at', acquiredAt);
  if (file) form.set('file', new File([file.bytes as BlobPart], file.name, { type: file.type }));
  return form;
}
const upload = (id: string, options: UploadOptions = {}) =>
  postTranscript(new NextRequest('http://localhost/x', { method: 'POST', body: uploadForm(options) }), ctx(id));
const read = (id: string) => getTranscript(jsonRequest('/x', 'GET'), ctx(id));
const claim = (code: string, token: string) => postClaim(jsonRequest('/x', 'POST', {}, cookieOf(token)), linkCtx(code));
const confirm = (id: string, consent: 'agree' | 'decline') => postConfirm(jsonRequest('/x', 'POST', { consent, version: currentNoticeVersion('transcript_id_pii') }), ctx(id));
const rowOf = async (id: string) => (await pk.registry<Record<string, any>>('SELECT * FROM registry.mandate_requests WHERE id = $1', [id]))[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
const requestFiles = () => pk.storeFiles().filter((f) => f.includes('registry-requests'));
const auditActionsOf = async (orgId: string) =>
  (await withTx({ kind: 'org', orgId }, (tx) => tx.query<{ action: string }>('SELECT action FROM audit.events ORDER BY seq'))).rows.map((r) => r.action);

describe('代傳謄本的 lib 函式（種子與 route 共用）', () => {
  const rawForm = { claimedOwner: '王大明', acquiredAt: '2020-01-01', hasTrust: false, trustRegisteredOwner: null, trustRelatedParties: null, trustRegistrationStatus: null, trustLeaseClause: null };
  const pdfUpload = { fileName: '謄本.pdf', contentType: 'application/pdf', bytes: PDF };

  it('時間由呼叫端傳入，傳現在就代傳成功，結果與 route 相同', async () => {
    const data = await createOk();
    const result = await attachTranscriptFlow({ orgId: practice.orgId, partyId: practice.partyId, role: 'admin' }, data.id, rawForm, pdfUpload, { store: pk.store, now: new Date() });
    expect(result).toEqual({ status: 'attached', fileName: '謄本.pdf' });
    expect(requestFiles()).toHaveLength(1);
  });

  it('網站的身分傳過去的時間：資料庫擋下（22023），已寫的檔案也刪掉，沒有留下殘檔（#856）', async () => {
    const data = await createOk();
    await expect(
      attachTranscriptFlow({ orgId: practice.orgId, partyId: practice.partyId, role: 'admin' }, data.id, rawForm, pdfUpload, { store: pk.store, now: new Date(Date.now() - 3_600_000) }),
    ).rejects.toMatchObject({ code: '22023' });
    expect(requestFiles()).toEqual([]);
    expect((await rowOf(data.id)).draft_transcript).toBeNull();
  });
});

describe('業者代傳謄本', () => {
  it('代傳成功：檔案放在業者組織名下的申請目錄，業者看得到檔名，屋主確認前原檔只有業者能讀', async () => {
    const data = await createOk();
    const res = await upload(data.id);
    expect(res.status).toBe(201);
    expect((await json(res)).data).toEqual({ id: data.id, file_name: '謄本.pdf' });
    const files = requestFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toContain(`org/${practice.orgId}/registry-requests/${data.id}/transcript-`);
    expect(files[0]).not.toContain(owner.orgId);
    const row = await rowOf(data.id);
    expect(row.draft_transcript.object_key).toContain(`org/${practice.orgId}/registry-requests/${data.id}/`);
    expect((await json(await getOne(jsonRequest('/x', 'GET'), ctx(data.id)))).data.transcript_file_name).toBe('謄本.pdf');
    const opened = await read(data.id);
    expect(opened.status).toBe(200);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(PDF);
    expect(opened.headers.get('cache-control')).toBe('no-store');
  });

  it('每次讀原檔都寫稽核事件（業者的鏈）', async () => {
    const data = await createOk();
    await upload(data.id);
    await read(data.id);
    await read(data.id);
    const actions = await auditActionsOf(practice.orgId);
    expect(actions.filter((a) => a === 'request.file_read')).toHaveLength(2);
    expect(actions).toContain('request.attach_file');
  });

  it('再傳一次取代上一份，舊檔刪除', async () => {
    const data = await createOk();
    await upload(data.id);
    const first = requestFiles();
    expect((await upload(data.id, { file: { bytes: new TextEncoder().encode('%PDF-1.7\n第二份'), name: '第二份.pdf', type: 'application/pdf' } })).status).toBe(201);
    const second = requestFiles();
    expect(second).toHaveLength(1);
    expect(second).not.toEqual(first);
    expect((await json(await getOne(jsonRequest('/x', 'GET'), ctx(data.id)))).data.transcript_file_name).toBe('第二份.pdf');
  });

  it('格式不合：沒有檔案、不是 PDF 或圖片、少了主張的所有權人，都回 400，沒有留下任何檔案', async () => {
    const data = await createOk();
    expect((await upload(data.id, { file: null })).status).toBe(400);
    expect((await upload(data.id, { file: { bytes: new TextEncoder().encode('純文字'), name: 'a.txt', type: 'text/plain' } })).status).toBe(400);
    expect((await upload(data.id, { claimedOwner: null })).status).toBe(400);
    expect((await upload(data.id, { acquiredAt: '2999-01-01' })).status).toBe(400);
    // #1521 第 7 項：內容不是 PDF 或圖片（只有副檔名對）、檔案超過上限、所有權人超過 100 字，也由伺服器擋
    expect((await upload(data.id, { file: { bytes: new TextEncoder().encode('純文字'), name: '謄本.pdf', type: 'application/pdf' } })).status).toBe(400);
    const big = new Uint8Array(EVIDENCE_MAX_BYTES + 1);
    big.set(PDF);
    expect((await upload(data.id, { file: { bytes: big, name: '謄本.pdf', type: 'application/pdf' } })).status).toBe(400);
    const tooLong = await upload(data.id, { claimedOwner: '王'.repeat(101) });
    expect({ status: tooLong.status, field: (await json(tooLong)).field }).toEqual({ status: 400, field: 'claimedOwner' });
    expect(requestFiles()).toEqual([]);
    expect((await rowOf(data.id)).draft_transcript).toBeNull();
  });

  it('別的業者、屋主組織、唯讀成員不能代傳也不能讀：別人的申請與不存在的申請回應逐位元相同，檔案不留', async () => {
    const data = await createOk();
    await upload(data.id);
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    asPractice(other);
    const foreignRead = await snapshot(await read(data.id));
    expect(foreignRead.status).toBe(404);
    expectSameResponse(await snapshot(await read(NO_UNIT)), foreignRead);
    const foreignUpload = await snapshot(await upload(data.id));
    expect(foreignUpload.status).toBe(404);
    expectSameResponse(await snapshot(await upload(NO_UNIT)), foreignUpload);
    expect(requestFiles()).toHaveLength(1);
    asOwner();
    expect((await read(data.id)).status).toBe(403);
    expect((await upload(data.id)).status).toBe(403);
    actAsAccount(practice, 'practice', 'viewer');
    expect((await read(data.id)).status).toBe(403);
    expect((await upload(data.id)).status).toBe(403);
  });

  it('資料庫函式擋下指向別人檔案的路徑：業者不能把申請指到別的組織的檔案', async () => {
    const data = await createOk();
    const meta = (key: string) =>
      JSON.stringify({ object_key: key, sha256: 'a'.repeat(64), byte_size: 1, content_type: 'application/pdf', file_name: 'x.pdf', form: {} });
    const attempt = (key: string) =>
      withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) =>
        tx.query('SELECT * FROM registry.attach_mandate_request_transcript($1, $2::jsonb, now())', [data.id, meta(key)]),
      );
    await expect(attempt(`org/${owner.orgId}/transcripts/steal.pdf`)).rejects.toMatchObject({ code: '22023' });
    await expect(attempt(`org/${practice.orgId}/registry-requests/${NO_UNIT}/x.pdf`)).rejects.toMatchObject({ code: '22023' });
    await expect(attempt(`org/${practice.orgId}/transcripts/other.pdf`)).rejects.toMatchObject({ code: '22023' });
    expect((await rowOf(data.id)).draft_transcript).toBeNull();
  });

  it('已送出或已失效的申請不能再代傳', async () => {
    const data = await createOk();
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET created_at = created_at - interval '8 days', link_expires_at = link_expires_at - interval '8 days' WHERE id = $1`, [data.id]));
    const res = await upload(data.id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('expired');
    expect(requestFiles()).toEqual([]);
  });
});

describe('屋主同意個資告知才轉謄本', () => {
  async function claimed() {
    const data = await createOk();
    expect((await upload(data.id)).status).toBe(201);
    expect((await claim(data.code, owner.token)).status).toBe(200);
    return data;
  }

  it('屋主看得到有謄本與檔名，看不到檔案 key 與業者組織的路徑', async () => {
    const data = await claimed();
    asOwner();
    const text = JSON.stringify((await json(await getOne(jsonRequest('/x', 'GET'), ctx(data.id)))).data);
    expect(JSON.parse(text)).toMatchObject({ has_transcript: true });
    expect(text).not.toContain('registry-requests');
    expect(text).not.toContain('object_key');
  });

  it('同意：謄本轉成屋主組織的謄本，送平台核對（待核對）；業者的原檔留到屋主送出', async () => {
    const data = await claimed();
    asOwner();
    const res = await confirm(data.id, 'agree');
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    expect(body.transcript).toBe('forwarded');
    const ownership = (await json(await getOwnership(jsonRequest('/x', 'GET') as never, ctx(body.id)))).data;
    expect(ownership).toMatchObject({ verification_status: 'pending_verification', node_status: 'pending_verification', submission_count: 1 });
    expect(ownership.submission.claimed_owner_name).toBe('王大明');
    expect(ownership.consent.agreed).toBe(true);
    // 屋主組織名下有自己的一份，業者名下的原檔還在
    const files = pk.storeFiles();
    expect(files.filter((f) => f.includes(`org/${owner.orgId}/transcripts/`))).toHaveLength(1);
    expect(files.filter((f) => f.includes(`org/${practice.orgId}/registry-requests/`))).toHaveLength(1);
    // 業者讀到的申請沒有任何改變
    asPractice();
    expect((await read(data.id)).status).toBe(200);
  });

  it('不同意：謄本不轉，申請仍能送出，物件沒有謄本', async () => {
    const data = await claimed();
    asOwner();
    const res = await confirm(data.id, 'decline');
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    expect(body.transcript).toBe('declined');
    const ownership = (await json(await getOwnership(jsonRequest('/x', 'GET') as never, ctx(body.id)))).data;
    expect(ownership).toMatchObject({ node_status: null, submission_count: 0 });
    expect(ownership.consent.agreed).toBe(false);
    expect(pk.storeFiles().filter((f) => f.includes(`org/${owner.orgId}/transcripts/`))).toEqual([]);
    // MIL-224：不同意就沒有謄本，物件不會成立，所以不能送出申請；成立後才能送出
    const blocked = await postSubmit(jsonRequest('/x', 'POST', { unit_ids: [body.rental_unit_id] }), ctx(data.id));
    expect(blocked.status).toBe(409);
    await establishProperty(pk, owner, body.id);
    asOwner();
    const submitted = await postSubmit(jsonRequest('/x', 'POST', { unit_ids: [body.rental_unit_id] }), ctx(data.id));
    expect(submitted.status).toBe(200);
  });

  it('屋主送出後，業者代傳的原檔與代填資料刪除，業者讀原檔回 404', async () => {
    const data = await claimed();
    asOwner();
    const body = (await json(await confirm(data.id, 'agree'))).data;
    await establishProperty(pk, owner, body.id);
    asOwner();
    expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: [body.rental_unit_id] }), ctx(data.id))).status).toBe(200);
    expect(pk.storeFiles().filter((f) => f.includes(`org/${practice.orgId}/registry-requests/`))).toEqual([]);
    const row = await rowOf(data.id);
    expect([row.draft, row.draft_transcript]).toEqual([null, null]);
    asPractice();
    expect((await read(data.id)).status).toBe(404);
    // 屋主組織自己的謄本還在
    expect(pk.storeFiles().filter((f) => f.includes(`org/${owner.orgId}/transcripts/`))).toHaveLength(1);
  });

  it('屋主沒確認就直接送出租賃單位：原檔與代填資料同樣刪除，不轉', async () => {
    const data = await claimed();
    asOwner();
    const unit = await registerOwnUnit();
    expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: [unit] }), ctx(data.id))).status).toBe(200);
    expect(requestFiles()).toEqual([]);
    expect(pk.storeFiles().filter((f) => f.includes(`org/${owner.orgId}/transcripts/`))).toEqual([]);
  });

  it('連結失效後，業者讀列表時順手清掉資料與檔案；屋主端也讀不到', async () => {
    const data = await claimed();
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET created_at = created_at - interval '8 days', link_expires_at = link_expires_at - interval '8 days' WHERE id = $1`, [data.id]));
    expect(requestFiles()).toHaveLength(1);
    asPractice();
    await getList();
    expect(requestFiles()).toEqual([]);
    const row = await rowOf(data.id);
    expect([row.draft, row.draft_transcript]).toEqual([null, null]);
    asOwner();
    expect((await confirm(data.id, 'agree')).status).toBe(409);
  });

  it('屋主端的物件列表只有屋主自己的物件', async () => {
    const data = await claimed();
    asOwner();
    await confirm(data.id, 'agree');
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(1);
    asPractice();
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(0);
  });
});

// 議題 #1789：確認提交之後，轉送謄本是已成立的工作，不因為經手人這時失去資格而中斷；沒轉成的，再按一次確認能補送。
// 「讀檔期間」在兩個交易之間，PGlite 也測得到。確認、移除成員與改角色一律是正式的 route。
describe('確認提交之後、謄本送核對之前出狀況', () => {
  /** 屋主組織的另一位管理員，由他按確認。 */
  async function colleague(): Promise<OwnerAccount> {
    const [userId, partyId] = [newUlid(), newUlid()];
    const email = `${partyId.toLowerCase()}@example.com`;
    await pk.kit.asOwner(async (db) => {
      await db.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, email, '王家人']);
      await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), owner.orgId, userId]);
    });
    return { token: '', orgId: owner.orgId, partyId, userId, email };
  }
  async function claimed() {
    const data = await createOk();
    expect((await upload(data.id)).status).toBe(201);
    expect((await claim(data.code, owner.token)).status).toBe(200);
    return data;
  }
  /** 用這個人的身分呼叫，不補成員資格：被移除就是被移除。 */
  const as = <T>(who: OwnerAccount, run: () => Promise<T>) =>
    asCallerOf({ kind: 'org', orgId: who.orgId, hasPracticeEntity: false, userId: who.userId, partyId: who.partyId, role: 'admin', requestId: 'test' }, run);
  const userCtx = (who: OwnerAccount) => ({ params: Promise.resolve({ userId: who.userId }) });
  const remove = (who: OwnerAccount) => as(owner, () => removeMember(jsonRequest('/x', 'DELETE'), userCtx(who)));
  const demote = (who: OwnerAccount) => as(owner, () => patchMember(jsonRequest('/x', 'PATCH', { role: 'viewer' }), userCtx(who)));
  /** 下一次讀代傳的檔案時做事。 */
  function whileReading(run: () => Promise<void>): void {
    const real = pk.store.read;
    vi.spyOn(pk.store, 'read').mockImplementationOnce(async (key) => {
      await run();
      return real(key);
    });
  }
  const failToRead = () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    whileReading(() => Promise.reject(new Error('儲存服務暫時無法使用')));
  };
  const confirmAs = async (who: OwnerAccount, id: string, consent: 'agree' | 'decline' = 'agree') => {
    const res = await as(who, () => confirm(id, consent));
    return { status: res.status, body: await json(res) };
  };
  const ownershipOf = async (propertyId: string) => (await json(await as(owner, () => getOwnership(jsonRequest('/x', 'GET') as never, ctx(propertyId))))).data;
  const propertyIds = async () => ((await json(await as(owner, () => getProperties()))).data as { id: string }[]).map((p) => p.id);
  const ownerFiles = () => pk.storeFiles().filter((f) => f.includes(`org/${owner.orgId}/transcripts/`));
  const FORWARDED = { verification_status: 'pending_verification', node_status: 'pending_verification', submission_count: 1 };

  it.each([
    ['被移出組織', remove],
    ['被改成唯讀', demote],
  ] as const)('讀檔期間確認的人%s：確認成立，謄本送核對；他再按被拒絕，同事再按是已確認，不會重複送', async (_label, loseAccess) => {
    const data = await claimed();
    const actor = await colleague();
    whileReading(async () => {
      expect((await loseAccess(actor)).status).toBe(200);
    });
    const first = await confirmAs(actor, data.id);
    expect(first).toMatchObject({ status: 201, body: { data: { transcript: 'forwarded' } } });
    expect((await rowOf(data.id)).confirmed_unit_id).toBe(first.body.data.rental_unit_id);
    expect(await ownershipOf(first.body.data.id)).toMatchObject(FORWARDED);

    expect((await confirmAs(actor, data.id)).status).toBe(401);
    expect(await confirmAs(owner, data.id)).toEqual({ status: 200, body: { data: { already_confirmed: true, rental_unit_id: first.body.data.rental_unit_id } } });
    expect(await ownershipOf(first.body.data.id)).toMatchObject(FORWARDED);
    expect(ownerFiles()).toHaveLength(1);
  });

  it('確認之前就被移出組織：不成立，沒有登錄物件，也沒有轉謄本', async () => {
    const data = await claimed();
    const actor = await colleague();
    expect((await remove(actor)).status).toBe(200);
    expect((await confirmAs(actor, data.id)).status).toBe(401);
    expect((await rowOf(data.id)).confirmed_unit_id).toBeNull();
    expect(await propertyIds()).toEqual([]);
    expect(ownerFiles()).toEqual([]);
  });

  it.each(['本人', '同事'] as const)('讀檔失敗：確認成立並說明沒有轉成；%s再按一次就補送，第三次不會重複送', async (who) => {
    const data = await claimed();
    const actor = await colleague();
    failToRead();
    const first = await confirmAs(actor, data.id);
    expect(first).toMatchObject({ status: 201, body: { data: { transcript: 'not_forwarded' } } });
    const { id, rental_unit_id } = first.body.data;
    expect(await ownershipOf(id)).toMatchObject({ node_status: null, submission_count: 0 });

    const again = who === '本人' ? actor : owner;
    expect(await confirmAs(again, data.id)).toEqual({ status: 200, body: { data: { already_confirmed: true, rental_unit_id, transcript: 'forwarded' } } });
    expect(await ownershipOf(id)).toMatchObject(FORWARDED);
    expect(await confirmAs(again, data.id)).toEqual({ status: 200, body: { data: { already_confirmed: true, rental_unit_id } } });
    expect(await ownershipOf(id)).toMatchObject(FORWARDED);
    expect(await propertyIds()).toEqual([id]);
    expect(ownerFiles()).toHaveLength(1);
  });

  it('讀檔失敗後再按時選不同意：不補送', async () => {
    const data = await claimed();
    failToRead();
    const { id, rental_unit_id } = (await confirmAs(owner, data.id)).body.data;
    expect(await confirmAs(owner, data.id, 'decline')).toEqual({ status: 200, body: { data: { already_confirmed: true, rental_unit_id } } });
    expect(await ownershipOf(id)).toMatchObject({ node_status: null, submission_count: 0 });
  });
});

/** 屋主自己登錄一個物件（不經確認），回傳租賃單位 ID。 */
async function registerOwnUnit(): Promise<string> {
  const { POST } = await import('../properties/route');
  const created = await POST(jsonRequest('/api/properties', 'POST', sampleDraft({ name: '自己登錄的物件' })));
  const id = (await json(created)).data.id as string;
  const list = (await json(await getProperties())).data as Array<{ id: string; rental_unit_id: string }>;
  await establishProperty(pk, owner, id);
  asOwner();
  return list.find((p) => p.id === id)!.rental_unit_id;
}
