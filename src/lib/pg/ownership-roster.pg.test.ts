import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-223：所有權部在真實 PostgreSQL 上的行為（PGlite 只有一條連線，測不到同時寫入，也沒有真實的 RLS 與延遲觸發器時序）。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。案例的資料準備與 ownership-roster.test.ts 相同。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

interface RosterRow {
  holder_masked: string;
  share_num?: number;
  share_den?: number;
  is_applicant?: boolean;
}
const rosterOf = (type: string, rows: RosterRow[]) => ({ printed_on: '2026-11-20', ownership_type: type, rows });
const TWO_HALVES = rosterOf('common', [
  { holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
  { holder_masked: '王○華', share_num: 1, share_den: 2 },
]);

describe.skipIf(!adminUrl)('所有權部（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner'), ($3, '丙', 'owner')`, orgs);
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

  /** 組織 i 登錄鍵並送件。 */
  async function submitted(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [newUlid(), orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    const itemId = newUlid();
    const subId = newUlid();
    const { rows } = await asMember(i, (tx) =>
      tx.query<{ node_id: string }>('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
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
    return { itemId, nodeId: rows[0].node_id, anchorId, unitId, subId };
  }

  const decide = (i: number, itemId: string, roster: unknown) =>
    asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [
        itemId,
        '王○明',
        '相符',
        newUlid(),
        JSON.stringify(roster),
      ]);
      return rows[0].outcome;
    });

  const read = (i: number, unitId: string) =>
    asMember(i, async (tx) => (await tx.query<{ row_no: number; holder_masked: string; is_mine: boolean }>('SELECT row_no, holder_masked, is_mine FROM registry.get_ownership_roster($1)', [unitId])).rows);

  it('兩個組織同時核對同一個鍵，各帶所有權部：一個成立並記錄，另一個被擋住並只存草稿', async () => {
    const a = await submitted(0, '8001');
    const b = await submitted(1, '8001');
    const results = await Promise.all([decide(0, a.itemId, TWO_HALVES), decide(1, b.itemId, TWO_HALVES)]);
    expect([...results].sort()).toEqual(['held', 'verified']);
    const rosters = (await dbh.owner.query('SELECT source_node_id FROM registry.ownership_rosters WHERE source_node_id = ANY($1)', [[a.nodeId, b.nodeId]])).rows;
    expect(rosters).toHaveLength(1);
    const heldNode = results[0] === 'held' ? a.nodeId : b.nodeId;
    const drafts = (await dbh.owner.query('SELECT node_id FROM registry.ownership_roster_drafts WHERE node_id = ANY($1)', [[a.nodeId, b.nodeId]])).rows;
    expect(drafts).toEqual([{ node_id: heldNode }]);
  });

  it('兩個組織同時核對不同的鍵：各記錄自己的所有權部，各自讀得到，is_mine 對得上', async () => {
    const a = await submitted(0, '8002');
    const b = await submitted(1, '8003');
    const results = await Promise.all([decide(0, a.itemId, TWO_HALVES), decide(1, b.itemId, rosterOf('sole', [{ holder_masked: '王○明', is_applicant: true }]))]);
    expect(results).toEqual(['verified', 'verified']);
    expect((await read(0, a.unitId)).map((r) => [r.holder_masked, r.is_mine])).toEqual([
      ['王○明', true],
      ['王○華', false],
    ]);
    expect((await read(1, b.unitId)).map((r) => [r.holder_masked, r.is_mine])).toEqual([['王○明', true]]);
    // 彼此讀不到對方的物件
    expect(await read(0, b.unitId)).toEqual([]);
    expect(await read(1, a.unitId)).toEqual([]);
  });

  it('只有物件列的組織與節點待驗證的組織讀不到（真實 RLS）', async () => {
    const a = await submitted(0, '8004');
    expect(await decide(0, a.itemId, TWO_HALVES)).toBe('verified');
    // 在別人的單位上放一列營運資料：app_rw 不能這樣寫（0101 的 properties_a_origin_guard），改用 app_owner 進入組織脈絡寫入
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgs[2]]);
      await dbh.owner.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [newUlid(), orgs[2], a.unitId, '營運資料', '某地址']);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
    expect(await read(2, a.unitId)).toEqual([]);
    await asMember(2, (tx) =>
      tx.query('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        a.anchorId,
        newUlid(),
        newUlid(),
        newUlid(),
        '丙',
        new Date('2026-11-09T00:00:00Z'),
        `org/${orgs[2]}/transcripts/x.pdf`,
        'a'.repeat(64),
        'application/pdf',
        'x.pdf',
      ]),
    );
    expect(await read(2, a.unitId)).toEqual([]);
    expect(await read(0, a.unitId)).toHaveLength(2);
  });

  it('延遲檢查：直接寫 SQL，合計不是 1 時提交失敗，合法時提交成功', async () => {
    const a = await submitted(0, '8005');
    expect(await decide(0, a.itemId, TWO_HALVES)).toBe('verified');
    const attempt = async (shares: Array<[number, number]>) => {
      const id = newUlid();
      await dbh.owner.query('BEGIN');
      try {
        await dbh.owner.query(
          `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
           VALUES ($1, $2, 'common', DATE '2026-11-10', $3, $4, $5, $6)`,
          [id, a.anchorId, shares.length, a.nodeId, a.subId, operatorId],
        );
        for (const [n, [num, den]] of shares.entries()) {
          await dbh.owner.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, $2, $3, $4, $5)`, [id, n + 1, `王○${n}`, num, den]);
        }
        await dbh.owner.query(`INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id) VALUES ($1, 1, $2, $3)`, [id, orgs[0], a.nodeId]);
        await dbh.owner.query('COMMIT');
        return 'committed';
      } catch (error) {
        await dbh.owner.query('ROLLBACK');
        return (error as Error).message;
      }
    };
    expect(await attempt([[1, 2], [1, 3]])).toMatch(/合計必須等於 1/);
    expect(await attempt([[1, 2], [1, 3], [1, 6]])).toBe('committed');
  });

  it('同一份所有權部的 app_rw 直接讀寫都被拒', async () => {
    await expect(asMember(0, (tx) => tx.query('SELECT * FROM registry.ownership_rosters'))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id) VALUES ($1, 1, $2, $3)', [newUlid(), orgs[0], newUlid()]))).rejects.toThrow(/permission denied/);
  });
});
