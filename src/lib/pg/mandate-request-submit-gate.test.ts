import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { establishRecipients } from '../mandate-requests/establish-notice';
import { setMailer } from '../mailer';
import { createMockMailer, type MockMailer } from '../mailer/mock-mailer';
import { decideConflictFlow, decideOwnershipFlow, type OperatorRuns } from '../ownership';
import { advanceOwnership, lapseOwnership } from '../ownership/test-kit';
import { parsePropertyCreateInput, registerProperty, withdrawRegistration } from '../properties';
import { withTx } from './database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';
import type { OrgTx } from './with-tx';

// MIL-224 資料段：物件成立之前，屋主不能送出申請（migration 0080_mandate_requests）。連線是 PGlite 的 app_rw，RLS 生效。
// 看 registry 的列、直接寫申請列時才換成 app_owner。
//
// 分四組：
//   1. 送出的閘：核對中、未通過、被個案擋住、別人成立的物件、節點已失效，都送不出。成立後送得出。
//   2. 選單：能選與還不能選的租賃單位，判定與送出共用同一個函式。
//   3. 進度：六個步驟。
//   4. 收回登錄申請：未送出的申請不再卡住收回，收回後回到還沒確認。已送出而且有效的申請仍算引用。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const PRACTICE_ORG = newUlid();
const PRACTICE_PARTY = newUlid();
const ENTITY_ID = newUlid();
const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '1234', subNo: '' };
const KEY_2 = { ...KEY, buildingNo: '2222' };
const KEY_3 = { ...KEY, buildingNo: '3333' };

beforeEach(async () => {
  await kit.reset();
  await seedPractice();
});

/** 重置資料庫之後重建業者的種子：業者組織、執業主體與已驗證的委託管理業別。 */
async function seedPractice(): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲業者')`, [PRACTICE_ORG]);
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'practice@example.com', 'practice')`, [PRACTICE_PARTY]);
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [
      ENTITY_ID,
      PRACTICE_ORG,
    ]);
    await db.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified')`, [newUlid(), ENTITY_ID]);
  });
}

const OPERATOR_USER_ID = '00000000000000000000000A01';
const OPERATOR_PARTY_ID = '00000000000000000000000A02';

async function ensureOperator(): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'test-operator@example.com', '測試營運者') ON CONFLICT DO NOTHING`, [OPERATOR_PARTY_ID]);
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

const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
const owner = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => kit.asOwner(async (db) => (await db.query<T>(sql, params)).rows);

/** 登錄一份申請，回傳物件 ID 與租賃單位 ID。 */
async function register(orgId: string, key = KEY): Promise<{ id: string; unitId: string }> {
  const parsed = parsePropertyCreateInput({ name: '物件', address: '台北市大安區某路 1 號', anchor: { key } });
  if (!parsed.ok) throw new Error(parsed.error);
  const registered = await inOrg(orgId, (tx) => registerProperty(tx, parsed.value));
  const { rows } = await inOrg(orgId, (tx) => tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [registered.id]));
  return { id: registered.id, unitId: rows[0].rental_unit_id };
}

type Stage = 'none' | 'pending' | 'failed' | 'verified' | 'lapsed';

/** 登錄並推到指定的核對狀態。 */
async function unitAt(orgId: string, stage: Stage, key = KEY): Promise<{ id: string; unitId: string }> {
  const made = await register(orgId, key);
  if (stage === 'none') return made;
  await advanceOwnership(kit, made.id, stage === 'pending' ? 'pending_verification' : stage === 'failed' ? 'failed' : 'verified', { orgId });
  if (stage === 'lapsed') await lapseOwnership(kit, made.id, { orgId });
  return made;
}

const NOW = new Date();

/** 在業者的執業主體下備一位已驗證、任職中的租賃住宅管理人員（走 app_owner 直接寫）。回傳任職 ID。 */
async function seedManager(): Promise<string> {
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const key = 'rental_housing_manager:112:內授營:100001';
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'manager@example.com', '管理人員')`, [party]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', '100001', $3, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [employment, practitioner, key, ENTITY_ID],
    );
  });
  return employment;
}

/** 直接寫一份屋主已綁定的申請（走 app_owner）。 */
async function seedRequest(
  ownerOrg: string,
  options: {
    status?: 'pending_owner' | 'pending_practice' | 'accepted' | 'withdrawn' | 'declined';
    draft?: boolean;
    confirmedUnit?: string;
    /** 申請建立距今幾小時。超過 168 小時，連結就已過期。 */
    createdHoursAgo?: number;
    submittedHoursAgo?: number;
    managerEmploymentId?: string;
  } = {},
): Promise<string> {
  const id = newUlid();
  const status = options.status ?? 'pending_owner';
  const createdAt = new Date(Date.now() - (options.createdHoursAgo ?? 1) * 3600_000);
  const submittedAt = status === 'pending_owner' ? null : new Date(Date.now() - (options.submittedHoursAgo ?? 1) * 3600_000);
  const confirmedAt = options.confirmedUnit ? new Date(createdAt.getTime() + 60_000) : null;
  await kit.asOwner((db) =>
    db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, draft, draft_confirmed_at, confirmed_unit_id,
          created_at, link_expires_at, owner_org_id, claimed_at, submitted_at, withdrawn_at, accepted_at, closed_at, closed_by, manager_employment_id)
       VALUES ($1, 'management', $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [
        id,
        PRACTICE_ORG,
        ENTITY_ID,
        PRACTICE_PARTY,
        createHash('sha256').update(id).digest('hex'),
        status,
        options.draft ? JSON.stringify({ name: '代填物件' }) : null,
        confirmedAt,
        options.confirmedUnit ?? null,
        createdAt,
        new Date(createdAt.getTime() + 168 * 3600_000),
        ownerOrg,
        new Date(createdAt.getTime() + 30_000),
        submittedAt,
        status === 'withdrawn' ? submittedAt : null,
        status === 'accepted' ? submittedAt : null,
        status === 'declined' ? submittedAt : null,
        status === 'declined' ? 'practice' : null,
        options.managerEmploymentId ?? null,
      ],
    ),
  );
  return id;
}

interface SubmitRow {
  outcome: string;
  unit_count: number | null;
  released_object_key: string | null;
}

const submit = (orgId: string, requestId: string, unitIds: string[]) =>
  inOrg(orgId, async (tx) => (await tx.query<SubmitRow>('SELECT * FROM registry.submit_mandate_request($1, $2::text[], $3, $4)', [requestId, unitIds, newUlid(), NOW])).rows[0]);

const stateOf = async (orgId: string) =>
  Object.fromEntries((await inOrg(orgId, (tx) => tx.query<{ rental_unit_id: string; state: string }>('SELECT * FROM registry.owner_unit_options()'))).rows.map((r) => [r.rental_unit_id, r.state]));

const submittable = async (orgId: string, unitIds: string[] | null) =>
  (await inOrg(orgId, (tx) => tx.query<{ submittable_unit_ids: string }>('SELECT * FROM registry.submittable_unit_ids($1::text[])', [unitIds]))).rows.map((r) => r.submittable_unit_ids).sort();

const progressOf = async (orgId: string, requestId: string | null) =>
  (await inOrg(orgId, (tx) => tx.query<{ request_id: string; step: string | null }>('SELECT * FROM registry.owner_request_progress($1, $2)', [requestId, NOW]))).rows;

/** 申請列的現況（走 app_owner）。 */
const requestRow = async (id: string) =>
  (await owner<{ status: string; draft_confirmed_at: Date | null; confirmed_unit_id: string | null; draft: unknown; link_expires_at: Date }>(
    'SELECT status, draft_confirmed_at, confirmed_unit_id, draft, link_expires_at FROM registry.mandate_requests WHERE id = $1',
    [id],
  ))[0];

/** 業者組織收到的「收到申請」通知（RLS 只讓組織看到自己的列，所以走業者的組織脈絡）。 */
const practiceNotices = () => inOrg(PRACTICE_ORG, async (tx) => (await tx.query(`SELECT id FROM org.notifications WHERE kind = 'request.submitted'`)).rows);
const requestUnits = (id: string) => owner<{ rental_unit_id: string }>('SELECT rental_unit_id FROM registry.mandate_request_units WHERE request_id = $1', [id]);

describe('送出的閘：物件成立之前不能送出', () => {
  it('還沒交謄本、核對中、核對未通過：整份不送出，回 property_not_established，什麼都不寫，業者沒有通知', async () => {
    for (const stage of ['none', 'pending', 'failed'] as const) {
      await kit.reset();
      await seedPractice();
      const unit = await unitAt(kit.orgA, stage);
      const requestId = await seedRequest(kit.orgA);
      expect(await submit(kit.orgA, requestId, [unit.unitId])).toEqual({ outcome: 'property_not_established', unit_count: null, released_object_key: null });
      expect((await requestRow(requestId)).status).toBe('pending_owner');
      expect(await requestUnits(requestId)).toEqual([]);
      expect(await practiceNotices()).toEqual([]);
    }
  });

  it('物件成立後能送出：寫入租賃單位，狀態改成待業者接受，業者收到一則通知', async () => {
    const unit = await unitAt(kit.orgA, 'verified');
    const requestId = await seedRequest(kit.orgA);
    expect(await submit(kit.orgA, requestId, [unit.unitId])).toMatchObject({ outcome: 'submitted', unit_count: 1 });
    expect((await requestRow(requestId)).status).toBe('pending_practice');
    expect(await requestUnits(requestId)).toEqual([{ rental_unit_id: unit.unitId }]);
    expect(await practiceNotices()).toHaveLength(1);
    // MIL-239：送出時記下呼叫者的 party（委託人）
    expect(await owner('SELECT submitted_by_party_id FROM registry.mandate_requests WHERE id = $1', [requestId])).toEqual([{ submitted_by_party_id: TEST_PARTY_ID }]);
  });

  it('被拒的送出不記錄送出者：submitted_by_party_id 仍是空值', async () => {
    const unit = await unitAt(kit.orgA, 'pending');
    const requestId = await seedRequest(kit.orgA);
    expect((await submit(kit.orgA, requestId, [unit.unitId])).outcome).toBe('property_not_established');
    expect(await owner('SELECT submitted_by_party_id FROM registry.mandate_requests WHERE id = $1', [requestId])).toEqual([{ submitted_by_party_id: null }]);
  });

  it('被個案擋住與一般核對中：送出的回應與選單的狀態逐位元相同，屋主分不出自己被個案擋住', async () => {
    // 甲先成立同一個建號。乙登錄、送件，營運者判定時被個案擋住（held），乙的節點仍是待驗證
    await unitAt(kit.orgA, 'verified', KEY);
    const held = await register(kit.orgB, KEY);
    await advanceOwnership(kit, held.id, 'pending_verification', { orgId: kit.orgB });
    await ensureOperator();
    const nodeId = (await inOrg(kit.orgB, (tx) => tx.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE status = 'pending_verification'`))).rows[0].id;
    const itemId = (await owner<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' AND subject_id = $1`, [nodeId]))[0].id;
    expect(await decideOwnershipFlow(runs, itemId, { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '相符' })).toEqual({ status: 'held' });
    // 丙是一般核對中：另一個建號，送件後沒人判定
    const plain = await unitAt(kit.orgB, 'pending', KEY_2);

    const heldRequest = await seedRequest(kit.orgB);
    const plainRequest = await seedRequest(kit.orgB);
    const heldResult = await submit(kit.orgB, heldRequest, [held.unitId]);
    const plainResult = await submit(kit.orgB, plainRequest, [plain.unitId]);
    expect(heldResult).toEqual(plainResult);
    expect(heldResult.outcome).toBe('property_not_established');
    const states = await stateOf(kit.orgB);
    expect(states[held.unitId]).toBe('in_review');
    expect(states[plain.unitId]).toBe('in_review');
    // 兩份申請的進度也相同：都還沒確認
    expect((await progressOf(kit.orgB, heldRequest))[0].step).toBe((await progressOf(kit.orgB, plainRequest))[0].step);
  });

  it('別人成立的物件，自己的節點還沒核對：送不出。別人的租賃單位與不存在的租賃單位，回應逐位元相同（unit_not_found）', async () => {
    const theirs = await unitAt(kit.orgA, 'verified', KEY);
    const mine = await unitAt(kit.orgB, 'pending', KEY);
    const requestId = await seedRequest(kit.orgB);
    expect(await submit(kit.orgB, requestId, [mine.unitId])).toMatchObject({ outcome: 'property_not_established' });
    const foreign = await submit(kit.orgB, requestId, [theirs.unitId]);
    const missing = await submit(kit.orgB, requestId, [newUlid()]);
    expect(foreign).toEqual(missing);
    expect(foreign.outcome).toBe('unit_not_found');
    // 別人成立的單位不在我的選單，也不是能送出的單位
    expect(await submittable(kit.orgB, [theirs.unitId, mine.unitId])).toEqual([]);
    expect(Object.keys(await stateOf(kit.orgB))).toEqual([mine.unitId]);
  });

  it('節點已失效的一方送不出，選單也不列出；沒有有效節點時不能靠舊的核對結果', async () => {
    const unit = await unitAt(kit.orgA, 'lapsed');
    const requestId = await seedRequest(kit.orgA);
    expect(await submit(kit.orgA, requestId, [unit.unitId])).toMatchObject({ outcome: 'property_not_established' });
    expect(await stateOf(kit.orgA)).toEqual({});
    expect(await submittable(kit.orgA, null)).toEqual([]);
  });

  it('一次選多個：只要有一個不是已成立的物件，整份不送出，成立的那一個也不寫入', async () => {
    const ok = await unitAt(kit.orgA, 'verified', KEY);
    const waiting = await unitAt(kit.orgA, 'pending', KEY_2);
    const requestId = await seedRequest(kit.orgA);
    expect(await submit(kit.orgA, requestId, [ok.unitId, waiting.unitId])).toMatchObject({ outcome: 'property_not_established' });
    expect(await requestUnits(requestId)).toEqual([]);
    expect(await practiceNotices()).toEqual([]);
    expect(await submit(kit.orgA, requestId, [ok.unitId])).toMatchObject({ outcome: 'submitted' });
  });

  it('其他檢查的順序不變：連結過期回 expired，已送出回 not_pending，沒選租賃單位回 no_units，都在閘之前', async () => {
    const waiting = await unitAt(kit.orgA, 'pending', KEY);
    const expired = await seedRequest(kit.orgA, { createdHoursAgo: 200 });
    const sent = await seedRequest(kit.orgA, { status: 'pending_practice' });
    const open = await seedRequest(kit.orgA);
    expect((await submit(kit.orgA, expired, [waiting.unitId])).outcome).toBe('expired');
    expect((await submit(kit.orgA, sent, [waiting.unitId])).outcome).toBe('not_pending');
    expect((await submit(kit.orgA, open, [])).outcome).toBe('no_units');
  });
});

describe('選單：submittable_unit_ids 與 owner_unit_options', () => {
  it('四種狀態：能送出、核對中、未通過、還沒交謄本；節點已失效的不列出', async () => {
    const ok = await unitAt(kit.orgA, 'verified', KEY);
    const reviewing = await unitAt(kit.orgA, 'pending', KEY_2);
    const failed = await unitAt(kit.orgA, 'failed', KEY_3);
    const none = await register(kit.orgA, { ...KEY, buildingNo: '4444' });
    const lapsed = await unitAt(kit.orgA, 'lapsed', { ...KEY, buildingNo: '5555' });
    expect(await stateOf(kit.orgA)).toEqual({
      [ok.unitId]: 'submittable',
      [reviewing.unitId]: 'in_review',
      [failed.unitId]: 'not_passed',
      [none.unitId]: 'no_transcript',
    });
    expect(await submittable(kit.orgA, null)).toEqual([ok.unitId]);
    expect(await submittable(kit.orgA, [ok.unitId, reviewing.unitId, failed.unitId, none.unitId, lapsed.unitId])).toEqual([ok.unitId]);
  });

  it('選單的每一個 submittable 都送得出去，其餘都送不出去：選單與送出用同一個判定', async () => {
    const ok = await unitAt(kit.orgA, 'verified', KEY);
    const reviewing = await unitAt(kit.orgA, 'pending', KEY_2);
    const states = await stateOf(kit.orgA);
    for (const [unit, expected] of [
      [ok.unitId, 'submitted'],
      [reviewing.unitId, 'property_not_established'],
    ] as const) {
      const requestId = await seedRequest(kit.orgA);
      expect((await submit(kit.orgA, requestId, [unit])).outcome).toBe(expected);
      expect(states[unit] === 'submittable').toBe(expected === 'submitted');
    }
  });

  it('別的組織拿我的租賃單位 ID 查：零列，與不存在的 ID 逐位元相同', async () => {
    const mine = await unitAt(kit.orgA, 'verified');
    const probe = (unit: string) => submittable(kit.orgB, [unit]);
    expect(await probe(mine.unitId)).toEqual(await probe(newUlid()));
    expect(await probe(mine.unitId)).toEqual([]);
  });

  it('owner_unit_options：業者的組織也能持有資產，只讀到自己的（#855 丙段）。營運者脈絡被拒。submittable_unit_ids 營運者脈絡被拒', async () => {
    expect((await inOrg(PRACTICE_ORG, (tx) => tx.query('SELECT * FROM registry.owner_unit_options()'))).rows).toEqual([]);
    await ensureOperator();
    await expect(operatorIn(kit.orgA, 'desk:test', (tx) => tx.query('SELECT * FROM registry.owner_unit_options()'))).rejects.toThrow(/必須由屋主組織的成員呼叫/);
    await expect(operatorIn(kit.orgA, 'desk:test', (tx) => tx.query('SELECT * FROM registry.submittable_unit_ids(NULL)'))).rejects.toThrow(/必須由組織成員呼叫/);
  });
});

describe('進度：owner_request_progress', () => {
  /** 確認代填資料：寫 draft_confirmed_at 與 confirmed_unit_id。 */
  const confirm = (orgId: string, requestId: string, unitId: string) =>
    inOrg(orgId, (tx) => tx.query('SELECT * FROM registry.confirm_mandate_request_draft($1, $2, $3)', [requestId, unitId, NOW]));

  it('六個步驟：還沒確認、已確認待交謄本、平台核對中、未通過、已成立能送出、已送出', async () => {
    const requestId = await seedRequest(kit.orgA, { draft: true });
    expect(await progressOf(kit.orgA, requestId)).toEqual([{ request_id: requestId, step: 'not_confirmed' }]);

    const unit = await register(kit.orgA, KEY);
    await confirm(kit.orgA, requestId, unit.unitId);
    expect((await progressOf(kit.orgA, requestId))[0].step).toBe('confirmed_awaiting_transcript');

    await advanceOwnership(kit, unit.id, 'pending_verification', { orgId: kit.orgA });
    expect((await progressOf(kit.orgA, requestId))[0].step).toBe('under_review');

    // 未通過：另一份申請與另一個物件
    const failedUnit = await unitAt(kit.orgA, 'failed', KEY_2);
    const failedRequest = await seedRequest(kit.orgA, { draft: true });
    await confirm(kit.orgA, failedRequest, failedUnit.unitId);
    expect((await progressOf(kit.orgA, failedRequest))[0].step).toBe('not_passed');

    // 營運者通過核對之後：已成立能送出，送出之後：已送出
    await advanceOwnership(kit, unit.id, 'verified', { orgId: kit.orgA });
    expect((await progressOf(kit.orgA, requestId))[0].step).toBe('ready_to_submit');
    expect(await submit(kit.orgA, requestId, [unit.unitId])).toMatchObject({ outcome: 'submitted' });
    expect((await progressOf(kit.orgA, requestId))[0].step).toBe('submitted');
  });

  it('連結已過期的待屋主確認：沒有進度（null）。沒有代填資料的申請是還沒確認', async () => {
    const expired = await seedRequest(kit.orgA, { draft: true, createdHoursAgo: 200 });
    const noDraft = await seedRequest(kit.orgA);
    const steps = Object.fromEntries((await progressOf(kit.orgA, null)).map((p) => [p.request_id, p.step]));
    expect(steps[expired]).toBeNull();
    expect(steps[noDraft]).toBe('not_confirmed');
  });

  it('別的組織的申請 ID 與不存在的 ID：零列，逐位元相同，發出申請的業者也一樣。營運者脈絡被拒', async () => {
    const requestId = await seedRequest(kit.orgA);
    expect(await progressOf(kit.orgB, requestId)).toEqual(await progressOf(kit.orgB, newUlid()));
    expect(await progressOf(kit.orgB, requestId)).toEqual([]);
    expect((await inOrg(PRACTICE_ORG, (tx) => tx.query('SELECT * FROM registry.owner_request_progress($1, $2)', [requestId, NOW]))).rows).toEqual([]);
    await ensureOperator();
    await expect(operatorIn(kit.orgA, 'desk:test', (tx) => tx.query('SELECT * FROM registry.owner_request_progress($1, $2)', [requestId, NOW]))).rejects.toThrow(
      /必須由屋主組織的成員呼叫/,
    );
  });

  it('屋主端的進度不改任何業者端的讀取形狀：申請的業者函式回傳的欄位沒有進度欄位', async () => {
    const columns = await owner<{ attname: string }>(
      `SELECT unnest(p.proargnames) AS attname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'registry' AND p.proname = 'mandate_requests_for_practice'`,
    );
    const names = columns.map((c) => c.attname);
    expect(names).toContain('request_id');
    expect(names.filter((n) => /progress|step|established|confirmed|unit_ready/.test(n))).toEqual([]);
  });
});

describe('收回登錄申請：未送出的申請不再卡住', () => {
  const confirm = (orgId: string, requestId: string, unitId: string) =>
    inOrg(orgId, (tx) => tx.query('SELECT * FROM registry.confirm_mandate_request_draft($1, $2, $3)', [requestId, unitId, NOW]));
  const withdraw = (orgId: string, propertyId: string) => inOrg(orgId, (tx) => withdrawRegistration(tx, propertyId));

  it('屋主確認代填資料後收回登錄申請：收回成功，申請回到還沒確認，維持未送出，代填資料與期限不變', async () => {
    const unit = await register(kit.orgA, KEY);
    const requestId = await seedRequest(kit.orgA, { draft: true });
    await confirm(kit.orgA, requestId, unit.unitId);
    await advanceOwnership(kit, unit.id, 'pending_verification', { orgId: kit.orgA });
    const before = await requestRow(requestId);
    expect(before.confirmed_unit_id).toBe(unit.unitId);

    expect(await withdraw(kit.orgA, unit.id)).toBe('withdrawn');
    const after = await requestRow(requestId);
    expect(after).toMatchObject({ status: 'pending_owner', confirmed_unit_id: null, draft_confirmed_at: null });
    expect(after.draft).toEqual(before.draft);
    expect(after.link_expires_at).toEqual(before.link_expires_at);
    expect((await progressOf(kit.orgA, requestId))[0].step).toBe('not_confirmed');
  });

  it('連結已過期的未送出申請也不算引用：收回成功，申請回到還沒確認', async () => {
    const unit = await register(kit.orgA, KEY);
    const requestId = await seedRequest(kit.orgA, { draft: true, createdHoursAgo: 200, confirmedUnit: unit.unitId });
    expect(await withdraw(kit.orgA, unit.id)).toBe('withdrawn');
    expect(await requestRow(requestId)).toMatchObject({ status: 'pending_owner', confirmed_unit_id: null, draft_confirmed_at: null });
  });

  it('已送出而且還有效的申請仍算引用：待業者接受、已接受都回 in_use，什麼都不改', async () => {
    for (const status of ['pending_practice', 'accepted'] as const) {
      await kit.reset();
      await seedPractice();
      // 物件不能在核對通過前送出，所以直接寫申請與租賃單位（走 app_owner）模擬已送出
      const unit = await register(kit.orgA, KEY);
      const requestId = await seedRequest(kit.orgA, { status, confirmedUnit: unit.unitId, managerEmploymentId: status === 'accepted' ? await seedManager() : undefined });
      await kit.asOwner((db) => db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unit.unitId]));
      expect(await withdraw(kit.orgA, unit.id)).toBe('in_use');
      expect(await requestRow(requestId)).toMatchObject({ confirmed_unit_id: unit.unitId });
      expect((await inOrg(kit.orgA, (tx) => tx.query('SELECT id FROM org.properties WHERE id = $1', [unit.id]))).rows).toHaveLength(1);
    }
  });

  it('已收回、已拒絕、送出後 7 天已失效的申請不算引用：收回成功', async () => {
    const cases: Array<Parameters<typeof seedRequest>[1]> = [{ status: 'withdrawn' }, { status: 'declined' }, { status: 'pending_practice', submittedHoursAgo: 200 }];
    for (const options of cases) {
      await kit.reset();
      await seedPractice();
      const unit = await register(kit.orgA, KEY);
      const requestId = await seedRequest(kit.orgA, { ...options, confirmedUnit: unit.unitId });
      await kit.asOwner((db) => db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unit.unitId]));
      expect(await withdraw(kit.orgA, unit.id)).toBe('withdrawn');
    }
  });

  it('只動呼叫者自己的申請：別的組織的申請列不被改，業者端的申請內容不變', async () => {
    const unit = await register(kit.orgA, KEY);
    const mine = await seedRequest(kit.orgA, { draft: true, confirmedUnit: unit.unitId });
    const others = await seedRequest(kit.orgB, { draft: true, confirmedUnit: unit.unitId });
    const practiceView = () => inOrg(PRACTICE_ORG, (tx) => tx.query('SELECT * FROM registry.mandate_requests_for_practice(NULL, $1)', [NOW]));
    const before = JSON.stringify((await practiceView()).rows);
    expect(await withdraw(kit.orgA, unit.id)).toBe('withdrawn');
    expect((await requestRow(mine)).confirmed_unit_id).toBeNull();
    expect((await requestRow(others)).confirmed_unit_id).toBe(unit.unitId);
    // 業者讀到的申請內容與收回之前逐位元相同（屋主的確認與收回都看不出來）
    expect(JSON.stringify((await practiceView()).rows)).toBe(before);
    expect(await practiceNotices()).toEqual([]);
  });

  it('已成立的物件收回：回 established，申請不變', async () => {
    const unit = await unitAt(kit.orgA, 'verified');
    const requestId = await seedRequest(kit.orgA, { draft: true, confirmedUnit: unit.unitId });
    expect(await withdraw(kit.orgA, unit.id)).toBe('established');
    expect((await requestRow(requestId)).confirmed_unit_id).toBe(unit.unitId);
  });
});

describe('物件成立的通知與 email', () => {
  let mailer: MockMailer;
  const ORIGIN = 'https://rent.example.com';
  let originalOrigin: string | undefined;
  beforeEach(() => {
    mailer = createMockMailer();
    setMailer(mailer);
    originalOrigin = process.env.APP_ORIGIN;
    process.env.APP_ORIGIN = ORIGIN;
  });
  afterEach(() => {
    setMailer(undefined);
    if (originalOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = originalOrigin;
  });

  /** 換一個空的 Mock 信箱，丟掉之前的信。 */
  const resetMailer = () => {
    mailer = createMockMailer();
    setMailer(mailer);
  };
  const UPLOADER_EMAIL = 'route-test@example.com';
  const verifiedMails = () => mailer.sent.filter((m) => m.kind === 'property.verification_passed');
  const notices = (orgId: string) =>
    inOrg(orgId, async (tx) => (await tx.query<{ kind: string; title: string; body: string; link_path: string | null }>(`SELECT kind, title, body, link_path FROM org.notifications ORDER BY id`)).rows);
  const emailRows = (orgId: string) =>
    inOrg(orgId, async (tx) => (await tx.query<{ to_email: string; subject: string; body_text: string; sent_at: Date | null }>(`SELECT to_email, subject, body_text, sent_at FROM org.notification_emails ORDER BY id`)).rows);

  /** 登錄、送件後確認代填資料，申請指向這個租賃單位。回傳物件與申請。 */
  async function pendingWithRequest(orgId: string, options: Parameters<typeof seedRequest>[1] = {}, key = KEY) {
    const made = await register(orgId, key);
    await advanceOwnership(kit, made.id, 'pending_verification', { orgId });
    const requestId = await seedRequest(orgId, { draft: true, confirmedUnit: made.unitId, ...options });
    return { ...made, requestId };
  }
  const establish = (orgId: string, propertyId: string) => advanceOwnership(kit, propertyId, 'verified', { orgId });

  it('沒有申請：站內通知維持原文，連結是物件頁。email 寄給上傳謄本的那位成員，內容只說物件已成立，不提申請與業者', async () => {
    const made = await pendingWithRequest(kit.orgA, { status: 'withdrawn' });
    await establish(kit.orgA, made.id);
    const [notice] = await notices(kit.orgA);
    expect(notice).toEqual({
      kind: 'property.verification_passed',
      title: '物件已成立',
      body: '平台已比對出租權源文件，物件已成立。現在可以建立案件。',
      link_path: `/properties/${made.id}`,
    });
    expect(verifiedMails()).toHaveLength(1);
    const [mail] = verifiedMails();
    expect(mail).toMatchObject({ to: UPLOADER_EMAIL, subject: '物件已成立' });
    expect(mail.text).not.toContain('/requests/');
    expect(mail.text).not.toContain('甲業者');
    expect((await emailRows(kit.orgA)).map((r) => [r.to_email, r.sent_at !== null])).toEqual([[UPLOADER_EMAIL, true]]);
  });

  it('屋主有一份還沒送出而且連結還有效的申請：站內通知與 email 多一段提示，連結指到申請頁，email 有申請頁的網址', async () => {
    const made = await pendingWithRequest(kit.orgA);
    await establish(kit.orgA, made.id);
    const [notice] = await notices(kit.orgA);
    expect(notice.link_path).toBe(`/requests/${made.requestId}`);
    expect(notice.body).toContain('平台已比對出租權源文件，物件已成立。');
    expect(notice.body).toContain('你還有一份「甲業者有限公司」的委託管理申請還沒送出。');
    expect(notice.body).toMatch(/請在 \d+月\d+日前回到申請頁，選擇租賃單位並送出。/);
    const [mail] = verifiedMails();
    expect(mail.to).toBe(UPLOADER_EMAIL);
    expect(mail.text).toContain('你還有一份「甲業者有限公司」的委託管理申請還沒送出。');
    expect(mail.text).toContain(`${ORIGIN}/requests/${made.requestId}`);
    // 不含連結碼與建號以外的個資以外的內容：只有業者名稱與申請種類
    expect(mail.text).not.toMatch(/request\/[0-9a-f]{20,}/);
  });

  it('連結已過期、已送出、別的組織的申請：不提申請（連結仍是物件頁），email 還是照寄', async () => {
    for (const options of [{ createdHoursAgo: 200 }, { status: 'pending_practice' as const }]) {
      await kit.reset();
      await seedPractice();
      resetMailer();
      const made = await pendingWithRequest(kit.orgA, options);
      await establish(kit.orgA, made.id);
      const [notice] = await notices(kit.orgA);
      expect(notice.link_path).toBe(`/properties/${made.id}`);
      expect(notice.body).not.toContain('甲業者');
      const [mail] = verifiedMails();
      expect(mail.text).not.toContain('甲業者');
      expect(mail.text).not.toContain('/requests/');
    }
    // 別的組織的申請指向我的租賃單位：不算我的申請
    await kit.reset();
    await seedPractice();
    resetMailer();
    const made = await register(kit.orgA, KEY);
    await advanceOwnership(kit, made.id, 'pending_verification', { orgId: kit.orgA });
    await seedRequest(kit.orgB, { draft: true, confirmedUnit: made.unitId });
    await establish(kit.orgA, made.id);
    const [notice] = await notices(kit.orgA);
    expect(notice.link_path).toBe(`/properties/${made.id}`);
    expect(verifiedMails()[0].text).not.toContain('/requests/');
  });

  it('沒有上傳者可查時，email 寄給組織的每位管理員；沒有管理員時沒有收件人', async () => {
    // 另建一個還沒有任何成員的組織：測試工具的 A、B 組織已經有固定帳號這位管理員
    const emptyOrg = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '沒有成員的組織')`, [emptyOrg]));
    expect(await inOrg(emptyOrg, (tx) => establishRecipients(tx, newUlid()))).toEqual([]);
    const adminUser = newUlid();
    const adminParty = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'admin-a@example.com', '管理員')`, [adminParty]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [adminUser, adminParty]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), emptyOrg, adminUser]);
      // 別的組織的管理員不得出現
      const otherUser = newUlid();
      const otherParty = newUlid();
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'admin-b@example.com', '別人')`, [otherParty]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [otherUser, otherParty]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, otherUser]);
    });
    expect(await inOrg(emptyOrg, (tx) => establishRecipients(tx, newUlid()))).toEqual(['admin-a@example.com']);
  });

  it('成立點 B（營運者決定後來的成立）：站內通知本文有提示，email 寄給屋主自己。核對被個案停住時什麼都不寄', async () => {
    await unitAt(kit.orgA, 'verified', KEY);
    resetMailer();
    const later = await pendingWithRequest(kit.orgB, {}, KEY);
    await ensureOperator();
    const nodeId = (await inOrg(kit.orgB, (tx) => tx.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE status = 'pending_verification'`))).rows[0].id;
    const itemId = (await owner<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' AND subject_id = $1`, [nodeId]))[0].id;
    expect(await decideOwnershipFlow(runs, itemId, { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '相符' })).toEqual({ status: 'held' });
    // 停住時：乙沒有任何通知與 email，看不出自己被個案擋住
    expect(await notices(kit.orgB)).toEqual([]);
    expect(await emailRows(kit.orgB)).toEqual([]);
    expect(verifiedMails()).toEqual([]);

    expect(await decideConflictFlow(runs, itemId, { decision: 'coexist', reason: '共有', basis: null })).toMatchObject({ status: 'decided' });
    const [notice] = await notices(kit.orgB);
    expect(notice).toMatchObject({ kind: 'property.verification_passed', title: '物件已成立' });
    expect(notice.body).toContain('你還有一份「甲業者有限公司」的委託管理申請還沒送出。');
    expect(notice.link_path).toBe(`/properties/${later.id}`);
    const mails = verifiedMails();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: UPLOADER_EMAIL, subject: '物件已成立' });
    expect(mails[0].text).toContain(`${ORIGIN}/requests/${later.requestId}`);
    // 決定後來的成立之後，先前的一方的失效通知沒有 email
    expect((await emailRows(kit.orgA)).map((r) => r.subject)).toEqual(['物件已成立']);
  });

  /** 兩方都有節點，後來的一方（乙）核對被個案停住。回審核台項目編號。 */
  async function heldLater() {
    await unitAt(kit.orgA, 'verified', KEY);
    await pendingWithRequest(kit.orgB, {}, KEY);
    await ensureOperator();
    const nodeId = (await inOrg(kit.orgB, (tx) => tx.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE status = 'pending_verification'`))).rows[0].id;
    const itemId = (await owner<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' AND subject_id = $1`, [nodeId]))[0].id;
    return itemId;
  }

  it('MIL-261：核對被個案停住、後來的不成立，都不呼叫 onEstablished', async () => {
    const itemId = await heldLater();
    const calls: string[] = [];
    const onEstablished = async (orgId: string) => {
      calls.push(orgId);
    };
    expect(await decideOwnershipFlow(runs, itemId, { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '相符' }, { onEstablished })).toEqual({ status: 'held' });
    expect(await decideConflictFlow(runs, itemId, { decision: 'later_rejected', reason: '不符', basis: 'key_mismatch' }, { onEstablished })).toMatchObject({ status: 'decided' });
    expect(calls).toEqual([]);
  });

  it('MIL-261：後來的一方並存而成立時，決定提交之後呼叫 onEstablished，參數是後來的一方的組織', async () => {
    const itemId = await heldLater();
    const calls: string[] = [];
    const onEstablished = async (orgId: string) => {
      calls.push(orgId);
    };
    expect(await decideOwnershipFlow(runs, itemId, { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '相符' }, { onEstablished })).toEqual({ status: 'held' });
    expect(await decideConflictFlow(runs, itemId, { decision: 'coexist', reason: '共有', basis: null }, { onEstablished })).toMatchObject({ status: 'decided' });
    expect(calls).toEqual([kit.orgB]);
  });

  it('業者不產生任何寄給屋主的 email：業者的通知與 email 列都是空的，寄出的信只有屋主自己收到', async () => {
    const made = await pendingWithRequest(kit.orgA);
    await establish(kit.orgA, made.id);
    expect(await inOrg(PRACTICE_ORG, async (tx) => (await tx.query('SELECT id FROM org.notifications')).rows)).toEqual([]);
    expect(await inOrg(PRACTICE_ORG, async (tx) => (await tx.query('SELECT id FROM org.notification_emails')).rows)).toEqual([]);
    expect([...new Set(mailer.sent.map((m) => m.to))]).toEqual([UPLOADER_EMAIL]);
  });
});
