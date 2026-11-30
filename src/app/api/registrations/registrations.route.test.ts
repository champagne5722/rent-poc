import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_ORG_ID } from '@/lib/auth/config';
import { createContract } from '@/lib/contracts';
import { decideOwnershipFlow, type OperatorRuns } from '@/lib/ownership';
import { advanceOwnership, lapseOwnership } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { WITHDRAW_ESTABLISHED_MESSAGE, WITHDRAW_IN_USE_MESSAGE } from '@/lib/properties/registration-messages';
import type { ContractFields } from '@/lib/types';
import { GET as getOwnerships, POST as postOwnership } from '../properties/[id]/ownership/route';
import { POST as postConsent } from '../properties/[id]/ownership/consent/route';
import { GET as getProperty } from '../properties/[id]/route';
import { GET as getProperties, POST as postProperty } from '../properties/route';
import { GET as getRegistration } from './[id]/route';
import { POST as withdraw } from './[id]/withdraw/route';
import { GET as getRegistrations } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-221 資料段第二部分：物件列表分流與登錄申請的 API（ADR-0031）。
// 分三組：
//   1. 階段與列表分流：物件、所有權已變更、登錄申請（待交謄本、平台核對中、未通過），列表與詳情各自落在哪一邊。
//   2. 收回：四種結果，別的組織收不回，收回後刪除謄本檔，稽核事件在自己的鏈。
//   3. 不洩漏：別人沒有登錄、有申請、有已成立的物件、個案停住，四種情況下回應逐位元相同。
// 連線是 PGlite 的 app_rw，RLS 生效。

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const orgA = () => kit.kit.orgA;
const orgB = () => kit.kit.orgB;

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '1234', subNo: '' };
const KEY_2 = { ...KEY, buildingNo: '2222' };

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest('http://localhost/x', init);
const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);

// 營運者：與 ownership/test-kit 相同的固定使用者，直接走判定函式
const OPERATOR_USER_ID = '00000000000000000000000A01';
const OPERATOR_PARTY_ID = '00000000000000000000000A02';
async function ensureOperator(): Promise<void> {
  await kit.kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'test-operator@example.com', '測試營運者') ON CONFLICT DO NOTHING`,
      [OPERATOR_PARTY_ID],
    );
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [OPERATOR_USER_ID, OPERATOR_PARTY_ID]);
    await db.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, $2, $3, 'admin' WHERE NOT EXISTS (SELECT 1 FROM control.org_memberships WHERE org_id = $2 AND user_id = $3)`,
      [newUlid(), PLATFORM_ORG_ID, OPERATOR_USER_ID],
    );
  });
}
const operatorIn = <T>(orgId: string, ticketId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> =>
  withTx({ kind: 'operator', operatorId: OPERATOR_USER_ID, orgId, ticketId }, (tx) => fn(tx as OrgTx));
const runs: OperatorRuns = {
  platform: (ticketId, fn) => operatorIn(PLATFORM_ORG_ID, ticketId, fn),
  inOrg: (orgId, ticketId, fn) => operatorIn(orgId, ticketId, fn),
};

/** 這個組織的物件目前待核對的審核項目。 */
async function openItem(orgId: string, propertyId: string): Promise<string> {
  const nodeId = await inOrg(orgId, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT n.id FROM org.properties p
         JOIN registry.get_anchors_for_units(ARRAY[p.rental_unit_id]) a ON true
         JOIN org.ownership_nodes n ON n.anchor_id = a.anchor_id AND n.status = 'pending_verification'
        WHERE p.id = $1`,
      [propertyId],
    );
    return rows[0].id;
  });
  const items = await kit.kit.asOwner(
    async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' AND subject_id = $1`, [nodeId])).rows,
  );
  return items[0].id;
}

/** 營運者判定這份申請的謄本相符。回傳判定結果。 */
async function judge(orgId: string, propertyId: string) {
  await ensureOperator();
  return decideOwnershipFlow(runs, await openItem(orgId, propertyId), { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '謄本相符' });
}

/** 以這個組織的管理員身分登錄一份申請（走 POST /api/properties）。 */
async function register(orgId: string, key = KEY, name = '大安區溫馨兩房'): Promise<string> {
  actAs(orgId);
  const res = await postProperty(
    req({ method: 'POST', body: JSON.stringify({ name, address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key } }) }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

/** 登錄、送件、營運者判定通過：物件成立。 */
async function established(orgId: string, key = KEY): Promise<string> {
  const id = await register(orgId, key);
  await advanceOwnership(kit.kit, id, 'pending_verification', { orgId });
  expect(await judge(orgId, id)).toEqual({ status: 'recorded', outcome: 'verified' });
  return id;
}

const registrations = async (orgId: string) => {
  actAs(orgId);
  const res = await getRegistrations();
  expect(res.status).toBe(200);
  return (await json(res)).data as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const properties = async (orgId: string, query = '') => {
  actAs(orgId);
  const res = await getProperties(new NextRequest(`http://localhost/api/properties${query}`));
  expect(res.status).toBe(200);
  return (await json(res)).data as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const registrationDetail = async (orgId: string, id: string) => {
  actAs(orgId);
  return getRegistration(req(), ctx(id));
};
const propertyDetail = async (orgId: string, id: string) => {
  actAs(orgId);
  return getProperty(req(), ctx(id));
};
const withdrawAs = async (orgId: string, id: string) => {
  actAs(orgId);
  return withdraw(req({ method: 'POST' }), ctx(id));
};

describe('階段與列表分流', () => {
  it('剛登錄：是登錄申請（待交謄本），只在申請列表，不在物件列表', async () => {
    const id = await register(orgA());

    const list = await registrations(orgA());
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, stage: 'registration', step: 'awaiting_transcript', verification_status: 'pending_verification', name: '大安區溫馨兩房' });
    expect(list[0].anchor).toMatchObject({ building_no: '01234' });

    expect(await properties(orgA())).toEqual([]);
    expect(await properties(orgA(), '?group=object')).toEqual([]);
  });

  it('?include=registrations 連申請一起列，物件與申請都帶 stage（屋主送出委託管理申請的選單用）', async () => {
    const reg = await register(orgA(), KEY);
    const obj = await established(orgA(), KEY_2);

    const flat = await properties(orgA(), '?include=registrations');
    expect(flat.map((p) => [p.id, p.stage]).sort()).toEqual([[obj, 'property'], [reg, 'registration']].sort());
    const grouped = await properties(orgA(), '?group=object&include=registrations');
    expect(grouped.map((g) => [g.id, g.stage]).sort()).toEqual([[obj, 'property'], [reg, 'registration']].sort());
  });

  it('詳情：申請的內容、建號、謄本的狀態與下一步要用的資料', async () => {
    const id = await register(orgA());
    const res = await registrationDetail(orgA(), id);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({
      id,
      stage: 'registration',
      step: 'awaiting_transcript',
      name: '大安區溫馨兩房',
      anchor: { building_no: '01234' },
      ownership: {
        property_id: id,
        node_status: null,
        submission: null,
        has_key: true,
        can_submit: true,
        consent: { notice_type: 'transcript_id_pii', agreed: false },
      },
    });
  });

  it('交謄本之後：平台核對中。補件未通過：未通過', async () => {
    const id = await register(orgA());
    await advanceOwnership(kit.kit, id, 'pending_verification', { orgId: orgA() });
    expect((await registrations(orgA()))[0]).toMatchObject({ stage: 'registration', step: 'under_review' });
    const pending = (await json(await registrationDetail(orgA(), id))).data;
    expect(pending.ownership).toMatchObject({ node_status: 'pending_verification', can_submit: false, submission_count: 1 });

    await advanceOwnership(kit.kit, id, 'failed', { orgId: orgA() });
    expect((await registrations(orgA()))[0]).toMatchObject({ stage: 'registration', step: 'failed', verification_status: 'failed' });
    const failed = (await json(await registrationDetail(orgA(), id))).data;
    expect(failed.ownership).toMatchObject({ node_status: 'failed', can_submit: true });
  });

  it('核對通過物件成立：從申請列表移到物件列表，申請詳情變成找不到', async () => {
    const id = await register(orgA());
    await advanceOwnership(kit.kit, id, 'pending_verification', { orgId: orgA() });
    expect(await judge(orgA(), id)).toEqual({ status: 'recorded', outcome: 'verified' });

    expect(await registrations(orgA())).toEqual([]);
    const objects = await properties(orgA());
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({ id, stage: 'property', verification_status: 'verified' });
    expect((await properties(orgA(), '?group=object'))[0]).toMatchObject({ id, stage: 'property', verification_status: 'verified' });
    expect((await registrationDetail(orgA(), id)).status).toBe(404);
    expect((await json(await propertyDetail(orgA(), id))).data).toMatchObject({ id, stage: 'property' });
  });

  it('物件已成立但節點已失效：所有權已變更，留在物件列表，不在申請列表', async () => {
    const id = await established(orgA());
    await lapseOwnership(kit.kit, id, { orgId: orgA() });

    expect(await registrations(orgA())).toEqual([]);
    expect((await properties(orgA()))[0]).toMatchObject({ id, stage: 'ownership_changed' });
    expect((await properties(orgA(), '?group=object'))[0]).toMatchObject({ id, stage: 'ownership_changed' });
    expect((await registrationDetail(orgA(), id)).status).toBe(404);
    expect((await json(await propertyDetail(orgA(), id))).data).toMatchObject({ id, stage: 'ownership_changed' });
  });

  it('GET /api/properties/[id] 對申請仍回資料，帶階段欄位，沒有可建的案件種類', async () => {
    const id = await register(orgA());
    const { data } = await json(await propertyDetail(orgA(), id));
    expect(data).toMatchObject({ id, stage: 'registration', available_case_kinds: [] });
  });

  it('被個案擋住（held）的申請，與一般的平台核對中，列表與詳情完全相同', async () => {
    await established(orgA(), KEY);
    const heldId = await register(orgB(), KEY, '同名物件');
    const plainId = await register(orgB(), KEY_2, '同名物件');
    for (const id of [heldId, plainId]) await advanceOwnership(kit.kit, id, 'pending_verification', { orgId: orgB() });
    expect(await judge(orgB(), heldId)).toEqual({ status: 'held' });

    const view = async (id: string) => {
      const row = (await registrations(orgB())).find((r) => r.id === id)!;
      const detail = (await json(await registrationDetail(orgB(), id))).data;
      return mask({ ...row, anchor: undefined, ownership: detail.ownership, ownershipAnchor: undefined });
    };
    expect(await view(heldId)).toEqual(await view(plainId));
    expect((await registrations(orgB())).map((r) => r.step)).toEqual(['under_review', 'under_review']);
    expect(await properties(orgB())).toEqual([]);
  });

  it('兩個組織各自只看到自己的申請與物件', async () => {
    const a = await register(orgA(), KEY);
    const b = await register(orgB(), KEY_2);
    expect((await registrations(orgA())).map((r) => r.id)).toEqual([a]);
    expect((await registrations(orgB())).map((r) => r.id)).toEqual([b]);
    // 帶 include=registrations 仍然只回自己組織的資料
    expect((await properties(orgA(), '?include=registrations')).map((p) => p.id)).toEqual([a]);
    expect((await properties(orgB(), '?group=object&include=registrations')).map((g) => g.id)).toEqual([b]);
  });
});

describe('收回', () => {
  it('收回成功：申請消失，建號可以被別人成立，謄本檔從 FileStore 刪除，稽核事件寫在自己的鏈', async () => {
    const id = await register(orgA());
    actAs(orgA());
    expect((await postConsent(req({ method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }) }), ctx(id))).status).toBe(200);
    const form = new FormData();
    form.set('claimed_owner', '王大明');
    form.set('acquired_at', '2026-11-01');
    form.set('file', new File([new TextEncoder().encode('%PDF-1.7\n謄本內容') as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
    expect((await postOwnership(req({ method: 'POST', body: form }), ctx(id))).status).toBe(201);
    expect(kit.storeFiles().filter((f) => f.includes('transcripts'))).toHaveLength(1);

    const res = await withdrawAs(orgA(), id);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { id, result: 'withdrawn' } });

    expect(await registrations(orgA())).toEqual([]);
    expect((await registrationDetail(orgA(), id)).status).toBe(404);
    expect((await propertyDetail(orgA(), id)).status).toBe(404);
    expect(kit.storeFiles().filter((f) => f.includes('transcripts'))).toEqual([]);

    const events = await inOrg(orgA(), async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>('SELECT action, payload FROM audit.events ORDER BY seq')).rows);
    const withdrawn = events.filter((e) => e.action === 'property.registration_withdraw');
    expect(withdrawn).toHaveLength(1);
    expect(Object.keys(withdrawn[0].payload)).toEqual(['rental_unit_id']);

    // 收回之後同一個建號，別的組織照常登錄、成立
    await established(orgB(), KEY);
    expect((await properties(orgB()))).toHaveLength(1);
  });

  it('已成立的物件：回 409 與固定訊息，什麼都沒改，不留稽核事件', async () => {
    const id = await established(orgA());
    const events = () => inOrg(orgA(), async (tx) => (await tx.query('SELECT action FROM audit.events ORDER BY seq')).rows);
    const before = await events();

    const res = await withdrawAs(orgA(), id);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: WITHDRAW_ESTABLISHED_MESSAGE, code: 'established' });
    expect(await events()).toEqual(before);
    expect((await properties(orgA()))[0]).toMatchObject({ id, stage: 'property' });
  });

  it('所有權已變更的物件：回 409 established', async () => {
    const id = await established(orgA());
    await lapseOwnership(kit.kit, id, { orgId: orgA() });
    const res = await withdrawAs(orgA(), id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('established');
  });

  it('申請已被合約使用：回 409 與固定訊息，什麼都沒改，謄本檔留著', async () => {
    const id = await register(orgA());
    await inOrg(orgA(), (tx) => createContract(tx, { property_id: id, fields: { endDate: '2999-12-31' } as unknown as ContractFields, contract_type: 'lease' }));

    const res = await withdrawAs(orgA(), id);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: WITHDRAW_IN_USE_MESSAGE, code: 'in_use' });
    expect((await registrations(orgA())).map((r) => r.id)).toEqual([id]);
  });

  it('別的組織的申請、不存在的 ID、格式錯誤的 ID：回應逐位元相同（404），別人的申請沒有被動到', async () => {
    const a = await register(orgA());
    await advanceOwnership(kit.kit, a, 'pending_verification', { orgId: orgA() });
    const responses = await Promise.all([a, newUlid(), 'not-a-ulid'].map((id) => withdrawAs(orgB(), id)));
    const bodies = await Promise.all(responses.map(async (r) => [r.status, await r.text()]));
    expect(bodies[0][0]).toBe(404);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);

    const details = await Promise.all([a, newUlid(), 'not-a-ulid'].map((id) => registrationDetail(orgB(), id)));
    const detailBodies = await Promise.all(details.map(async (r) => [r.status, await r.text()]));
    expect(detailBodies[0][0]).toBe(404);
    expect(detailBodies[1]).toEqual(detailBodies[0]);
    expect(detailBodies[2]).toEqual(detailBodies[0]);
    // 與物件詳情的 404 相同
    expect(await (await propertyDetail(orgB(), newUlid())).text()).toBe(detailBodies[0][1]);

    expect((await registrations(orgA())).map((r) => [r.id, r.step])).toEqual([[a, 'under_review']]);
    expect(await inOrg(orgB(), async (tx) => (await tx.query('SELECT action FROM audit.events')).rows)).toEqual([]);
  });

  it('viewer 收不回，回應與不存在相同；viewer 讀得到申請', async () => {
    const id = await register(orgA());
    actAsContext({ kind: 'org', orgId: orgA(), orgKind: 'owner', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
    const denied = await withdraw(req({ method: 'POST' }), ctx(id));
    const missing = await withdraw(req({ method: 'POST' }), ctx(newUlid()));
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe(await missing.text());
    expect((await getRegistrations()).status).toBe(200);
    expect((await getRegistration(req(), ctx(id))).status).toBe(200);
    expect((await registrations(orgA())).map((r) => r.id)).toEqual([id]);
  });

  it('收回之後再收回：404', async () => {
    const id = await register(orgA());
    expect((await withdrawAs(orgA(), id)).status).toBe(200);
    expect((await withdrawAs(orgA(), id)).status).toBe(404);
  });
});

// 把 ULID 與時間換成固定字樣，比較兩個組織的回應時只比內容。
const ULID = /\b[0-9A-HJKMNP-TV-Z]{26}\b/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
// 顯示編碼的尾碼由租賃單位的 ID 算出，每個單位不同，等同自己的 ID
const DISPLAY_CODE = /"display_code":"[^"]*"/g;
const mask = (value: unknown): string =>
  JSON.stringify(value ?? null).replace(ULID, 'ID').replace(TIME, 'T').replace(DISPLAY_CODE, '"display_code":"CODE"');

describe('不洩漏：別人的申請與物件不改變我的回應', () => {
  type Other = 'none' | 'registration' | 'established';

  /** B 登錄、送件，看列表與詳情，再收回。A 的情況由參數決定。回傳 B 看到的所有東西。 */
  async function runAsB(other: Other, options: { judgeB?: boolean } = {}) {
    await kit.reset();
    if (other === 'registration') await register(orgA(), KEY);
    if (other === 'established') await established(orgA(), KEY);
    const id = await register(orgB(), KEY);
    await advanceOwnership(kit.kit, id, 'pending_verification', { orgId: orgB() });
    if (options.judgeB) expect(await judge(orgB(), id)).toEqual({ status: 'held' });

    const list = await registrations(orgB());
    const detail = await registrationDetail(orgB(), id);
    const objects = await properties(orgB());
    const grouped = await properties(orgB(), '?group=object');
    const withdrawn = await withdrawAs(orgB(), id);
    const afterList = await registrations(orgB());
    const audit = await inOrg(orgB(), async (tx) => (await tx.query('SELECT action, payload FROM audit.events ORDER BY seq')).rows);
    return mask({
      list,
      detail: [detail.status, await detail.json()],
      objects,
      grouped,
      withdrawn: [withdrawn.status, await withdrawn.json()],
      afterList,
      audit,
    });
  }

  it('別人沒有登錄、有同建號的申請、有同建號已成立的物件、個案停住，B 的列表、詳情、收回與稽核事件逐位元相同', async () => {
    const none = await runAsB('none');
    const registration = await runAsB('registration');
    const establishedOther = await runAsB('established');
    const held = await runAsB('established', { judgeB: true });
    expect(registration).toBe(none);
    expect(establishedOther).toBe(none);
    expect(held).toBe(none);
  });

  it('兩個組織填相同建號：各自的列表與詳情，去掉自己的 id 之後逐位元相同', async () => {
    const a = await register(orgA(), KEY);
    const b = await register(orgB(), KEY);
    await advanceOwnership(kit.kit, a, 'pending_verification', { orgId: orgA() });
    await advanceOwnership(kit.kit, b, 'pending_verification', { orgId: orgB() });

    const view = async (orgId: string, id: string) => mask({ list: await registrations(orgId), detail: await (await registrationDetail(orgId, id)).json() });
    expect(await view(orgA(), a)).toBe(await view(orgB(), b));
  });

  it('A 的收回、修改、成立，不改變 B 的任何讀值', async () => {
    const a = await register(orgA(), KEY);
    const b = await register(orgB(), KEY);
    await advanceOwnership(kit.kit, b, 'pending_verification', { orgId: orgB() });
    const snapshot = async () => mask({ list: await registrations(orgB()), detail: await (await registrationDetail(orgB(), b)).json(), events: await inOrg(orgB(), async (tx) => (await tx.query('SELECT action FROM audit.events')).rows) });
    const before = await snapshot();

    expect((await withdrawAs(orgA(), a)).status).toBe(200);
    expect(await snapshot()).toBe(before);
  });

  it('GET /api/properties/[id]/ownership 對別的組織的申請回 404，與不存在相同', async () => {
    const a = await register(orgA());
    actAs(orgB());
    const other = await getOwnerships(req(), ctx(a));
    const missing = await getOwnerships(req(), ctx(newUlid()));
    expect(other.status).toBe(404);
    expect(await other.text()).toBe(await missing.text());
  });
});
