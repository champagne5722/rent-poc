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

// #1480：物件的登記標示在真實 PostgreSQL 上的讀寫條件（migration 0490_premises_marks，規格 #1478 第 1 到 3 點）。
//   1. 兩份申請主張同一個建號時，各自只讀到自己填的那一份。
//   2. 申請通過、自己成為物件：申請階段填的那一份就是物件的登記標示。
//   3. 申請併入既有的物件：讀既有物件的那一份；既有物件沒有時讀自己申請時填的那一份；之後寫在既有的物件上。
//   4. 寫入的結果代碼：沒有持有、已封存、所有權沒有核對。
//   5. 兩位共有人同時寫入：沒有唯一鍵的錯誤，最後只有一列。
//   6. app_rw 不能直接讀寫這張表。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。核對的流程與審核台相同（照 ownership-join.pg.test.ts）。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (roster: RosterInput) => roster.rows.find((r) => r.is_applicant)!.holder_masked;

describe.skipIf(!adminUrl)('物件的登記標示（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙'), ($3, '丙')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
    }
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asMember = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
    withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

  /** 組織 i 登錄鍵（登錄申請）。 */
  async function registered(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    return { anchorId, unitId, propertyId };
  }

  /** 送謄本，再照審核台的流程判定。回 verified、failed 或 held。 */
  async function verified(i: number, anchorId: string, roster: RosterInput): Promise<string> {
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
    const masked = applicantMasked(roster);
    const pre = await asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, masked, '相符', newUlid(), JSON.stringify(roster)]);
      return rows[0].r;
    });
    if (pre === 'held') return 'held';
    return asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [itemId, masked, '相符', newUlid(), JSON.stringify(roster)]);
      return rows[0].outcome;
    });
  }

  const put = (i: number, unitId: string, mark: Record<string, unknown>) =>
    asMember(i, async (tx) => (await tx.query<{ result: string }>('SELECT result FROM registry.put_premises_mark($1, $2::jsonb, 1, $3)', [unitId, JSON.stringify(mark), newUlid()])).rows[0].result);
  const get = (i: number, unitId: string) =>
    asMember(i, async (tx) => (await tx.query<{ mark: Record<string, unknown> | null; can_edit: boolean }>('SELECT mark, can_edit FROM registry.get_premises_mark($1)', [unitId])).rows);

  it('兩份申請主張同一個建號時，各自只讀到自己填的那一份', async () => {
    const a = await registered(0, '9201');
    const b = await registered(1, '9201');
    expect(await put(0, a.unitId, { landSection: '甲' })).toBe('ok');
    expect(await get(1, b.unitId)).toEqual([{ mark: null, can_edit: true }]);
    expect(await put(1, b.unitId, { landSection: '乙' })).toBe('ok');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '甲' }, can_edit: true }]);
    expect(await get(1, b.unitId)).toEqual([{ mark: { landSection: '乙' }, can_edit: true }]);
  });

  it('申請通過、自己成為物件：申請階段填的那一份就是物件的登記標示', async () => {
    const a = await registered(0, '9202');
    expect(await put(0, a.unitId, { landSection: '申請時填的' })).toBe('ok');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '申請時填的' }, can_edit: true }]);
  });

  it('申請併入既有的物件：讀既有物件的那一份，之後寫在既有的物件上', async () => {
    const a = await registered(0, '9203');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    expect(await put(0, a.unitId, { landSection: '既有的' })).toBe('ok');
    const b = await registered(1, '9203');
    expect(await put(1, b.unitId, { landSection: '申請時填的' })).toBe('ok');
    expect(await verified(1, b.anchorId, twoHalves(2))).toBe('verified');
    expect(await get(1, b.unitId)).toEqual([{ mark: { landSection: '既有的' }, can_edit: true }]);
    expect(await put(1, b.unitId, { landSection: '共有人改的' })).toBe('ok');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '共有人改的' }, can_edit: true }]);
    const rows = (await dbh.owner.query<{ anchor_id: string; mark: Record<string, unknown> }>('SELECT anchor_id, mark FROM registry.premises_marks WHERE anchor_id = ANY($1) ORDER BY anchor_id', [[a.anchorId, b.anchorId]])).rows;
    expect(rows.find((r) => r.anchor_id === a.anchorId)?.mark).toEqual({ landSection: '共有人改的' });
    expect(rows.find((r) => r.anchor_id === b.anchorId)?.mark).toEqual({ landSection: '申請時填的' });
  });

  it('申請併入既有的物件，既有物件沒有：讀自己申請時填的那一份，之後寫在既有的物件上', async () => {
    const a = await registered(0, '9204');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    const b = await registered(1, '9204');
    expect(await put(1, b.unitId, { landSection: '申請時填的' })).toBe('ok');
    expect(await verified(1, b.anchorId, twoHalves(2))).toBe('verified');
    expect(await get(1, b.unitId)).toEqual([{ mark: { landSection: '申請時填的' }, can_edit: true }]);
    expect(await get(0, a.unitId)).toEqual([{ mark: null, can_edit: true }]);
    expect(await put(1, b.unitId, { landSection: '共有人改的' })).toBe('ok');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '共有人改的' }, can_edit: true }]);
  });

  it('寫入的結果代碼：沒有持有回 not_found，不寫任何列；讀取回零列', async () => {
    const a = await registered(0, '9205');
    expect(await put(2, a.unitId, { landSection: '丙' })).toBe('not_found');
    expect(await put(2, newUlid(), { landSection: '丙' })).toBe('not_found');
    expect(await get(2, a.unitId)).toEqual([]);
    expect((await dbh.owner.query('SELECT 1 FROM registry.premises_marks WHERE anchor_id = $1', [a.anchorId])).rows).toEqual([]);
  });

  it('寫入的結果代碼：自己的那一筆已封存回 archived，其他持有的組織不受影響', async () => {
    const a = await registered(0, '9206');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    const b = await registered(1, '9206');
    expect(await verified(1, b.anchorId, twoHalves(2))).toBe('verified');
    await asMember(0, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [a.propertyId]));
    expect(await put(0, a.unitId, { landSection: '甲' })).toBe('archived');
    expect(await get(0, a.unitId)).toEqual([{ mark: null, can_edit: false }]);
    expect(await put(1, b.unitId, { landSection: '乙' })).toBe('ok');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '乙' }, can_edit: false }]);
  });

  it('寫入的結果代碼：物件成立後所有權沒有核對（失效）回 not_verified', async () => {
    const a = await registered(0, '9207');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    expect(await put(0, a.unitId, { landSection: '甲' })).toBe('ok');
    // lapse_ownership_node 是定義者函式，受 org.ownership_nodes 的 RLS 約束：先進入屋主組織（照 practice-visibility.pg.test.ts）
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [a.anchorId, orgs[0]]);
    expect(rows).toHaveLength(1);
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgs[0]]);
      await dbh.owner.query('SELECT registry.lapse_ownership_node($1)', [rows[0].id]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
    expect(await put(0, a.unitId, { landSection: '改' })).toBe('not_verified');
    expect(await get(0, a.unitId)).toEqual([{ mark: { landSection: '甲' }, can_edit: false }]);
  });

  it('兩位共有人同時寫入：沒有唯一鍵的錯誤，最後只有一列，內容是其中一份', async () => {
    const a = await registered(0, '9208');
    expect(await verified(0, a.anchorId, twoHalves(1))).toBe('verified');
    const b = await registered(1, '9208');
    expect(await verified(1, b.anchorId, twoHalves(2))).toBe('verified');
    const results = await Promise.all([put(0, a.unitId, { landSection: '甲' }), put(1, b.unitId, { landSection: '乙' })]);
    expect(results).toEqual(['ok', 'ok']);
    const rows = (await dbh.owner.query<{ mark: Record<string, unknown> }>('SELECT mark FROM registry.premises_marks WHERE anchor_id = $1', [a.anchorId])).rows;
    expect(rows).toHaveLength(1);
    expect([{ landSection: '甲' }, { landSection: '乙' }]).toContainEqual(rows[0].mark);
  });

  it('app_rw 不能直接讀寫 registry.premises_marks', async () => {
    await expect(asMember(0, (tx) => tx.query('SELECT * FROM registry.premises_marks'))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query(`INSERT INTO registry.premises_marks (anchor_id, mark, version, updated_by_org) VALUES ($1, '{}', 1, $2)`, [newUlid(), orgs[0]]))).rejects.toThrow(/permission denied/);
  });
});
