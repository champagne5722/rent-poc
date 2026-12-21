import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-227 資料段二丙：業者主辦的合約計入共有人的同意書，在真實 PostgreSQL 上的行為（migration 0100_co_owner_consents）。
// PGlite 的權限、鎖與連線和真實 PostgreSQL 不同。這裡確認：
//   1. 真實角色下：新的屋主端函式 app_rw 能執行，內部函式不能，新欄位 app_rw 讀不到，業者直接讀同意書得 0 列。
//   2. 屋主上傳、營運者通過之後，業者的函式在真實 RLS 下得到 true（脈絡切換在真實角色下有效）。
//   3. 同時撤下與營運者判定：只有一個成功，不丟錯、不死結（鎖的順序仍是組織鏈，再項目列）。
//   4. 業者的函式與屋主的上傳同時進行，兩個連線各自的 app.org_id 不互相污染。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

describe.skipIf(!adminUrl)('業者主辦的合約計入共有人的同意書（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid()];
  const parties = [newUlid(), newUlid()];
  const practiceOrg = newUlid();
  const practiceParty = newUlid();
  const entityId = newUlid();

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 24);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙'), ($3, '業者')`, [...orgs, practiceOrg]);
    const members: Array<[string, string, string]> = [
      [orgs[0], parties[0], 'admin'],
      [orgs[1], parties[1], 'admin'],
      [practiceOrg, practiceParty, 'admin'],
    ];
    for (const [i, [orgId, partyId, role]] of members.entries()) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), orgId, userId, role]);
    }
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', 'op')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asMember = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
  const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
    withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

  async function submitted(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    const itemId = newUlid();
    const subId = newUlid();
    await asMember(i, (tx) =>
      tx.query('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        anchorId,
        newUlid(),
        subId,
        itemId,
        '王大明',
        new Date('2026-11-09T00:00:00Z'),
        `org/${orgs[i]}/transcripts/${subId}.pdf`,
        'a'.repeat(64),
        'application/pdf',
        'x.pdf',
      ]),
    );
    return { itemId, anchorId, unitId, propertyId };
  }

  const notice = () => ({ kind: 'property.verification_lapsed', title: '物件的所有權登記已變更', body: '平台已將這個物件的所有權登記標為已變更。', ids: Array.from({ length: 50 }, () => newUlid()) });

  async function flow(i: number, itemId: string, input: RosterInput): Promise<string> {
    const masked = applicantMasked(input);
    const pre = await asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, masked, '相符', newUlid(), JSON.stringify(input)]);
      return rows[0].r;
    });
    if (pre === 'held') return 'held';
    return asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
        itemId,
        masked,
        '相符',
        newUlid(),
        JSON.stringify(input),
        JSON.stringify(notice()),
      ]);
      return rows[0].outcome;
    });
  }

  let managerSeq = 0;
  /** 王先生（組織 0）核對通過，第 1 列。回傳一份業者對他的已接受申請。 */
  async function wangRequest(building: string) {
    const a = await submitted(0, building);
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    managerSeq += 1;
    const serial = String(300000 + managerSeq);
    const key = `rental_housing_manager:112:內授營:${serial}`;
    const party = newUlid();
    const practitioner = newUlid();
    const employment = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `m${managerSeq}-${party.toLowerCase()}@example.com`, `管理人員${managerSeq}`]);
    await dbh.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await dbh.owner.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [employment, practitioner, key, entityId],
    );
    const requestId = newUlid();
    const now = Date.now();
    await dbh.owner.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id)
       VALUES ($1, 'master_lease', $2, $3, $4, $5, 'accepted', $6, $7, $8, $6, $6, $9, $10)`,
      [requestId, practiceOrg, entityId, practiceParty, createHash('sha256').update(requestId).digest('hex'), new Date(now - 3_600_000), new Date(now + 168 * 3_600_000), orgs[0], new Date(now - 1_800_000), employment],
    );
    await dbh.owner.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, a.unitId]);
    return { a, requestId, unitId: a.unitId };
  }

  const upload = (requestId: string, unitId: string, covered: unknown = BROTHER, id = newUlid()) =>
    asMember(0, async (tx) => {
      const { rows } = await tx.query<Row>('SELECT * FROM org.register_request_co_owner_consent($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)', [
        id,
        requestId,
        unitId,
        'consent_letter',
        JSON.stringify(covered),
        `org/${orgs[0]}/co-owner-consents/${id}.pdf`,
        'b'.repeat(64),
        4321,
        'application/pdf',
        '同意書.pdf',
      ]);
      return { id, ...(rows[0] as { outcome: string; out_consent_id: string | null; detail: string | null }) };
    });
  const withdraw = (consentId: string) => asMember(0, async (tx) => (await tx.query<Row>('SELECT * FROM org.withdraw_co_owner_consent($1)', [consentId])).rows[0]);
  const met = (requestId: string, unitId: string) => asPractice(async (tx) => (await tx.query<{ r: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId])).rows[0].r);
  const VERIFY = ['verify', null, true, true, true, true, null, 'v1', null, null, null] as const;
  const REJECT = ['reject', 'unreadable', null, null, null, null, null, null, null, null, null] as const;
  const decideSql = 'SELECT * FROM registry.decide_co_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12)';
  const decide = (consentId: string, args: readonly unknown[] = VERIFY) =>
    asOperatorIn(orgs[0], `desk:decide:${consentId}`, async (tx) => (await tx.query<Row>(decideSql, [consentId, ...args])).rows[0]);

  it('授權與屬性：屋主端的三個函式 app_rw 能執行，內部函式不能，PUBLIC 都不能；業者的判定是 VOLATILE 而且回 boolean', async () => {
    const { rows } = await dbh.owner.query<{ nsp: string; proname: string; rw: boolean; pub: boolean; def: boolean; vol: string; result: string }>(
      `SELECT n.nspname AS nsp, p.proname, p.prosecdef AS def, p.provolatile AS vol, pg_get_function_result(p.oid) AS result,
              has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname IN ('register_request_co_owner_consent', 'list_request_co_owner_consents', 'request_co_owner_consent_summary',
                            'register_co_owner_consent_core', 'co_owner_consent_rows_of', 'co_owner_counted_rows_for_subject', 'co_owner_consent_for_subject_basis',
                            'co_owner_consent_ref', 'co_owner_request_state', 'co_owner_consent_summary_of', 'practice_co_owner_consent_met')`,
    );
    expect(rows).toHaveLength(11);
    const external = new Set(['register_request_co_owner_consent', 'list_request_co_owner_consents', 'request_co_owner_consent_summary', 'practice_co_owner_consent_met']);
    for (const r of rows) {
      expect(r.pub, r.proname).toBe(false);
      expect(r.rw, r.proname).toBe(external.has(r.proname));
      if (r.proname !== 'register_co_owner_consent_core' && r.proname !== 'co_owner_consent_rows_of' && !r.proname.startsWith('co_owner_') && r.proname !== 'practice_co_owner_consent_met') {
        expect(r.def, r.proname).toBe(true);
      }
    }
    expect(rows.find((r) => r.proname === 'practice_co_owner_consent_met')).toMatchObject({ vol: 'v', result: 'boolean', def: true });
    await expect(asMember(0, (tx) => tx.query(`SELECT registry.co_owner_counted_rows_for_subject('x', 'y', 'z', 1)`))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query(`SELECT registry.co_owner_request_state('x', 'y', 'z')`))).rejects.toThrow(/permission denied/);
  });

  it('新欄位 app_rw 讀不到，業者直接 SELECT 同意書得 0 列', async () => {
    const { requestId, unitId } = await wangRequest('9701');
    const u = await upload(requestId, unitId);
    expect(u.outcome).toBe('registered');
    for (const column of ['request_id', 'rental_unit_id', 'subject_id', 'object_key']) {
      await expect(asMember(0, (tx) => tx.query(`SELECT ${column} FROM org.co_owner_consents`))).rejects.toThrow(/permission denied/);
    }
    expect((await asPractice((tx) => tx.query('SELECT id, org_id FROM org.co_owner_consents'))).rows).toEqual([]);
    expect((await asMember(1, (tx) => tx.query('SELECT id, org_id FROM org.co_owner_consents'))).rows).toEqual([]);
    for (const table of ['registry.co_owner_consent_resolutions', 'registry.co_owner_consent_endings']) {
      await expect(asPractice((tx) => tx.query(`SELECT * FROM ${table}`))).rejects.toThrow(/permission denied/);
    }
  });

  it('真實 RLS 下：屋主上傳、營運者通過之後，業者的函式回 true，回傳之後脈絡還原', async () => {
    const { requestId, unitId } = await wangRequest('9702');
    expect(await met(requestId, unitId)).toBe(false);
    const u = await upload(requestId, unitId);
    expect(await met(requestId, unitId)).toBe(false);
    expect((await decide(u.id)).outcome).toBe('verified');
    const out = await asPractice(async (tx) => {
      const before = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
      const result = (await tx.query<{ r: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId])).rows[0].r;
      const after = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
      return { before, result, after };
    });
    expect(out).toEqual({ before: practiceOrg, result: true, after: practiceOrg });
  });

  it('真實 RLS 下：以案件讀完成狀態，業者與出租人得到同一個布林，共有人的組織得到空值，回傳之後脈絡還原（#484）', async () => {
    const { requestId, unitId } = await wangRequest('9703');
    const caseId = newUlid();
    await asPractice(async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id, source_request_id) VALUES ($1, $2, 'master_lease', 'draft', '案件', $3, $4)`, [caseId, practiceOrg, unitId, requestId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), practiceOrg, caseId, parties[0]]);
    });
    const read = async (tx: OrgTx) =>
      (await tx.query<Row>(`SELECT registry.case_co_owner_consent_met($1) AS met`, [caseId])).rows[0].met;
    const orgAfter = async (tx: OrgTx) => {
      await read(tx);
      return (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
    };
    expect([await asPractice(read), await asMember(0, read), await asMember(1, read)]).toEqual([false, false, null]);
    await decide((await upload(requestId, unitId)).id);
    expect([await asPractice(read), await asMember(0, read), await asMember(1, read)]).toEqual([true, true, null]);
    expect([await asPractice(orgAfter), await asMember(0, orgAfter)]).toEqual([practiceOrg, orgs[0]]);
  });

  it('同時操作：撤下、通過、退回同時進行，只有一個成功，不丟錯、不死結，項目與事件一致', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { requestId, unitId } = await wangRequest(`98${round}1`);
      const u = await upload(requestId, unitId);
      const results = await Promise.all([withdraw(u.id), decide(u.id), decide(u.id, REJECT), decide(u.id)]);
      const wins = results.filter((r) => ['withdrawn', 'verified', 'rejected'].includes(r.outcome));
      expect(wins, JSON.stringify(results)).toHaveLength(1);
      for (const r of results) expect(['withdrawn', 'verified', 'rejected', 'not_pending', 'already_resolved']).toContain(r.outcome);
      const { rows: events } = await dbh.owner.query<Row>('SELECT outcome, request_id, rental_unit_id, contract_id FROM registry.co_owner_consent_resolutions WHERE consent_id = $1', [u.id]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ request_id: requestId, rental_unit_id: unitId, contract_id: null });
      const { rows: items } = await dbh.owner.query<Row>('SELECT status, resolution FROM registry.review_items WHERE id = $1', [u.id]);
      const expected = { withdrawn: 'withdrawn', verified: 'match', rejected: 'mismatch' }[events[0].outcome as 'withdrawn' | 'verified' | 'rejected'];
      expect(items).toEqual([{ status: 'resolved', resolution: expected }]);
    }
  });

  it('同時上傳：同一個目標 8 個上傳同時進行，重複 5 輪，每輪剛好 1 個 registered，其餘 pending_exists，沒有例外（migration 0100_co_owner_consents 的鎖）', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { requestId, unitId } = await wangRequest(`973${round + 1}`);
      const settled = await Promise.allSettled(Array.from({ length: 8 }, () => upload(requestId, unitId)));
      expect(settled.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason)), `第 ${round + 1} 輪`).toEqual([]);
      const outcomes = settled.map((r) => (r as PromiseFulfilledResult<{ outcome: string }>).value.outcome).sort();
      expect(outcomes, `第 ${round + 1} 輪`).toEqual([...Array(7).fill('pending_exists'), 'registered']);
      const { rows } = await dbh.owner.query<Row>('SELECT count(*)::int AS n FROM org.co_owner_consents WHERE request_id = $1', [requestId]).catch(async () => {
        // org.co_owner_consents 有 FORCE RLS，管理者連線沒有設 app.org_id 時讀不到：改用事件之前的審核項目計數
        return dbh.owner.query<Row>(`SELECT count(*)::int AS n FROM registry.review_items WHERE type = 'co_owner_consent' AND payload ->> 'request_id' = $1`, [requestId]);
      });
      expect(rows[0].n, `第 ${round + 1} 輪`).toBe(1);
    }
  });

  it('業者的函式與屋主的上傳同時進行：兩個連線各自的 app.org_id 不互相污染', async () => {
    const x = await wangRequest('9741');
    const y = await wangRequest('9742');
    await decide((await upload(x.requestId, x.unitId)).id);
    const runs = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        i % 2 === 0
          ? asPractice(async (tx) => {
              const before = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
              const r1 = (await tx.query<{ r: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [x.requestId, x.unitId])).rows[0].r;
              const r2 = (await tx.query<{ r: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [y.requestId, y.unitId])).rows[0].r;
              const after = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
              return { kind: 'practice' as const, before, r1, r2, after };
            })
          : asMember(0, async (tx) => {
              const before = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
              const listed = (await tx.query<Row>('SELECT * FROM org.list_request_co_owner_consents($1, $2)', [x.requestId, x.unitId])).rows;
              const after = (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
              return { kind: 'owner' as const, before, listed: listed.length, after };
            }),
      ),
    );
    for (const r of runs) {
      if (r.kind === 'practice') expect(r).toEqual({ kind: 'practice', before: practiceOrg, r1: true, r2: false, after: practiceOrg });
      else expect(r).toEqual({ kind: 'owner', before: orgs[0], listed: 1, after: orgs[0] });
    }
  });
});
