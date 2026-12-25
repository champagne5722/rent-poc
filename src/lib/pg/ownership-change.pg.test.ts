import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { listUnitCaseHistory } from '../case-history';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段二：所有權變更（規則 3）在真實 PostgreSQL 上的行為。
// PGlite 只有一條連線，測不到同時通過。這裡讓兩份所有權變更、變更與加入同時送出，確認：
//   1. 沒有任何一方以唯一索引、死結或其他錯誤結束。
//   2. 同一個鍵上最後只有一筆已成立的物件，已驗證的鍵與活的對應互相一致。
//   3. 失效的組織收到固定文字的通知，app.org_id 在連線放回連線池之前已還原。
//   4. 真實 RLS 下，王先生、弟弟與陳先生各自讀到的所有權部。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。
// 流程與審核台相同：先在平台脈絡偵測，再進登錄方的組織判定（帶第二道確認）。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;

describe.skipIf(!adminUrl)('所有權變更（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 16);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙'), ($3, '丙'), ($4, '丁')`, orgs);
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
    return { itemId, nodeId: rows[0].node_id, anchorId, unitId };
  }

  const notice = () => ({
    kind: LAPSED_NOTIFICATION.kind,
    title: LAPSED_NOTIFICATION.title,
    body: LAPSED_NOTIFICATION.body,
    ids: Array.from({ length: 50 }, () => newUlid()),
  });

  /** 與審核台的流程相同：平台脈絡偵測，clear 才進登錄方的組織判定（帶第二道確認）。回 verified、failed、held 或 needs_confirmation。 */
  async function flow(i: number, itemId: string, input: RosterInput, confirm = true): Promise<string> {
    const masked = applicantMasked(input);
    const pre = await asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, masked, '相符', newUlid(), JSON.stringify(input)]);
      return rows[0].r;
    });
    if (pre === 'held') return 'held';
    return asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, $6, $7::jsonb)', [
        itemId,
        masked,
        '相符',
        newUlid(),
        JSON.stringify(input),
        confirm,
        JSON.stringify(notice()),
      ]);
      return rows[0].outcome;
    });
  }

  const read = (i: number, unitId: string) =>
    asMember(i, async (tx) => (await tx.query<{ row_no: number; holder_masked: string; is_mine: boolean }>('SELECT row_no, holder_masked, is_mine FROM registry.get_ownership_roster($1) ORDER BY row_no', [unitId])).rows);

  const statusOf = async (nodeId: string) => (await dbh.owner.query<{ status: string }>('SELECT n.status FROM org.ownership_nodes n WHERE n.id = $1', [nodeId])).rows[0]?.status;

  /** 一個鍵上的不變量：已成立的物件只有一個，已驗證的鍵剛好對應「狀態是已驗證」的節點，每個活的節點在最新的所有權部都有一筆對應。 */
  async function assertInvariants(building: string, nodeIds: string[]) {
    const key = building.padStart(5, '0');
    const keys = (await dbh.owner.query<{ node_id: string }>(`SELECT node_id FROM registry.verified_ownership_keys WHERE building_no = $1`, [key])).rows.map((r) => r.node_id);
    for (const nodeId of keys) expect(await statusOf(nodeId)).toBe('verified');
    for (const nodeId of nodeIds) if ((await statusOf(nodeId)) === 'verified') expect(keys).toContain(nodeId);
    expect(new Set(keys).size).toBe(keys.length);
    const established = (await dbh.owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM registry.anchors WHERE established_at IS NOT NULL AND building_no = $1`, [key])).rows[0].n;
    expect(Number(established)).toBe(1);
    // 最新的所有權部：每個活的節點剛好一筆對應，同一列與同一個組織各最多一筆活的對應
    const latest = (
      await dbh.owner.query<{ id: string }>(
        `SELECT r.id FROM registry.ownership_rosters r JOIN registry.anchors a ON a.id = r.anchor_id
          WHERE a.building_no = $1 ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC LIMIT 1`,
        [key],
      )
    ).rows[0].id;
    const links = (await dbh.owner.query<{ row_no: number; org_id: string; node_id: string }>(`SELECT row_no, org_id, node_id FROM registry.holdings WHERE roster_id = $1`, [latest])).rows;
    const live = links.filter((l) => keys.includes(l.node_id));
    expect(new Set(live.map((l) => l.row_no)).size).toBe(live.length);
    expect(new Set(live.map((l) => l.org_id)).size).toBe(live.length);
    for (const nodeId of keys) expect(links.filter((l) => l.node_id === nodeId)).toHaveLength(1);
  }

  it('弟弟賣給陳先生：真實 RLS 下，王先生讀到舊的，弟弟讀不到，陳先生讀到新的', async () => {
    const a = await submitted(0, '9201');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9201');
    expect(await flow(1, b.itemId, twoHalves(2, '2026-11-25'))).toBe('verified');
    const c = await submitted(2, '9201');
    const before = await read(0, a.unitId);
    const half = roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');

    // 沒有確認：什麼都不寫
    expect(await flow(2, c.itemId, half, false)).toBe('needs_confirmation');
    expect(await statusOf(b.nodeId)).toBe('verified');
    expect(await flow(2, c.itemId, half, true)).toBe('verified');

    expect(await statusOf(a.nodeId)).toBe('verified');
    expect(await statusOf(b.nodeId)).toBe('lapsed');
    expect(await statusOf(c.nodeId)).toBe('verified');
    // 王先生讀到最新核對過的名單，自己的列仍是第 1 列。列印日期是 NULL，不給他別人謄本的日期
    expect(before).toEqual([
      { row_no: 1, holder_masked: '王○明', is_mine: true },
      { row_no: 2, holder_masked: '王○華', is_mine: false },
    ]);
    expect(await read(0, a.unitId)).toEqual([
      { row_no: 1, holder_masked: '王○明', is_mine: true },
      { row_no: 2, holder_masked: '陳○生', is_mine: false },
    ]);
    const printed = await asMember(0, async (tx) => (await tx.query<{ printed_on: string | null }>('SELECT DISTINCT printed_on::text AS printed_on FROM registry.get_ownership_roster($1)', [a.unitId])).rows);
    expect(printed).toEqual([{ printed_on: null }]);
    expect(await read(1, b.unitId)).toEqual([]);
    expect(await read(2, c.unitId)).toEqual([
      { row_no: 1, holder_masked: '王○明', is_mine: false },
      { row_no: 2, holder_masked: '陳○生', is_mine: true },
    ]);
    // 弟弟收到固定文字的通知，王先生沒有
    const notified = await asMember(1, async (tx) => (await tx.query<{ body: string }>('SELECT body FROM org.notifications WHERE kind = $1', [LAPSED_NOTIFICATION.kind])).rows);
    expect(notified.map((n) => n.body)).toEqual([LAPSED_NOTIFICATION.body]);
    expect(await asMember(0, async (tx) => (await tx.query('SELECT 1 FROM org.notifications WHERE kind = $1', [LAPSED_NOTIFICATION.kind])).rows)).toEqual([]);
    await assertInvariants('9201', [a.nodeId, b.nodeId, c.nodeId]);
  });

  it('換了屋主：新屋主讀不到以前結束的案件，原業者與原屋主照舊讀得到自己的（#1576）', async () => {
    const seller = await submitted(0, '9207');
    expect(await flow(0, seller.itemId, roster('sole', [row('王○明', '0001', null, true)]))).toBe('verified');
    // 丁是包租業者，在王先生的房子主辦過一件包租案件，已經結束
    await dbh.owner.query(
      `INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
       VALUES ($1, $2, $3, $4, 'master_lease', '2025-01-01', '2025-12-31', '2026-01-02', 'early_termination', '業者填的原因')`,
      [newUlid(), seller.unitId, orgs[3], newUlid()],
    );
    const buyer = await submitted(2, '9207');
    expect(await flow(2, buyer.itemId, roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26'))).toBe('verified');
    expect(await statusOf(seller.nodeId)).toBe('lapsed');

    const history = (i: number, unitId: string) => asMember(i, (tx) => listUnitCaseHistory(tx, unitId));
    expect(await history(2, buyer.unitId), '新屋主自己的租賃單位').toEqual([]);
    expect(await history(2, seller.unitId), '新屋主拿前一位屋主的租賃單位編號').toEqual([]);
    expect(await history(3, seller.unitId)).toMatchObject([{ own: true, endReasonText: '業者填的原因' }]);
    expect(await history(0, seller.unitId)).toMatchObject([{ own: false, caseId: null, caseKind: 'master_lease' }]);
  });

  it('同一條連線放回連線池之後，app.org_id 與 app.ticket_id 已還原（交易內切換不外漏）', async () => {
    const a = await submitted(0, '9202');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9202');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const c = await submitted(2, '9202');
    expect(await flow(2, c.itemId, roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26'))).toBe('verified');
    // 連線池的連線是共用的：另一個沒有脈絡的交易看到的設定必須是空的
    const seen = await Promise.all(
      Array.from({ length: 8 }, () =>
        dbh.pool.query<{ org: string | null; ticket: string | null }>(`SELECT nullif(current_setting('app.org_id', true), '') AS org, nullif(current_setting('app.ticket_id', true), '') AS ticket`),
      ),
    );
    for (const r of seen) expect(r.rows[0]).toEqual({ org: null, ticket: null });
    await assertInvariants('9202', [a.nodeId, b.nodeId, c.nodeId]);
  });

  it('兩份所有權變更同時通過：沒有唯一索引或死結的錯誤，鍵上最後只有一組活的節點', async () => {
    const a = await submitted(0, '9203');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9203');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const c = await submitted(2, '9203');
    const d = await submitted(3, '9203');
    const chen = roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    const ding = roster('sole', [row('丁○生', '0001', null, true)], '2026-11-27');
    const results = await Promise.all([flow(2, c.itemId, chen), flow(3, d.itemId, ding)]);
    expect(results.every((r) => r === 'verified' || r === 'held')).toBe(true);
    expect(results.filter((r) => r === 'verified').length).toBeGreaterThanOrEqual(1);
    await assertInvariants('9203', [a.nodeId, b.nodeId, c.nodeId, d.nodeId]);
    // 丁先生的謄本最新：他一定在，弟弟一定失效
    expect(await statusOf(d.nodeId)).toBe('verified');
    expect(await statusOf(b.nodeId)).toBe('lapsed');
  });

  it('兩份所有權變更同時通過，對調順序：結果的不變量相同', async () => {
    const a = await submitted(0, '9204');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const c = await submitted(2, '9204');
    const d = await submitted(3, '9204');
    const chen = roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26');
    const ding = roster('sole', [row('丁○生', '0001', null, true)], '2026-11-27');
    const results = await Promise.all([flow(3, d.itemId, ding), flow(2, c.itemId, chen)]);
    expect(results.every((r) => r === 'verified' || r === 'held')).toBe(true);
    await assertInvariants('9204', [a.nodeId, c.nodeId, d.nodeId]);
    expect(await statusOf(d.nodeId)).toBe('verified');
    expect(await statusOf(a.nodeId)).toBe('lapsed');
  });

  it('所有權變更與加入為共有人同時送出：不丟錯，不變量成立', async () => {
    const a = await submitted(0, '9205');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9205');
    const c = await submitted(2, '9205');
    const chen = roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    const results = await Promise.all([flow(1, b.itemId, twoHalves(2)), flow(2, c.itemId, chen)]);
    expect(results.every((r) => r === 'verified' || r === 'held')).toBe(true);
    expect(results[1]).toBe('verified');
    await assertInvariants('9205', [a.nodeId, b.nodeId, c.nodeId]);
    // 王先生一定留下
    expect(await statusOf(a.nodeId)).toBe('verified');
  });

  it('預覽與判定同時進行：預覽不丟錯，也不留下 app.org_id', async () => {
    const a = await submitted(0, '9206');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const b = await submitted(1, '9206');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const c = await submitted(2, '9206');
    const chen = roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26');
    const previews = Array.from({ length: 3 }, () =>
      asOperatorIn(PLATFORM_ORG_ID, 'desk:preview', async (tx) => {
        const r = (await tx.query<{ r: { outcome: string } }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [c.itemId, '陳○生', JSON.stringify(chen)])).rows[0].r;
        const org = (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
        return { outcome: r.outcome, org };
      }),
    );
    const [decided, ...seen] = await Promise.all([flow(2, c.itemId, chen), ...previews]);
    expect(decided).toBe('verified');
    for (const s of seen as Array<{ outcome: string; org: string }>) {
      expect(['ownership_change', 'resolved']).toContain(s.outcome);
      expect(s.org).toBe(PLATFORM_ORG_ID);
    }
    await assertInvariants('9206', [a.nodeId, b.nodeId, c.nodeId]);
  });
});
