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

// MIL-227 資料段二甲：營運者核對、退回、計入門檻與撤回同意在真實 PostgreSQL 上的行為（migration 0100_co_owner_consents）。
// PGlite 的權限、鎖與 RLS 和真實 PostgreSQL 不同。這裡確認：
//   1. 真實角色下：app_rw 能執行六個 registry 函式，不能執行四個內部函式，對兩張事件表沒有任何權限。
//   2. 非營運者呼叫營運者函式被拒。營運者通過之後，真實 RLS 下的門檻達標。
//   3. app_rw 直接 INSERT 的假同意書沒有審核項目，營運者核對不了，也不計入門檻。
//   4. 同時操作：撤下、通過、退回與失效同時進行，只有一個成功，不丟錯、不死結，最後狀態一致。
//   5. 弟弟的組織在上傳、核對與失效前後得到的回應逐位元相同。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
const TODAY = new Date().toISOString().slice(0, 10);
const noIds = (v: unknown) => JSON.stringify(v).replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ID>');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

describe.skipIf(!adminUrl)('共有人同意書的核對（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const outsiderId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 24);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner'), ($3, '丙', 'owner')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgs[i], userId]);
    }
    for (const [userId, label] of [[operatorId, 'op'], [outsiderId, 'out']] as const) {
      const partyId = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${label}@example.com`, label]);
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
    }
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asMember = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, operator = operatorId) =>
    withTx({ kind: 'operator', operatorId: operator, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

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

  /** 王先生（組織 0）核對通過，第 1 列。回傳他的合約。 */
  async function wangReady(building: string) {
    const a = await submitted(0, building);
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const contractId = newUlid();
    await asMember(0, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [contractId, orgs[0], a.propertyId]));
    return { a, contractId };
  }

  const upload = (i: number, contractId: string, covered: unknown = BROTHER, id = newUlid()) =>
    asMember(i, async (tx) => {
      const { rows } = await tx.query<Row>('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [
        id,
        contractId,
        'consent_letter',
        JSON.stringify(covered),
        `org/${orgs[i]}/co-owner-consents/${id}.pdf`,
        'b'.repeat(64),
        4321,
        'application/pdf',
        '同意書.pdf',
      ]);
      return { id, ...(rows[0] as { outcome: string; out_consent_id: string | null; detail: string | null }) };
    });
  const list = (i: number, contractId: string) => asMember(i, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_co_owner_consents($1)', [contractId])).rows);
  const withdraw = (i: number, consentId: string) => asMember(i, async (tx) => (await tx.query<Row>('SELECT * FROM org.withdraw_co_owner_consent($1)', [consentId])).rows[0]);
  const forContract = (i: number, contractId: string) => asMember(i, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId])).rows[0].r);
  const summary = (i: number, contractId: string) => asMember(i, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.co_owner_consent_summary($1) AS r', [contractId])).rows[0].r);

  const VERIFY = ['verify', null, true, true, true, true, null, 'v1', null, null, null] as const;
  const decideSql = 'SELECT * FROM registry.decide_co_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12)';
  const decide = (orgIdx: number, consentId: string, args: readonly unknown[] = VERIFY) =>
    asOperatorIn(orgs[orgIdx], `desk:decide:${consentId}`, async (tx) => (await tx.query<Row>(decideSql, [consentId, ...args])).rows[0]);
  const endConsent = (orgIdx: number, consentId: string) =>
    asOperatorIn(orgs[orgIdx], `desk:end:${consentId}`, async (tx) => (await tx.query<Row>('SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [consentId, 'lease_consent_withdrawn', TODAY])).rows[0]);

  it('六個 registry 函式 app_rw 能執行、PUBLIC 不能。四個內部函式 app_rw 不能。兩張事件表 app_rw 沒有任何權限', async () => {
    const { rows } = await dbh.owner.query<{ proname: string; rw: boolean; pub: boolean; def: boolean }>(
      `SELECT p.proname, p.prosecdef AS def, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('check_co_owner_consent_for_contract', 'co_owner_consent_summary', 'co_owner_consent_review_item', 'preview_co_owner_consent',
                            'decide_co_owner_consent', 'end_co_owner_consent', 'co_owner_consent_live_rows', 'co_owner_counted_rows',
                            'co_owner_consent_for_contract_basis', 'co_owner_consent_recheck')`,
    );
    expect(rows).toHaveLength(10);
    const external = new Set(['check_co_owner_consent_for_contract', 'co_owner_consent_summary', 'co_owner_consent_review_item', 'preview_co_owner_consent', 'decide_co_owner_consent', 'end_co_owner_consent']);
    for (const r of rows) {
      expect(r.pub, r.proname).toBe(false);
      expect(r.rw, r.proname).toBe(external.has(r.proname));
      expect(r.def, r.proname).toBe(external.has(r.proname));
    }
    for (const table of ['registry.co_owner_consent_resolutions', 'registry.co_owner_consent_endings']) {
      await expect(asMember(0, (tx) => tx.query(`SELECT * FROM ${table}`))).rejects.toThrow(/permission denied/);
      await expect(asMember(0, (tx) => tx.query(`INSERT INTO ${table} DEFAULT VALUES`))).rejects.toThrow(/permission denied/);
    }
    await expect(asMember(0, (tx) => tx.query(`SELECT registry.co_owner_consent_live_rows('x', ARRAY[]::text[], ARRAY[]::text[])`))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query(`SELECT registry.co_owner_counted_rows('x', 'y', 'z', 1)`))).rejects.toThrow(/permission denied/);
  });

  it('非營運者呼叫營運者函式被拒：屋主、別的組織、不是平台成員的使用者', async () => {
    const { contractId } = await wangReady('9501');
    const u = await upload(0, contractId);
    for (const run of [
      () => asMember(0, (tx) => tx.query(decideSql, [u.id, 'verify', null, true, true, true, true, null, 'v1', null, null, null])),
      () => asMember(1, (tx) => tx.query(decideSql, [u.id, 'verify', null, true, true, true, true, null, 'v1', null, null, null])),
      () => asMember(0, (tx) => tx.query('SELECT registry.preview_co_owner_consent($1)', [u.id])),
      () => asMember(0, (tx) => tx.query('SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [u.id, 'lease_consent_withdrawn', TODAY])),
      () => asOperatorIn(orgs[0], 'desk:out', (tx) => tx.query('SELECT registry.preview_co_owner_consent($1)', [u.id]), outsiderId),
      () => asMember(0, (tx) => tx.query('SELECT registry.co_owner_consent_review_item($1)', [u.id])),
    ]) {
      await expect(run()).rejects.toThrow(/只有平台營運者能執行這個動作|營運者/);
    }
    expect((await list(0, contractId))[0].status).toBe('pending_review');
  });

  it('營運者通過：真實 RLS 下門檻達標，稽核事件寫在王先生的鏈，行為者是營運者', async () => {
    const { contractId } = await wangReady('9502');
    const u = await upload(0, contractId);
    expect(await forContract(0, contractId)).toMatchObject({ status: 'evaluated', met: false, agreed_count: 1 });
    expect(await decide(0, u.id)).toEqual({ outcome: 'verified', detail: null });
    expect(await forContract(0, contractId)).toMatchObject({ status: 'evaluated', met: true, agreed_count: 2 });
    expect(await summary(0, contractId)).toMatchObject({ status: 'evaluated', verified_count: 1, agreed_count: 2, met: true });
    const { rows } = await dbh.owner.query<Row>(`SELECT actor_type, action, payload FROM audit.events WHERE chain_id = $1 AND action = 'co_owner_consent.verify'`, [orgs[0]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: 'operator', payload: { contract_id: contractId, kind: 'consent_letter', covered_count: 1, template_version: 'v1' } });
    expect((await list(0, contractId))[0]).toMatchObject({ status: 'verified' });
  });

  it('app_rw 直接 INSERT 的假同意書沒有審核項目：營運者核對不了，也不計入門檻', async () => {
    const { contractId } = await wangReady('9503');
    const id = newUlid();
    await asMember(0, (tx) =>
      tx.query(
        `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, 1, 'consent_letter', $4, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $5, repeat('d', 64), 1, 'application/pdf', 'fake.pdf', $6)`,
        [id, orgs[0], contractId, newUlid(), `org/${orgs[0]}/co-owner-consents/${id}.pdf`, parties[0]],
      ),
    );
    expect(await decide(0, id)).toEqual({ outcome: 'not_found', detail: null });
    await expect(
      asMember(0, (tx) =>
        tx.query(
          `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, check_no_id_number, grants_lease) VALUES ($1, $2, $3, 1, 'verified', 'operator', $4, true, true)`,
          [orgs[0], id, contractId, operatorId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await forContract(0, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    // 管理者連線也寫不進「非營運者的通過事件」
    await expect(
      dbh.owner.query(
        `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, check_no_id_number, grants_lease) VALUES ($1, $2, $3, 1, 'verified', 'member', $4, true, true)`,
        [orgs[0], id, contractId, parties[0]],
      ),
    ).rejects.toThrow(/co_owner_consent_resolutions_actor/);
  });

  it('同時操作：撤下、通過、退回同時進行，只有一個成功，不丟錯、不死結，項目與事件一致', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { contractId } = await wangReady(`96${round}0`);
      const u = await upload(0, contractId);
      const results = await Promise.all([
        withdraw(0, u.id),
        decide(0, u.id),
        decide(0, u.id, ['reject', 'unreadable', null, null, null, null, null, null, null, null, null]),
        decide(0, u.id),
      ]);
      const wins = results.filter((r) => ['withdrawn', 'verified', 'rejected'].includes(r.outcome));
      expect(wins, JSON.stringify(results)).toHaveLength(1);
      for (const r of results) expect(['withdrawn', 'verified', 'rejected', 'not_pending', 'already_resolved']).toContain(r.outcome);
      const { rows: events } = await dbh.owner.query<Row>('SELECT outcome FROM registry.co_owner_consent_resolutions WHERE consent_id = $1', [u.id]);
      expect(events).toHaveLength(1);
      const { rows: items } = await dbh.owner.query<Row>('SELECT status, resolution FROM registry.review_items WHERE id = $1', [u.id]);
      const expected = { withdrawn: 'withdrawn', verified: 'match', rejected: 'mismatch' }[events[0].outcome as 'withdrawn' | 'verified' | 'rejected'];
      expect(items).toEqual([{ status: 'resolved', resolution: expected }]);
    }
  });

  it('同時失效：兩位營運者同時記錄撤回，只有一個 ended，另一個 already_ended', async () => {
    const { contractId } = await wangReady('9601');
    const u = await upload(0, contractId);
    expect((await decide(0, u.id)).outcome).toBe('verified');
    const results = await Promise.all([endConsent(0, u.id), endConsent(0, u.id), endConsent(0, u.id)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['already_ended', 'already_ended', 'ended']);
    expect(await forContract(0, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    expect((await list(0, contractId))[0]).toMatchObject({ status: 'ended', ended_reason: 'lease_consent_withdrawn' });
  });

  it('弟弟的組織：王先生上傳、通過、失效前後，弟弟的所有回應逐位元相同', async () => {
    const { contractId } = await wangReady('9602');
    const b = await submitted(1, '9602');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const own = newUlid();
    await asMember(1, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [own, orgs[1], b.propertyId]));
    const seen = async () =>
      noIds([
        (await asMember(1, (tx) => tx.query('SELECT registry.check_co_owner_consent($1) AS r', [b.unitId]))).rows,
        (await asMember(1, (tx) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [b.unitId]))).rows,
        await forContract(1, contractId),
        await forContract(1, own),
        await summary(1, contractId),
        await summary(1, own),
        await list(1, contractId),
        (await asMember(1, (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [newUlid()]))).rows,
      ]);
    const before = await seen();
    const u = await upload(0, contractId);
    expect(await seen()).toBe(before);
    expect((await decide(0, u.id)).outcome).toBe('verified');
    expect(await seen()).toBe(before);
    expect((await endConsent(0, u.id)).outcome).toBe('ended');
    expect(await seen()).toBe(before);
  });

  it('別的組織猜合約 ID 與同意書 ID：與不存在逐位元相同', async () => {
    const { contractId } = await wangReady('9603');
    const u = await upload(0, contractId);
    expect((await decide(0, u.id)).outcome).toBe('verified');
    const missing = newUlid();
    expect(noIds(await forContract(2, contractId))).toBe(noIds(await forContract(2, missing)));
    expect(noIds(await summary(2, contractId))).toBe(noIds(await summary(2, missing)));
    expect(noIds(await decide(2, u.id))).toBe(noIds(await decide(2, missing)));
    expect(noIds(await endConsent(2, u.id))).toBe(noIds(await endConsent(2, missing)));
  });
});
