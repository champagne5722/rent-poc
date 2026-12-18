import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentNotice, currentNoticeVersion, NOTICE_CATALOG } from '@/lib/consent';
import { PRINCIPAL_NOTICE_REQUIRED_MESSAGE, REQUEST_NOT_FOUND_MESSAGE } from '@/lib/mandate-requests/messages';
import {
  actAsAccount,
  cookieOf,
  establishProperty,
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
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getPropertiesRoute, POST as postProperty } from '../properties/route';
import { POST as postClaim } from './link/[code]/claim/route';
import { GET as getNotice, POST as postNotice } from './[id]/principal-notice/route';
import { POST as postAccept } from './[id]/accept/route';
import { POST as postSubmit } from './[id]/submit/route';
import { GET as getOne } from './[id]/route';
import { GET as getList, POST as postCreate } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

// MIL-212 資料段一：讀委託人之前要有告知（個資法第 8 條第 1 項、第 19 條第 1 項第 2 款）。
// 屋主送出申請前必須同意目前版本的「申請送出者資料告知」，同意之後申請上記下版本，業者才讀得到委託人。
// 舊的申請（沒有版本）靠屋主補同意。沒有版本時，業者讀委託人的回應與申請不存在逐位元相同。

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
let owner: OwnerAccount;
let manager: string;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-notice@example.com');
  owner = await ownerAccount(pk, 'wang-notice@example.com');
  manager = await seedManager(practice);
  actAsAccount(practice, 'practice');
});

/** 在業者的執業主體下備一位已驗證、任職中的租賃住宅管理人員（app_owner 直接寫）。 */
async function seedManager(account: Account): Promise<string> {
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = '300001';
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'mgr-notice@example.com', '林小姐')`, [party]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', (SELECT id FROM registry.practice_entities WHERE org_id = $4), 'verified', '2026-01-01')`,
      [employment, practitioner, key, account.orgId],
    );
  });
  return employment;
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const NO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const notice = () => currentNotice(NOTICE_CATALOG, 'request_principal_sharing');

const asPractice = () => actAsAccount(practice, 'practice');
const asOwner = (o: { orgId: string; partyId: string; userId: string } = owner) => actAsAccount(o, 'owner');
const postListOwner = () => getList();
const getNoticeOf = (id: string) => getNotice(jsonRequest('/x', 'GET'), ctx(id));
const decide = (id: string, decision: unknown) => postNotice(jsonRequest('/x', 'POST', { decision, version: currentNoticeVersion('request_principal_sharing') }), ctx(id));
const submit = (id: string, unitIds: string[]) => postSubmit(jsonRequest('/x', 'POST', { unit_ids: unitIds }), ctx(id));

/** 業者產生連結，屋主綁定，屋主登錄並成立一個物件。回傳申請與租賃單位。 */
async function boundRequest() {
  asPractice();
  const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
  expect(created.status).toBe(201);
  const data = (await json(created)).data;
  const code = (data.link_path as string).replace('/request/', '');
  const claimed = await postClaim(jsonRequest(`/api/mandate-requests/link/${code}/claim`, 'POST', {}, cookieOf(owner.token)), linkCtx(code));
  expect(claimed.status).toBe(200);
  asOwner();
  const property = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft()));
  expect(property.status).toBe(201);
  const propertyId = (await json(property)).data.id as string;
  const list = (await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties?include=registrations')))).data as Array<{ id: string; rental_unit_id: string }>;
  await establishProperty(pk, owner, propertyId);
  asOwner();
  return { id: data.id as string, unitId: list.find((p) => p.id === propertyId)!.rental_unit_id };
}

const requestRow = (id: string) =>
  pk.kit.asOwner(async (db) =>
    (await db.query<{ status: string; v: number | null; at: Date | null; by: string | null }>(
      'SELECT status, principal_notice_version AS v, principal_notice_at AS at, submitted_by_party_id AS by FROM registry.mandate_requests WHERE id = $1',
      [id],
    )).rows[0],
  );

const principalOf = (requestId: string) =>
  withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) => (await tx.query('SELECT * FROM registry.request_principal($1)', [requestId])).rows);

describe('送出申請前必須同意告知', () => {
  it('沒同意：409 principal_notice_required，申請維持待屋主送出，什麼都沒寫', async () => {
    const { id, unitId } = await boundRequest();
    const res = await submit(id, [unitId]);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: PRINCIPAL_NOTICE_REQUIRED_MESSAGE, code: 'principal_notice_required' });
    expect((await requestRow(id)).status).toBe('pending_owner');
  });

  it('讀告知：目前版本的文字，尚未同意', async () => {
    const { id } = await boundRequest();
    const res = await getNoticeOf(id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({
      notice_type: 'request_principal_sharing',
      version: notice().version,
      title: notice().title,
      text: notice().text,
      agreed: false,
    });
  });

  it('同意之後送出：申請記下告知的版本與時間，業者接受後讀得到委託人', async () => {
    const { id, unitId } = await boundRequest();
    const agreed = await decide(id, 'agree');
    expect(agreed.status).toBe(200);
    expect((await json(agreed)).data.agreed).toBe(true);
    expect((await submit(id, [unitId])).status).toBe(200);
    const row = await requestRow(id);
    expect(row).toMatchObject({ status: 'pending_practice', v: notice().version, by: owner.partyId });
    expect(row.at).not.toBeNull();

    // 業者接受之前讀不到，接受之後讀得到姓名與 email
    expect(await principalOf(id)).toEqual([]);
    asPractice();
    expect((await postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), ctx(id))).status).toBe(200);
    const rows = await principalOf(id);
    expect(rows).toEqual([{ party_id: owner.partyId, display_name: expect.any(String), email: 'wang-notice@example.com' }]);
  });

  it('反對之後送出被擋，再同意才能送出（取最新的決定）', async () => {
    const { id, unitId } = await boundRequest();
    expect((await decide(id, 'object')).status).toBe(200);
    expect((await submit(id, [unitId])).status).toBe(409);
    expect((await decide(id, 'agree')).status).toBe(200);
    expect((await submit(id, [unitId])).status).toBe(200);
  });

  it('同意只對這份申請有效：另一份申請仍然要同意', async () => {
    const first = await boundRequest();
    expect((await decide(first.id, 'agree')).status).toBe(200);
    const second = await boundRequest();
    expect((await submit(second.id, [second.unitId])).status).toBe(409);
  });

  it('不存在的申請與別的屋主的申請：送出回 404，與沒有同意告知無關，回應逐位元相同', async () => {
    const { id, unitId } = await boundRequest();
    const other = await ownerAccount(pk, 'stranger-notice@example.com');
    asOwner(other);
    const missing = await snapshot(await submit(NO_ID, [unitId]));
    const foreign = await snapshot(await submit(id, [unitId]));
    expect(missing.status).toBe(404);
    expect(foreign).toEqual(missing);
    // 讀告知與表態也一樣
    expect(await snapshot(await getNoticeOf(id))).toEqual(await snapshot(await getNoticeOf(NO_ID)));
    expect(await snapshot(await decide(id, 'agree'))).toEqual(await snapshot(await decide(NO_ID, 'agree')));
    expect((await requestRow(id)).v).toBeNull();
  });

  // MIL-262：同意紀錄記的版本必須等於使用者讀到的版本
  const decideWith = (id: string, body: Record<string, unknown>) => postNotice(jsonRequest('/x', 'POST', body), ctx(id));
  const consentRows = () =>
    withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, async (tx) =>
      (await tx.query("SELECT decision, notice_version FROM org.consent_records WHERE notice_type = 'request_principal_sharing' ORDER BY recorded_at")).rows,
    );

  it('同意與反對都記錄請求帶的版本', async () => {
    const { id } = await boundRequest();
    const version = currentNoticeVersion('request_principal_sharing');
    expect((await decideWith(id, { decision: 'object', version })).status).toBe(200);
    expect((await decideWith(id, { decision: 'agree', version })).status).toBe(200);
    expect(await consentRows()).toEqual([
      { decision: 'object', notice_version: version },
      { decision: 'agree', notice_version: version },
    ]);
  });

  it.each([
    ['不帶版本', undefined],
    ['舊版', currentNoticeVersion('request_principal_sharing') - 1],
    ['比現行版新的版本', currentNoticeVersion('request_principal_sharing') + 1],
    ['字串', String(currentNoticeVersion('request_principal_sharing'))],
  ])('%s：409 notice_stale，不寫同意紀錄與申請上的告知版本', async (_name, version) => {
    const { id, unitId } = await boundRequest();
    for (const decision of ['agree', 'object']) {
      const res = await decideWith(id, { decision, version });
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'notice_stale' });
    }
    expect(await consentRows()).toEqual([]);
    expect((await requestRow(id)).v).toBeNull();
    expect((await submit(id, [unitId])).status).toBe(409);
  });

  it('decision 不是 agree 或 object：400。業者那一方呼叫：與不存在相同的 404（#855 丙段起依關係判斷）', async () => {
    const { id } = await boundRequest();
    expect((await decide(id, 'maybe')).status).toBe(400);
    asPractice();
    expect((await decide(id, 'agree')).status).toBe(404);
    expect((await getNoticeOf(id)).status).toBe(404);
  });
});

describe('屋主補同意（舊的申請）', () => {
  async function submittedWithoutNotice() {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    expect((await submit(id, [unitId])).status).toBe(200);
    // 模擬 MIL-239 之前送出的申請：沒有送出者，沒有告知版本
    await pk.kit.asOwner((db) => db.query('UPDATE registry.mandate_requests SET principal_notice_version = NULL, principal_notice_at = NULL, submitted_by_party_id = NULL WHERE id = $1', [id]));
    return id;
  }

  it('補同意：寫入告知版本，呼叫者成為送出者，業者之後讀得到委託人', async () => {
    const id = await submittedWithoutNotice();
    expect(await principalOf(id)).toEqual([]);
    const res = await decide(id, 'agree');
    expect(res.status).toBe(200);
    expect(await requestRow(id)).toMatchObject({ v: notice().version, by: owner.partyId });
    // 業者還沒接受，業者讀不到；接受後讀得到
    expect(await principalOf(id)).toEqual([]);
  });

  it('申請記錄的送出者是別人：403 not_submitter，申請不變', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    expect((await submit(id, [unitId])).status).toBe(200);
    // 申請記錄的送出者是同一個屋主組織的另一位成員（這裡用業者的 party 當作「別人」）
    await pk.kit.asOwner((db) => db.query('UPDATE registry.mandate_requests SET submitted_by_party_id = $2 WHERE id = $1', [id, practice.partyId]));
    const before = await requestRow(id);
    asOwner();
    const res = await decide(id, 'agree');
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('not_submitter');
    expect(await requestRow(id)).toEqual(before);
  });

  it('讀申請的回應只帶告知狀態的兩個布林，不帶告知版本、送出時間與送出者', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    asOwner();
    const body = await json(await getOne(jsonRequest('/x', 'GET'), ctx(id)));
    expect(body.data.principal_notice).toEqual({ recorded: true, is_submitter: true });
    const text = JSON.stringify(body);
    expect(text).not.toContain('principal_notice_version');
    expect(text).not.toContain('principal_notice_at');
    expect(text).not.toContain('submitted_by');
    expect(text).not.toContain(owner.partyId);
    expect(REQUEST_NOT_FOUND_MESSAGE).toBeTruthy();
  });
});

describe('屋主的申請上的告知狀態（MIL-210 畫面段，F1）', () => {
  const readNotice = async (id: string) => (await json(await getOne(jsonRequest('/x', 'GET'), ctx(id)))).data.principal_notice;

  /** 同一個屋主組織的另一位成員。申請記錄的送出者是 owner，這位不是。 */
  async function otherMember() {
    const partyId = newUlid();
    await pk.kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'colleague-notice@example.com', '同事')`, [partyId]));
    return { orgId: owner.orgId, partyId, userId: owner.userId };
  }

  it('還沒送出：recorded 是 false，is_submitter 是 null', async () => {
    const { id } = await boundRequest();
    expect(await readNotice(id)).toEqual({ recorded: false, is_submitter: null });
    // 只同意、還沒送出：同意紀錄不改申請
    await decide(id, 'agree');
    expect(await readNotice(id)).toEqual({ recorded: false, is_submitter: null });
  });

  it('同意後送出：送出者看到 recorded 與 is_submitter 都是 true，另一位成員看到 is_submitter 是 false', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    expect((await submit(id, [unitId])).status).toBe(200);
    expect(await readNotice(id)).toEqual({ recorded: true, is_submitter: true });
    asOwner(await otherMember());
    expect(await readNotice(id)).toEqual({ recorded: true, is_submitter: false });
  });

  it('另一位成員的 agreed 是 false，但申請上的 recorded 是 true：畫面不得要他補同意', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    asOwner(await otherMember());
    expect((await json(await getNoticeOf(id))).data.agreed).toBe(false);
    expect(await readNotice(id)).toMatchObject({ recorded: true, is_submitter: false });
  });

  it('舊的申請（沒有版本、沒有送出者）：recorded 是 false，任何成員都是 is_submitter（補同意的人會成為送出者）', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    await pk.kit.asOwner((db) => db.query('UPDATE registry.mandate_requests SET principal_notice_version = NULL, principal_notice_at = NULL, submitted_by_party_id = NULL WHERE id = $1', [id]));
    asOwner();
    expect(await readNotice(id)).toEqual({ recorded: false, is_submitter: true });
    asOwner(await otherMember());
    expect(await readNotice(id)).toEqual({ recorded: false, is_submitter: true });
  });

  it('舊的申請記錄的送出者是別人：recorded 是 false，is_submitter 是 false（不顯示補同意的按鈕）', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    await pk.kit.asOwner((db) => db.query('UPDATE registry.mandate_requests SET principal_notice_version = NULL, principal_notice_at = NULL WHERE id = $1', [id]));
    asOwner(await otherMember());
    expect(await readNotice(id)).toEqual({ recorded: false, is_submitter: false });
  });

  it('補同意之後：recorded 變成 true', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    await pk.kit.asOwner((db) => db.query('UPDATE registry.mandate_requests SET principal_notice_version = NULL, principal_notice_at = NULL, submitted_by_party_id = NULL WHERE id = $1', [id]));
    asOwner();
    expect((await decide(id, 'agree')).status).toBe(200);
    expect(await readNotice(id)).toEqual({ recorded: true, is_submitter: true });
  });

  it('列表也帶告知狀態，業者端的回應沒有這個欄位', async () => {
    const { id, unitId } = await boundRequest();
    await decide(id, 'agree');
    await submit(id, [unitId]);
    asOwner();
    const list = (await json(await postListOwner())).data as Array<{ id: string; principal_notice: unknown }>;
    expect(list.find((r) => r.id === id)?.principal_notice).toEqual({ recorded: true, is_submitter: true });
    asPractice();
    const practiceView = JSON.stringify(await json(await getOne(jsonRequest('/x', 'GET'), ctx(id))));
    expect(practiceView).not.toContain('principal_notice');
    expect(practiceView).not.toContain('is_submitter');
  });

  it('業者那一方讀不到屋主端的告知狀態：零列，與不存在相同（#855 丙段起任何組織都能是屋主）', async () => {
    const { id } = await boundRequest();
    const rows = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) =>
      tx.query('SELECT * FROM registry.owner_request_principal_notice($1)', [id]).then((r) => r.rows),
    );
    expect(rows).toEqual([]);
  });
});
