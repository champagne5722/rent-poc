import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { caseModel, CASE_STATES } from '../case-model';
import { LINK_CASE_SQL } from '../case-store/link-sql';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 案件期間的鏡像（#855）：期間不重疊、前提是否生效、刊登資格的事實與自動下架。三個組織各看一次，確認不洩漏。

const TODAY = '2027-03-15';
let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let owner: string;
let operator: string;
let broker: string;
let unitId: string;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  [owner, operator, broker, unitId] = [newUlid(), newUlid(), newUlid(), newUlid()];
  await asRole(db, 'app_owner', () =>
    db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '屋主', 'owner'), ($2, '業者', 'practice'), ($3, '經紀', 'practice')`, [owner, operator, broker]),
  );
  // 同一個測試庫的鍵與單位都是新的。單位由擁有者直接建，三個組織各有一列物件指向它
  const anchorId = newUlid();
  await asRole(db, 'app_owner', async () => {
    await db.query(`INSERT INTO registry.anchors (id) VALUES ($1)`, [anchorId]);
    await db.query(`INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type) VALUES ($1, $2, '0000', 'whole')`, [unitId, anchorId]);
  });
  // 單位的來源守門不是這個檔要測的：正式流程由登錄與接受申請建立物件列，這裡直接寫入
  await asRole(db, 'app_owner', () => db.exec('ALTER TABLE org.properties DISABLE TRIGGER properties_a_origin_guard'));
  for (const orgId of [owner, operator, broker]) {
    await inOrg(orgId, (tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '地址')`, [newUlid(), orgId, unitId]));
  }
  await asRole(db, 'app_owner', () => db.exec('ALTER TABLE org.properties ENABLE TRIGGER properties_a_origin_guard'));
});

const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);

async function newCase(orgId: string, kind: string, o: { state?: string; start?: string | null; end?: string | null; businessType?: string } = {}): Promise<string> {
  const id = newUlid();
  await inOrg(orgId, (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id, term_start, term_end) VALUES ($1, $2, $3, $4, $5, '案件', $6, $7, $8)`,
      [id, orgId, kind, o.state ?? 'active', kind === 'lease' ? (o.businessType ?? 'self_managed') : null, unitId, o.start === undefined ? '2027-01-01' : o.start, o.end === undefined ? '2027-12-31' : o.end],
    ),
  );
  return id;
}
const setState = (orgId: string, caseId: string, state: string) => inOrg(orgId, (tx) => tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]));

describe('資料庫與案件模型用同一套「生效中」', () => {
  it('每一種業務、每一個狀態、有沒有迄日', async () => {
    const now = new Date(`${TODAY}T12:00:00+08:00`);
    for (const caseKind of ['lease', 'management', 'master_lease', 'sublease', 'letting_mandate']) {
      for (const state of CASE_STATES) {
        for (const termEnd of [null, '2027-03-14', TODAY, '2027-03-16']) {
          const { rows } = await asRole(db, 'app_owner', () => db.query<{ ok: boolean }>('SELECT registry.case_in_force($1, $2, $3::date, $4::date) AS ok', [caseKind, state, termEnd, TODAY]));
          expect(rows[0]!.ok, `${caseKind} ${state} ${termEnd}`).toBe(caseModel.isCaseInForce({ caseKind, state, termEnd }, now));
        }
      }
    }
  });
});

describe('期間不得重疊（跨組織）', () => {
  it.each(['management', 'master_lease', 'letting_mandate'])('%s：別的組織在重疊的期間送簽擋下，接在迄日之後能送簽', async (kind) => {
    await newCase(operator, kind, { end: '2027-06-30' });
    const overlapping = await newCase(broker, kind, { state: 'draft', start: '2027-06-30', end: '2028-06-30' });
    await expect(setState(broker, overlapping, 'signing')).rejects.toThrow(/已經有同一種委託或包租/);
    const next = await newCase(broker, kind, { state: 'draft', start: '2027-07-01', end: '2028-06-30' });
    await expect(setState(broker, next, 'signing')).resolves.toBeTruthy();
  });

  it('代租與代管是兩種業務，能分給兩家。結束的案件不佔期間', async () => {
    await newCase(operator, 'management');
    await expect(newCase(broker, 'letting_mandate')).resolves.toBeTruthy();
    const old = await newCase(operator, 'master_lease');
    await setState(operator, old, 'closed');
    await expect(newCase(operator, 'master_lease')).resolves.toBeTruthy();
  });

  it('送簽前先問：只回布林，別人的案件編號一律回 true', async () => {
    await newCase(operator, 'letting_mandate');
    const mine = await newCase(broker, 'letting_mandate', { state: 'draft' });
    const ask = (orgId: string, caseId: string) =>
      inOrg(orgId, (tx) => tx.query<{ ok: boolean }>(`SELECT registry.case_term_available($1, '2027-02-01', '2027-03-01') AS ok`, [caseId])).then((r) => r.rows[0]!.ok);
    expect(await ask(broker, mine)).toBe(false);
    expect(await ask(owner, mine)).toBe(true);
    expect(await ask(owner, newUlid())).toBe(true);
  });
});

describe('前提案件是否生效', () => {
  const prerequisites = (orgId: string, caseId: string, today = TODAY) =>
    inOrg(orgId, (tx) => tx.query('SELECT kind, effective FROM registry.case_prerequisites($1, $2)', [caseId, today])).then((r) => r.rows);

  it('轉租：包租生效中而且還沒過迄日才算生效', async () => {
    const master = await newCase(operator, 'master_lease', { end: TODAY });
    const sub = await newCase(operator, 'sublease', { state: 'draft' });
    await inOrg(operator, (tx) => tx.query(LINK_CASE_SQL, [sub, 'sublet_under', master]));
    expect(await prerequisites(operator, sub)).toEqual([{ kind: 'sublet_under', effective: true }]);
    expect(await prerequisites(operator, sub, '2027-03-16')).toEqual([{ kind: 'sublet_under', effective: false }]);
    await setState(operator, master, 'move_out');
    expect(await prerequisites(operator, sub)).toEqual([{ kind: 'sublet_under', effective: false }]);
  });

  it('仲介成交：平台把別的組織的經紀業者帶入，主辦組織只讀得到生效與否', async () => {
    const letting = await newCase(broker, 'letting_mandate');
    const lease = await newCase(owner, 'lease', { state: 'draft' });
    const linked = await inOrg(owner, (tx) => tx.query<{ ok: boolean }>('SELECT registry.link_brokering_case($1, $2) AS ok', [lease, TODAY]));
    expect(linked.rows).toEqual([{ ok: true }]);
    expect(await prerequisites(owner, lease)).toEqual([{ kind: 'brokered_under', effective: true }]);
    // 前提案件的內容讀不到
    expect((await inOrg(owner, (tx) => tx.query('SELECT 1 FROM org.cases WHERE id = $1', [letting]))).rows).toEqual([]);
    await setState(broker, letting, 'terminated');
    expect(await prerequisites(owner, lease)).toEqual([{ kind: 'brokered_under', effective: false }]);
    // 別的組織問這件案件：和不存在的案件相同
    expect(await prerequisites(operator, lease)).toEqual([]);
  });

  it('沒有生效的委託租賃，或案件不是自己的草稿：不帶入', async () => {
    const lease = await newCase(owner, 'lease', { state: 'draft' });
    const link = (orgId: string) => inOrg(orgId, (tx) => tx.query<{ ok: boolean }>('SELECT registry.link_brokering_case($1, $2) AS ok', [lease, TODAY])).then((r) => r.rows[0]!.ok);
    expect(await link(owner)).toBe(false);
    await newCase(broker, 'letting_mandate');
    expect(await link(operator)).toBe(false);
    expect(await link(owner)).toBe(true);
  });
});

describe('刊登資格的事實', () => {
  it('別的組織的案件只有種類、狀態與迄日，沒有編號。沒有這個單位的組織讀不到', async () => {
    await newCase(operator, 'master_lease', { state: 'signing' });
    await newCase(broker, 'letting_mandate', { state: 'draft' });
    const facts = (orgId: string) => inOrg(orgId, (tx) => tx.query(`SELECT case_id, case_kind, state, own FROM registry.unit_case_facts($1)`, [unitId])).then((r) => r.rows);
    expect(await facts(owner)).toEqual([{ case_id: null, case_kind: 'master_lease', state: 'signing', own: false }]);
    expect(await facts(operator)).toMatchObject([{ case_kind: 'master_lease', own: true }]);
    const stranger = newUlid();
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '外人', 'practice')`, [stranger]));
    expect(await facts(stranger)).toEqual([]);
  });
});

describe('自動下架（跨組織）', () => {
  async function publish(orgId: string, sourceCaseId: string | null = null): Promise<string> {
    const id = newUlid();
    await inOrg(orgId, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1', [unitId]);
      await tx.query(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label, status, published_at, source_case_id)
         VALUES ($1, $2, $3, $4, '刊登', 10000, 20000, '臺北市', '大安區', '某路', '套房', '刊登者', 'published', now(), $5)`,
        [id, orgId, rows[0]!.id, unitId, sourceCaseId],
      );
    });
    return id;
  }
  const listing = (orgId: string, id: string) =>
    inOrg(orgId, (tx) => tx.query<{ status: string; unlisted_reason: string | null }>('SELECT status, unlisted_reason FROM org.listings WHERE id = $1', [id])).then((r) => r.rows[0]);

  it('同一個租賃單位跨組織同時只有一筆刊登中', async () => {
    await publish(owner);
    await expect(publish(broker, await newCase(broker, 'letting_mandate'))).rejects.toMatchObject({ code: '23505' });
  });

  it('屋主的刊登遇到業者的包租案件送簽：下架，前台讀不到', async () => {
    const id = await publish(owner);
    const master = await newCase(operator, 'master_lease', { state: 'draft' });
    expect(await listing(owner, id)).toMatchObject({ status: 'published' });
    await setState(operator, master, 'signing');
    expect(await listing(owner, id)).toEqual({ status: 'unlisted', unlisted_reason: 'case_signing' });
    expect((await withTx({ kind: 'control' }, (tx) => tx.query('SELECT 1 FROM control.published_listings WHERE listing_id = $1', [id]))).rows).toEqual([]);
  });

  it.each([
    ['master_lease', 'move_out'],
    ['letting_mandate', 'terminated'],
    ['letting_mandate', 'expired'],
  ])('%s 變成 %s：業者憑它的刊登在同一個交易下架', async (kind, state) => {
    const source = await newCase(operator, kind);
    const id = await publish(operator, source);
    await setState(operator, source, state);
    expect(await listing(operator, id)).toEqual({ status: 'unlisted', unlisted_reason: 'case_ended' });
  });

  it('同一家包租業者續約送簽，自己的刊登不下架。轉租案件送簽才下架', async () => {
    const id = await publish(operator, await newCase(operator, 'master_lease', { end: '2027-06-30' }));
    await setState(operator, await newCase(operator, 'master_lease', { state: 'draft', start: '2027-07-01', end: '2028-06-30' }), 'signing');
    expect(await listing(operator, id)).toMatchObject({ status: 'published' });
    await setState(operator, await newCase(operator, 'sublease', { state: 'draft' }), 'signing');
    expect(await listing(operator, id)).toEqual({ status: 'unlisted', unlisted_reason: 'case_signing' });
  });

  it('包租期滿的隔天由計時器下架，當天不下架', async () => {
    const source = await newCase(operator, 'master_lease', { end: TODAY });
    const id = await publish(operator, source);
    const sweep = (at: string) => inOrg(operator, (tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, $2)', [source, at]));
    await sweep(`${TODAY}T20:00:00+08:00`);
    expect(await listing(operator, id)).toMatchObject({ status: 'published' });
    await sweep('2027-03-16T00:00:00+08:00');
    expect(await listing(operator, id)).toMatchObject({ status: 'unlisted', unlisted_reason: 'case_ended' });
  });
});
