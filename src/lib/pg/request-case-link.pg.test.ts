import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-239：申請與案件的連結，在真實 PostgreSQL 上驗證（migration 0104）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. org.cases 的觸發器 cases_source_guard：別人的申請、無效的申請、種類不對應，錯誤都與申請不存在逐欄相同。
//   2. 來源申請建立後不得修改，結束的案件不得改回進行中。業者（app_rw）直接 UPDATE 也一樣。
//   3. 鏡像表 registry.request_cases：app_rw 沒有任何權限，跟著案件的狀態走。
//   4. 三個函式的權限：第三個組織與屋主呼叫，回應與申請不存在相同。complete_request_for_case 在 FORCE RLS 下讀 org.cases 與 org.contracts。
//   5. 完成之後業者仍讀得到物件，案件結案後讀不到。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(!adminUrl)('申請與案件的連結（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const practiceOrg = newUlid();
  const rivalOrg = newUlid();
  const ownerOrg = newUlid();
  const practiceParty = newUlid();
  const rivalParty = newUlid();
  const ownerParty = newUlid();
  const entityId = newUlid();
  const managerEmployment = newUlid();
  const now = new Date();

  const as = <T>(orgId: string, partyId: string, fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId, partyId }, fn as never) as Promise<T>;
  const asPractice = <T>(fn: Parameters<WithTx>[1]) => as<T>(practiceOrg, practiceParty, fn);
  const asRival = <T>(fn: Parameters<WithTx>[1]) => as<T>(rivalOrg, rivalParty, fn);
  const asOwner = <T>(fn: Parameters<WithTx>[1]) => as<T>(ownerOrg, ownerParty, fn);
  type Who = typeof asPractice;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲業者', 'practice'), ($2, '王先生', 'owner'), ($3, '乙業者', 'practice')`, [practiceOrg, ownerOrg, rivalOrg]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'p-link@example.com', 'p'), ($2, 'o-link@example.com', '王大明'), ($3, 'r-link@example.com', 'r')`, [practiceParty, ownerParty, rivalParty]);
    for (const [orgId, partyId] of [[practiceOrg, practiceParty], [ownerOrg, ownerParty], [rivalOrg, rivalParty]]) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, userId]);
    }
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
    await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified'), ($3, $2, 'master_lease', 'verified')`, [newUlid(), entityId, newUlid()]);
    const managerParty = newUlid();
    const practitioner = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'm-link@example.com', 'm')`, [managerParty]);
    await dbh.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', '100002', 'rental_housing_manager:112:內授營:100002', '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, managerParty],
    );
    await dbh.owner.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, 'rental_housing_manager:112:內授營:100002', 'rental_housing_manager', $3, 'verified', '2026-01-01')`,
      [managerEmployment, practitioner, entityId],
    );
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const failure = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      const e = error as { code?: string; message?: string; detail?: string; constraint?: string; table?: string; schema?: string };
      const clean = (text?: string) => text?.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ULID>');
      return { code: e.code, message: clean(e.message), detail: clean(e.detail), constraint: e.constraint, table: e.table, schema: e.schema };
    }
    return null;
  };

  /** 屋主登錄一個物件，讓它成立，並寫已驗證的鍵。 */
  async function establishedUnit(): Promise<{ unitId: string; anchorId: string }> {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asOwner(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note) VALUES ($1, $2, $3, $4, $5, $6)', [newUlid(), ownerOrg, unitId, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註']);
    });
    await keyAndEstablishPg(dbh.owner, withTx, ownerOrg, anchorId);
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [anchorId, ownerOrg]);
    await dbh.owner.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       SELECT $1, $2, a.id, a.city_code, a.town_code, a.section_code, a.building_no, coalesce(a.sub_no, '') FROM registry.anchors a WHERE a.id = $3`,
      [rows[0].id, ownerOrg, anchorId],
    );
    return { unitId, anchorId };
  }

  /** 一份已送出、待業者接受的申請，含 unitIds。送出者是屋主的 party。 */
  async function pendingRequest(unitIds: string[], kind: 'management' | 'master_lease' = 'management', submittedBy: string | null = ownerParty): Promise<string> {
    const id = newUlid();
    await dbh.owner.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at, submitted_by_party_id,
          principal_notice_version, principal_notice_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending_practice', $7, $8, $9, $7, $10, $11, $12::integer, CASE WHEN $12::integer IS NULL THEN NULL ELSE $10::timestamptz END)`,
      // 送出者已同意告知（MIL-212）：讀委託人要有告知版本。沒有送出者的舊申請沒有版本
      [id, kind, practiceOrg, entityId, practiceParty, hash(id), new Date(now.getTime() - 7_200_000), new Date(now.getTime() + 86_400_000), ownerOrg, new Date(now.getTime() - 3_600_000), submittedBy, submittedBy === null ? null : 1],
    );
    for (const u of unitIds) await dbh.owner.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    return id;
  }

  const accept = (id: string) =>
    asPractice<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.accept_mandate_request($1, $2, $3, $4)', [id, managerEmployment, newUlid(), now]));
  const endByOwner = (id: string) =>
    asOwner<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.end_mandate_request($1, $2, $3)', [id, newUlid(), now]));

  /** 已接受的申請，含一個已成立的單位。 */
  async function acceptedRequest(kind: 'management' | 'master_lease' = 'management', options: { submittedBy?: string | null } = {}) {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId], kind, options.submittedBy === undefined ? ownerParty : options.submittedBy);
    expect((await accept(id)).rows[0].outcome).toBe('accepted');
    return { unit, id };
  }

  /** 以呼叫者組織的身分（app_rw）建案件。 */
  const insertCase = (as: Who, orgId: string, input: { requestId: string | null; unitId: string; caseKind?: 'management' | 'lease' | 'master_lease' | 'sublease'; businessType?: string | null }) => {
    const caseKind = input.caseKind ?? 'management';
    const businessType = input.businessType === undefined ? (caseKind === 'lease' ? 'managed' : null) : input.businessType;
    const id = newUlid();
    return as((tx) =>
      tx.query(
        `INSERT INTO org.cases (id, org_id, kind, state, case_kind, business_type, title, rental_unit_id, source_request_id)
         VALUES ($1, $2, $3, 'draft', $4, $5, '案件', $6, $7)`,
        [id, orgId, caseKind === 'management' ? 'management' : 'lease', caseKind, businessType, input.unitId, input.requestId],
      ),
    ).then(() => id);
  };
  const practiceCase = (input: Parameters<typeof insertCase>[2]) => insertCase(asPractice, practiceOrg, input);
  const setState = (caseId: string, state: string) => asPractice((tx) => tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]));
  const mirror = async (caseId: string) => (await dbh.owner.query<{ state: string; request_id: string }>('SELECT state, request_id FROM registry.request_cases WHERE case_id = $1', [caseId])).rows;
  const requestRow = async (id: string) => (await dbh.owner.query<{ status: string; contract_sent_at: Date | null }>('SELECT status, contract_sent_at FROM registry.mandate_requests WHERE id = $1', [id])).rows[0];
  /** 業者讀得到的、因為這份申請建的物件列。 */
  const propertyIds = (fn: Who, requestId: string) =>
    fn<string[]>(async (tx) => ((await tx.query('SELECT id FROM org.properties WHERE source_request_id = $1', [requestId])) as { rows: Array<{ id: string }> }).rows.map((r) => r.id));

  it('觸發器的順序：cases_default_case_kind 先補案件種類，cases_source_guard 再檢查', async () => {
    const { rows } = await dbh.owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'org.cases'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 1) = 1 ORDER BY tgname`,
    );
    const names = rows.map((r) => r.tgname);
    expect(names.indexOf('cases_default_case_kind')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('cases_source_guard')).toBeGreaterThan(names.indexOf('cases_default_case_kind'));
  });

  it('有效的申請、種類對應：建得起來，鏡像跟著建立，案件的狀態改變時鏡像跟著改', async () => {
    const { unit, id } = await acceptedRequest('management');
    const caseId = await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'management' });
    expect(await mirror(caseId)).toEqual([{ state: 'draft', request_id: id }]);
    await setState(caseId, 'signing');
    expect(await mirror(caseId)).toEqual([{ state: 'signing', request_id: id }]);
  });

  it('被擋下的情況：別組織的申請、種類不對應、單位不在申請裡、申請無效，錯誤都與申請不存在逐欄相同，什麼都沒寫', async () => {
    const { unit, id } = await acceptedRequest('management');
    const other = await establishedUnit();
    const pending = await pendingRequest([other.unitId]);
    const ended = await acceptedRequest('management');
    await endByOwner(ended.id);
    const before = (await dbh.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM org.cases')).rows[0].n;
    const missing = await failure(() => practiceCase({ requestId: newUlid(), unitId: unit.unitId }));
    expect(missing).toMatchObject({ code: '23503', constraint: 'cases_source_request_id_fkey', table: 'cases', schema: 'org' });
    const attempts: Record<string, () => Promise<unknown>> = {
      別組織的申請: () => insertCase(asRival, rivalOrg, { requestId: id, unitId: unit.unitId }),
      包租案件連委託管理申請: () => practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'master_lease' }),
      自管租賃案件連委託管理申請: () => practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'lease', businessType: 'self_managed' }),
      單位不在申請裡: () => practiceCase({ requestId: id, unitId: other.unitId }),
      申請還沒接受: () => practiceCase({ requestId: pending, unitId: other.unitId }),
      申請已結束: () => practiceCase({ requestId: ended.id, unitId: ended.unit.unitId }),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      expect(await failure(attempt), name).toEqual(missing);
    }
    expect((await dbh.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM org.cases')).rows[0].n).toBe(before);
  });

  it('包租申請：包租案件與轉租案件能連，委託管理案件與租賃案件不能', async () => {
    const { unit, id } = await acceptedRequest('master_lease');
    expect(await failure(() => practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'management' }))).not.toBeNull();
    expect(await failure(() => practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'lease', businessType: 'managed' }))).not.toBeNull();
    await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'master_lease' });
    await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'sublease', businessType: null });
  });

  it('業者建的分租單位：代管租賃案件（委託管理申請）與轉租案件（包租申請）能連，其他種類不能', async () => {
    const mgmt = await acceptedRequest('management');
    const subletOfMgmt = await asPractice<string>(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [mgmt.unit.unitId, unitId, '301']);
      return unitId;
    });
    await practiceCase({ requestId: mgmt.id, unitId: subletOfMgmt, caseKind: 'lease', businessType: 'managed' });
    expect(await failure(() => practiceCase({ requestId: mgmt.id, unitId: subletOfMgmt, caseKind: 'management' }))).not.toBeNull();

    const master = await acceptedRequest('master_lease');
    const subletOfMaster = await asPractice<string>(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [master.unit.unitId, unitId, '301']);
      return unitId;
    });
    await practiceCase({ requestId: master.id, unitId: subletOfMaster, caseKind: 'sublease', businessType: null });
    expect(await failure(() => practiceCase({ requestId: master.id, unitId: subletOfMaster, caseKind: 'master_lease', businessType: null }))).not.toBeNull();
  });

  it('來源申請建立後不得修改，app_rw 直接 UPDATE 也一樣；結束的案件不能改回進行中', async () => {
    const { unit, id } = await acceptedRequest('management');
    const other = await acceptedRequest('management');
    const caseId = await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'management' });
    const code = (sql: string, params: unknown[] = []) => failure(() => asPractice((tx) => tx.query(sql, [caseId, ...params]))).then((f) => f?.code);
    expect(await code('UPDATE org.cases SET source_request_id = NULL WHERE id = $1')).toBe('42501');
    expect(await code('UPDATE org.cases SET source_request_id = $2 WHERE id = $1', [other.id])).toBe('42501');
    expect(await code('UPDATE org.cases SET rental_unit_id = $2 WHERE id = $1', [other.unit.unitId])).toBe('42501');
    await setState(caseId, 'terminated');
    expect(await code(`UPDATE org.cases SET state = 'active' WHERE id = $1`)).toBe('42501');
    expect(await code(`UPDATE org.cases SET title = '新標題' WHERE id = $1`)).toBeUndefined();
    expect(await mirror(caseId)).toEqual([{ state: 'terminated', request_id: id }]);
    // 沒有來源申請的案件不能事後掛上來源申請
    const plain = await practiceCase({ requestId: null, unitId: unit.unitId, caseKind: 'management' });
    expect((await failure(() => asPractice((tx) => tx.query('UPDATE org.cases SET source_request_id = $2 WHERE id = $1', [plain, id]))))?.code).toBe('42501');
  });

  it('app_rw 讀不到也寫不了鏡像表', async () => {
    const { unit, id } = await acceptedRequest('management');
    await practiceCase({ requestId: id, unitId: unit.unitId });
    for (const sql of ['SELECT * FROM registry.request_cases', `UPDATE registry.request_cases SET state = 'active'`, 'DELETE FROM registry.request_cases']) {
      expect((await failure(() => asPractice((tx) => tx.query(sql))))?.message).toMatch(/permission denied/);
    }
  });

  describe('三個函式', () => {
    const principal = (fn: Who, requestId: string) => fn<{ rows: unknown[] }>((tx) => tx.query('SELECT * FROM registry.request_principal($1)', [requestId])).then((r) => r.rows);
    const mark = (fn: Who, requestId: string, caseId: string, at: Date = new Date()) =>
      fn<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.mark_request_contract_sent($1, $2, $3)', [requestId, caseId, at])).then((r) => r.rows[0].outcome);
    const complete = (fn: Who, requestId: string, caseId: string, at: Date = new Date()) =>
      fn<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.complete_request_for_case($1, $2, $3)', [requestId, caseId, at])).then((r) => r.rows[0].outcome);
    /** 給案件一份合約（管理者連線寫，不受 RLS 限制），再由業者（app_rw）讓案件指向它。 */
    async function giveContract(caseId: string, status: string): Promise<void> {
      const contractId = newUlid();
      await dbh.owner.query(`INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields) VALUES ($1, $2, NULL, 'management', $3, '{}'::jsonb, '[]'::jsonb)`, [contractId, practiceOrg, status]);
      await asPractice((tx) => tx.query('UPDATE org.cases SET current_contract_id = $2 WHERE id = $1', [caseId, contractId]));
    }

    it('讀委託人：業者讀得到三項，屋主、乙業者、不存在的申請都是零列，逐位元相同', async () => {
      const { id } = await acceptedRequest('management');
      expect(await principal(asPractice, id)).toEqual([{ party_id: ownerParty, display_name: '王大明', email: 'o-link@example.com' }]);
      const missing = await principal(asPractice, newUlid());
      expect(missing).toEqual([]);
      expect(await principal(asRival, id)).toEqual(missing);
      expect(await principal(asOwner, id)).toEqual(missing);
    });

    it('讀委託人：舊的申請（沒有送出者）、還沒接受、已結束，與申請不存在相同', async () => {
      const missing = await principal(asPractice, newUlid());
      const old = await acceptedRequest('management', { submittedBy: null });
      expect(await principal(asPractice, old.id)).toEqual(missing);
      const other = await establishedUnit();
      expect(await principal(asPractice, await pendingRequest([other.unitId]))).toEqual(missing);
      const ended = await acceptedRequest('management');
      await endByOwner(ended.id);
      expect(await principal(asPractice, ended.id)).toEqual(missing);
      const stale = await acceptedRequest('management');
      await dbh.owner.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [stale.id]);
      expect(await principal(asPractice, stale.id)).toEqual(missing);
    });

    it('標記已送出：只寫第一次，草稿案件與第三個組織不行，已失效的申請不能復活', async () => {
      const { unit, id } = await acceptedRequest('management');
      const caseId = await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'management' });
      expect(await mark(asPractice, id, caseId)).toBe('case_not_sent');
      expect(await mark(asRival, id, caseId)).toBe('not_found');
      expect(await mark(asOwner, id, caseId)).toBe('not_found');
      await setState(caseId, 'signing');
      const first = new Date();
      expect(await mark(asPractice, id, caseId, first)).toBe('marked');
      expect(await mark(asPractice, id, caseId, new Date(first.getTime() + 60_000))).toBe('already_marked');
      expect((await requestRow(id)).contract_sent_at?.toISOString()).toBe(first.toISOString());

      const stale = await acceptedRequest('management');
      const staleCase = await practiceCase({ requestId: stale.id, unitId: stale.unit.unitId, caseKind: 'management' });
      await setState(staleCase, 'signing');
      await dbh.owner.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [stale.id]);
      expect(await mark(asPractice, stale.id, staleCase)).toBe('not_accepted');
      expect((await failure(() => mark(asPractice, stale.id, staleCase, new Date(Date.now() - 20 * 86_400_000))))?.code).toBe('22023');
      expect((await requestRow(stale.id)).contract_sent_at).toBeNull();
    });

    it('完成申請：合約全員簽完才轉成 completed，之後業者看得到物件，案件結案後看不到', async () => {
      const { unit, id } = await acceptedRequest('master_lease');
      const caseId = await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'master_lease' });
      expect(await propertyIds(asPractice, id)).toHaveLength(1);
      await giveContract(caseId, 'awaiting_tenant');
      await setState(caseId, 'signing');
      expect(await mark(asPractice, id, caseId)).toBe('marked');
      await setState(caseId, 'active');
      expect(await complete(asPractice, id, caseId)).toBe('contract_not_completed');
      await dbh.owner.query(`UPDATE org.contracts SET status = 'completed' WHERE org_id = $1 AND id = (SELECT current_contract_id FROM org.cases WHERE id = $2)`, [practiceOrg, caseId]);
      expect(await complete(asRival, id, caseId)).toBe('not_found');
      expect(await complete(asOwner, id, caseId)).toBe('not_found');
      expect(await complete(asPractice, id, caseId)).toBe('completed');
      expect(await complete(asPractice, id, caseId)).toBe('already_completed');
      expect((await requestRow(id)).status).toBe('completed');

      expect(await propertyIds(asPractice, id)).toHaveLength(1);
      expect((await asPractice<{ rows: unknown[] }>((tx) => tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unit.unitId]))).rows).toHaveLength(1);
      expect(await principal(asPractice, id)).toHaveLength(1);

      await setState(caseId, 'closed');
      expect(await propertyIds(asPractice, id)).toEqual([]);
      expect((await asPractice<{ rows: unknown[] }>((tx) => tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unit.unitId]))).rows).toEqual([]);
      expect(await principal(asPractice, id)).toEqual([]);
      expect((await failure(() => setState(caseId, 'active')))?.code).toBe('42501');
      expect(await propertyIds(asPractice, id)).toEqual([]);
    });

    it('第三個組織呼叫標記與完成：與案件、申請不存在逐位元相同', async () => {
      const { unit, id } = await acceptedRequest('management');
      const caseId = await practiceCase({ requestId: id, unitId: unit.unitId, caseKind: 'management' });
      const missingMark = await mark(asRival, newUlid(), newUlid());
      const missingComplete = await complete(asRival, newUlid(), newUlid());
      expect(await mark(asRival, id, caseId)).toBe(missingMark);
      expect(await complete(asRival, id, caseId)).toBe(missingComplete);
      expect([missingMark, missingComplete]).toEqual(['not_found', 'not_found']);
      expect((await requestRow(id)).status).toBe('accepted');
    });
  });
});
