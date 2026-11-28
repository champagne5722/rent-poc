import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { noticesFor } from '../ownership/conflict';
import { decideConflict } from '../ownership/conflict-repository';
import { HALF, row, roster, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段三：取鎖的順序（真實 PostgreSQL）。
// 規則：同一個交易同時取平台鏈與鍵的鎖時，必須先取平台鏈。PGlite 只有一條連線，測不到互相等待，這裡用兩條連線交錯。
//
// 死結需要的時序（事實檔 B）：
//   1. 一個平台脈絡的交易（偵測、預覽）進入時先寫平台鏈的存取事件，拿到平台鏈的鎖，之後才要同一個鍵的鎖。
//   2. 另一個交易（決定、判定、收回登錄申請）在這之前已經拿到鍵的鎖，接著要平台鏈。兩邊互等，資料庫在 deadlock_timeout 後中止其中一個（40P01）。
// 做法：先讓平台脈絡的交易進入並停在閘門前（它持有平台鏈），再讓被測的交易開始，等它被鎖擋住之後才放行閘門。
//   被測的交易如果先取鍵再取平台鏈（舊的順序），這時它已經拿著鍵，平台脈絡的交易放行後要鍵，兩邊互等，結果是 40P01。
//   被測的交易如果先取平台鏈（新的順序），它擋在平台鏈，沒有拿鍵，平台脈絡的交易順利取鍵並結束，被測的交易再繼續。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe.skipIf(!adminUrl)('取鎖的順序（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid(), newUlid()];
  let building = 9400;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 16);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner'), ($3, '丙', 'owner'), ($4, '丁', 'owner')`, orgs);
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
  async function submitted(i: number, buildingNo: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, buildingNo, newUlid()]);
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
    return { itemId, nodeId: rows[0].node_id, anchorId, unitId, propertyId };
  }

  const precheck = (itemId: string, input: RosterInput) =>
    asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [
        itemId,
        applicantMasked(input),
        '相符',
        newUlid(),
        JSON.stringify(input),
      ]);
      return rows[0].r;
    });

  const decideCheck = (i: number, itemId: string, input: RosterInput) =>
    asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [
        itemId,
        applicantMasked(input),
        '相符',
        newUlid(),
        JSON.stringify(input),
      ]);
      return rows[0].outcome;
    });

  const decideConflictAs = (i: number, itemId: string, decision: 'later_rejected' | 'later_prevails') =>
    asOperatorIn(orgs[i], `desk:decide:${itemId}`, (tx) =>
      decideConflict(
        tx,
        itemId,
        { decision, reason: '已聯絡雙方', basis: decision === 'later_rejected' ? 'key_mismatch' : null },
        newUlid(),
        noticesFor(decision, decision === 'later_rejected' ? 'key_mismatch' : null),
        decision === 'later_prevails',
      ),
    );

  const statusOf = async (nodeId: string) => (await dbh.owner.query<{ status: string }>('SELECT n.status FROM org.ownership_nodes n WHERE n.id = $1', [nodeId])).rows[0]?.status;

  /** 有交易在等鎖（pg_stat_activity 的等待類型是 Lock）。最多等 3 秒。 */
  async function waitUntilSomeoneBlocks(): Promise<boolean> {
    for (let i = 0; i < 30; i += 1) {
      const { rows } = await dbh.owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (Number(rows[0].n) > 0) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  /**
   * 照「死結需要的時序」交錯：平台脈絡的交易先進入並持有平台鏈，被測的交易開始並被擋住，再放行平台脈絡的交易去取同一個鍵。
   * 回兩邊的結果。任何一邊以 40P01 結束就代表鎖的順序是反的。
   */
  async function interleave<T>(third: { itemId: string }, runUnderTest: () => Promise<T>) {
    const gate = deferred();
    const ready = deferred();
    const platform = asOperatorIn(PLATFORM_ORG_ID, 'desk:lock-order', async (tx) => {
      ready.resolve();
      await gate.promise;
      // 預覽走 classify_ownership_outcome，取同一個鍵的鎖
      const { rows } = await tx.query<{ r: { outcome: string } }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [
        third.itemId,
        '陳○生',
        JSON.stringify(roster('sole', [row('陳○生', '0001', null, true)], '2026-11-27')),
      ]);
      return rows[0].r.outcome;
    });
    await ready.promise;
    const underTest = runUnderTest();
    const blocked = await waitUntilSomeoneBlocks();
    gate.resolve();
    const [a, b] = await Promise.allSettled([underTest, platform]);
    return { blocked, underTest: a, platform: b };
  }

  const noDeadlock = (r: PromiseSettledResult<unknown>) => {
    if (r.status === 'rejected') expect((r.reason as { code?: string }).code, String(r.reason)).not.toBe('40P01');
  };

  /** 甲先成立（兩人各半），乙與丙同一個鍵。乙的謄本與既有的內容不同而且不比較新，所以會開個案。 */
  async function scene() {
    const buildingNo = String(++building);
    const a = await submitted(0, buildingNo);
    expect(await decideCheck(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, buildingNo);
    const c = await submitted(2, buildingNo);
    const conflicting = roster('sole', [row('乙○生', '0001', null, true)], '2026-11-01');
    return { buildingNo, a, b, c, conflicting };
  }

  it('決定個案：先鎖平台鏈再取鍵。與平台脈絡的預覽交錯，兩邊都不以死結結束', async () => {
    const s = await scene();
    expect(await precheck(s.b.itemId, s.conflicting)).toBe('held');
    const r = await interleave(s.c, () => decideConflictAs(1, s.b.itemId, 'later_rejected'));
    noDeadlock(r.underTest);
    noDeadlock(r.platform);
    expect(r.underTest.status).toBe('fulfilled');
    expect(r.platform.status).toBe('fulfilled');
    expect(r.blocked).toBe(true);
    expect(await statusOf(s.b.nodeId)).toBe('failed');
  });

  it('沒有確認的判定遇到競態開個案：先鎖平台鏈再取鍵，不以死結結束', async () => {
    const s = await scene();
    // 沒有先偵測，判定函式自己在鎖內重算，發現是衝突而開個案（競態路徑）
    const r = await interleave(s.c, () => decideCheck(1, s.b.itemId, s.conflicting));
    noDeadlock(r.underTest);
    noDeadlock(r.platform);
    expect(r.underTest.status).toBe('fulfilled');
    expect(r.platform.status).toBe('fulfilled');
    expect(r.blocked).toBe(true);
    expect((r.underTest as PromiseFulfilledResult<string>).value).toBe('held');
    expect(await statusOf(s.b.nodeId)).toBe('pending_verification');
  });

  it('申請人收回登錄申請（有開啟的個案）：先鎖平台鏈再取鍵，不以死結結束', async () => {
    const s = await scene();
    expect(await precheck(s.b.itemId, s.conflicting)).toBe('held');
    const r = await interleave(s.c, () => asMember(1, async (tx) => (await tx.query<{ outcome: string }>('SELECT * FROM registry.withdraw_registration($1)', [s.b.propertyId])).rows[0].outcome));
    noDeadlock(r.underTest);
    noDeadlock(r.platform);
    expect(r.underTest.status).toBe('fulfilled');
    expect(r.platform.status).toBe('fulfilled');
    expect(r.blocked).toBe(true);
    expect((r.underTest as PromiseFulfilledResult<string>).value).toBe('withdrawn');
    expect(await statusOf(s.b.nodeId)).toBe('lapsed');
    const decided = await dbh.owner.query<{ decision: string }>(`SELECT decision FROM registry.ownership_conflicts WHERE item_id = $1`, [s.b.itemId]);
    expect(decided.rows).toEqual([{ decision: 'later_withdrawn' }]);
  });

  it('兩個決定同時處理同一個鍵：都成功，不以唯一索引的錯誤或死結結束，最後只有一筆成立的', async () => {
    const buildingNo = String(++building);
    const a = await submitted(0, buildingNo);
    expect(await decideCheck(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, buildingNo);
    const c = await submitted(2, buildingNo);
    // 乙與丙都主張甲那一列（內容相同、申請人同一列）：各自開個案
    expect(await precheck(b.itemId, twoHalves(1))).toBe('held');
    expect(await precheck(c.itemId, twoHalves(1))).toBe('held');
    const results = await Promise.allSettled([decideConflictAs(1, b.itemId, 'later_prevails'), decideConflictAs(2, c.itemId, 'later_prevails')]);
    for (const r of results) noDeadlock(r);
    for (const r of results) {
      expect(r.status).toBe('fulfilled');
      if (r.status === 'fulfilled') expect(r.value.outcome).toBe('later_prevails');
    }
    const keys = await dbh.owner.query<{ node_id: string }>(`SELECT node_id FROM registry.verified_ownership_keys WHERE building_no = $1`, [buildingNo.padStart(5, '0')]);
    expect(keys.rows).toHaveLength(1);
    const established = await dbh.owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM registry.anchors WHERE established_at IS NOT NULL AND building_no = $1`, [buildingNo.padStart(5, '0')]);
    expect(Number(established.rows[0].n)).toBe(1);
    expect(await statusOf(a.nodeId)).toBe('lapsed');
  });

  it('決定與申請人收回登錄申請同時進行：不丟死結，個案只結案一次', async () => {
    const s = await scene();
    expect(await precheck(s.b.itemId, s.conflicting)).toBe('held');
    const results = await Promise.allSettled([
      decideConflictAs(1, s.b.itemId, 'later_rejected'),
      asMember(1, async (tx) => (await tx.query<{ outcome: string }>('SELECT * FROM registry.withdraw_registration($1)', [s.b.propertyId])).rows[0].outcome),
    ]);
    for (const r of results) noDeadlock(r);
    const conflicts = await dbh.owner.query<{ status: string; decision: string }>(`SELECT status, decision FROM registry.ownership_conflicts WHERE item_id = $1`, [s.b.itemId]);
    expect(conflicts.rows).toHaveLength(1);
    expect(conflicts.rows[0].status).toBe('decided');
    expect(['later_rejected', 'later_withdrawn']).toContain(conflicts.rows[0].decision);
  });

  it('兩個沒有確認的判定同時進行（一個衝突、一個成立）：不丟死結', async () => {
    const buildingNo = String(++building);
    const a = await submitted(0, buildingNo);
    expect(await decideCheck(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, buildingNo);
    const c = await submitted(2, buildingNo);
    const join = twoHalves(2);
    const conflicting = roster('common', [row('王○明', '0001', HALF), row('丁○生', '0004', HALF, true)], '2026-11-01');
    const results = await Promise.allSettled([decideCheck(1, b.itemId, conflicting), decideCheck(2, c.itemId, join)]);
    for (const r of results) noDeadlock(r);
    for (const r of results) expect(r.status).toBe('fulfilled');
  });
});
