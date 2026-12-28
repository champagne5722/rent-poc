import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { caseModel, CASE_STATES } from '../case-model';
import { LINK_CASE_SQL } from '../case-store/link-sql';
import { pgliteDriver } from './drivers';
import { asRole, asSeed, createTestDb, MIGRATIONS_DIR, type TestDb } from './test-harness';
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
    db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '屋主'), ($2, '業者'), ($3, '經紀')`, [owner, operator, broker]),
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

async function newCase(orgId: string, kind: string, o: { state?: string; start?: string | null; end?: string | null; businessType?: string; unit?: string } = {}): Promise<string> {
  const id = newUlid();
  await inOrg(orgId, (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id, term_start, term_end) VALUES ($1, $2, $3, $4, $5, '案件', $6, $7, $8)`,
      [id, orgId, kind, o.state ?? 'active', kind === 'lease' ? (o.businessType ?? 'self_managed') : null, o.unit ?? unitId, o.start === undefined ? '2027-01-01' : o.start, o.end === undefined ? '2027-12-31' : o.end],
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

describe('租約與包租的期間不得並存（#855 丁段，ADR-0013 決議 10 修訂）', () => {
  it('屋主自管的租約在包租期間送簽擋下，包租在租約期間送簽也擋下', async () => {
    await newCase(operator, 'master_lease', { start: '2027-01-01', end: '2027-12-31' });
    const lease = await newCase(owner, 'lease', { state: 'draft', start: '2027-06-01', end: '2028-05-31', businessType: 'self_managed' });
    await expect(setState(owner, lease, 'signing')).rejects.toThrow(/租約與包租的期間不得並存/);

    const other = await newCase(owner, 'lease', { state: 'active', start: '2030-01-01', end: '2030-12-31' });
    expect(other).toBeTruthy();
    const master = await newCase(broker, 'master_lease', { state: 'draft', start: '2030-06-01', end: '2031-05-31' });
    await expect(setState(broker, master, 'signing')).rejects.toThrow(/租約與包租的期間不得並存/);
  });

  it('資料庫的錯誤碼是 23P01，約束名稱是 case_terms_lease_master_overlap', async () => {
    await newCase(operator, 'master_lease');
    const lease = await newCase(owner, 'lease', { state: 'draft' });
    await expect(setState(owner, lease, 'signing')).rejects.toMatchObject({ code: '23P01', constraint: 'case_terms_lease_master_overlap' });
  });

  it('期間錯開就能送簽：租約接在包租迄日之後，沒有迄日的租約視為沒有終點', async () => {
    await newCase(operator, 'master_lease', { end: '2027-06-30' });
    const after = await newCase(owner, 'lease', { state: 'draft', start: '2027-07-01', end: '2028-06-30' });
    await expect(setState(owner, after, 'signing')).resolves.toBeTruthy();
    const open = await newCase(broker, 'lease', { state: 'draft', start: '2027-03-01', end: null });
    await expect(setState(broker, open, 'signing')).rejects.toThrow(/不得並存/);
  });

  it('草稿與結束的案件不佔期間；轉租不受影響', async () => {
    const draftMaster = await newCase(operator, 'master_lease', { state: 'draft' });
    await expect(newCase(owner, 'lease')).resolves.toBeTruthy();
    // 租約已經生效，包租送簽被擋下
    await expect(setState(operator, draftMaster, 'signing')).rejects.toThrow(/不得並存/);
    // 結束的租約不佔期間
    const closed = await newCase(owner, 'lease', { state: 'closed' });
    expect(closed).toBeTruthy();
    await expect(newCase(broker, 'sublease')).resolves.toBeTruthy();
  });

  it('已經佔著期間的列，只改狀態時不重新檢查：簽完是法律事實', async () => {
    await newCase(operator, 'master_lease');
    const lease = await newCase(owner, 'lease', { state: 'draft', start: '2028-02-01', end: '2028-12-31' });
    await setState(owner, lease, 'signing');
    await expect(setState(owner, lease, 'active')).resolves.toBeTruthy();
  });

  it('送簽前先問：租賃問包租，只回布林', async () => {
    await newCase(operator, 'master_lease');
    const mine = await newCase(owner, 'lease', { state: 'draft' });
    const ask = (orgId: string, caseId: string, a: string, b: string) =>
      inOrg(orgId, (tx) => tx.query<{ ok: boolean }>(`SELECT registry.case_term_available($1, $2, $3) AS ok`, [caseId, a, b])).then((r) => r.rows[0]!.ok);
    expect(await ask(owner, mine, '2027-02-01', '2027-03-01')).toBe(false);
    expect(await ask(owner, mine, '2028-02-01', '2028-03-01')).toBe(true);
    expect(await ask(broker, mine, '2027-02-01', '2027-03-01')).toBe(true);
  });
});

describe('租約與轉租的期間不得重疊（#1605）', () => {
  const overlapOf = (orgId: string, caseId: string, start: string, end: string | null) =>
    inOrg(orgId, (tx) => tx.query<{ o: unknown }>('SELECT registry.case_term_overlap($1, $2, $3) AS o', [caseId, start, end])).then((r) => r.rows[0]!.o);
  /** 直接寫發起或取消退租的事件，和 dispatch 相同的順序：先改狀態，再寫事件。 */
  const moveOut = async (orgId: string, caseId: string, type: 'move_out_started' | 'move_out_cancelled', payload: object = {}) => {
    const [from, to] = type === 'move_out_started' ? ['active', 'move_out'] : ['move_out', 'active'];
    await inOrg(orgId, async (tx) => {
      await tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, to]);
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())`, [newUlid(), orgId, caseId, type, from, to, JSON.stringify(payload)]);
    });
  };
  const early = (terminationDate: string) => ({ endReason: 'early_termination', terminationDate });
  const mirror = (caseId: string) =>
    asRole(db, 'app_owner', () => db.query<{ terminated_on: string | null; handed_back_on: string | null }>('SELECT terminated_on::text, handed_back_on::text FROM registry.case_terms WHERE case_id = $1', [caseId])).then((r) => r.rows[0]);

  it.each(['lease', 'sublease'])('%s：別的組織佔著同一個單位時也擋下，檢查與資料庫給同一段期間，不含對方的案件與組織', async (kind) => {
    await newCase(operator, kind, { start: '2027-01-01', end: '2027-12-31' });
    const mine = await newCase(broker, kind, { state: 'draft', start: '2027-06-01', end: '2028-05-31' });
    const detail = { case_kind: kind, rule: 'same_unit', occupied_by: 'whole_unit', unit_label: null, start: '2027-06-01', end: '2027-12-31' };
    expect(await overlapOf(broker, mine, '2027-06-01', '2028-05-31')).toEqual(detail);
    const error = await setState(broker, mine, 'signing').then(
      () => null,
      (e: { code: string; constraint: string; detail: string }) => e,
    );
    expect(error).toMatchObject({ code: '23P01', constraint: `case_terms_${kind}_same_unit_overlap` });
    expect(JSON.parse(error!.detail)).toEqual(detail);
    // 不是自己的案件：和沒有重疊相同
    expect(await overlapOf(owner, mine, '2027-06-01', '2028-05-31')).toBeNull();
  });

  it.each([
    ['management', 'management', 'same_kind'],
    ['master_lease', 'lease', 'lease_master'],
    ['lease', 'master_lease', 'lease_master'],
  ])('%s 佔著、%s 送簽：說明用不到期間與單位，檢查與資料庫都不回傳對方的', async (other, kind, rule) => {
    await newCase(operator, other);
    const mine = await newCase(broker, kind, { state: 'draft', start: '2027-06-01', end: '2028-05-31' });
    const detail = { case_kind: kind, rule };
    expect(await overlapOf(broker, mine, '2027-06-01', '2028-05-31')).toEqual(detail);
    const error = await setState(broker, mine, 'signing').then(() => null, (e: { detail: string }) => e);
    expect(JSON.parse(error!.detail)).toEqual(detail);
  });

  it.each(['lease', 'sublease'])('%s：重複登錄的物件合併後，兩個整戶算同一個單位；合併前不算', async (kind) => {
    const [otherAnchor, otherWhole] = [newUlid(), newUlid()];
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO registry.anchors (id) VALUES ($1)`, [otherAnchor]);
      await db.query(`INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type) VALUES ($1, $2, '0000', 'whole')`, [otherWhole, otherAnchor]);
      await db.exec('ALTER TABLE org.properties DISABLE TRIGGER properties_a_origin_guard');
    });
    await inOrg(broker, (tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '重複登錄的物件', '地址')`, [newUlid(), broker, otherWhole]));
    await asRole(db, 'app_owner', () => db.exec('ALTER TABLE org.properties ENABLE TRIGGER properties_a_origin_guard'));
    await newCase(operator, kind);
    const mine = await newCase(broker, kind, { state: 'draft', unit: otherWhole });
    expect(await overlapOf(broker, mine, '2027-06-01', '2027-12-31')).toBeNull();

    await asRole(db, 'app_owner', () =>
      db.query(`UPDATE registry.anchors SET status = 'merged', merged_into_id = (SELECT u.anchor_id FROM registry.rental_units u WHERE u.id = $2) WHERE id = $1`, [otherAnchor, unitId]),
    );
    expect(await overlapOf(broker, mine, '2027-06-01', '2027-12-31')).toMatchObject({ rule: 'same_unit', occupied_by: 'whole_unit', start: '2027-06-01', end: '2027-12-31' });
    await expect(setState(broker, mine, 'signing')).rejects.toMatchObject({ code: '23P01', constraint: `case_terms_${kind}_same_unit_overlap` });
  });

  it('兩邊都沒有迄日：重疊的那一段沒有終點', async () => {
    await newCase(operator, 'lease', { end: null });
    const mine = await newCase(owner, 'lease', { state: 'draft' });
    expect(await overlapOf(owner, mine, '2027-06-01', null)).toMatchObject({ start: '2027-06-01', end: null });
  });

  it('起日晚於迄日的期間是空的，不出現日期範圍的錯誤', async () => {
    await newCase(operator, 'lease');
    const mine = await newCase(owner, 'lease', { state: 'draft' });
    expect(await overlapOf(owner, mine, '2027-06-02', '2027-06-01')).toBeNull();
  });

  it('包租提前終止：隔天起租約與包租都能送簽，取消退租時延後的那一段被佔走就擋下', async () => {
    const master = await newCase(operator, 'master_lease');
    await moveOut(operator, master, 'move_out_started', early('2027-06-30'));
    const lease = await newCase(owner, 'lease', { state: 'draft', start: '2027-07-01', end: '2027-09-30' });
    await setState(owner, lease, 'signing');
    await expect(newCase(broker, 'master_lease', { start: '2027-10-01', end: '2028-09-30' })).resolves.toBeTruthy();
    await expect(moveOut(operator, master, 'move_out_cancelled')).rejects.toMatchObject({ code: '23P01' });
    expect(await mirror(master)).toEqual({ terminated_on: '2027-06-30', handed_back_on: null });
  });

  it('終止日早於起租日：不佔期間，不出現系統錯誤，取消退租照常檢查整段', async () => {
    const lease = await newCase(owner, 'lease', { start: '2027-06-01', end: '2027-12-31' });
    await moveOut(owner, lease, 'move_out_started', early('2027-05-01'));
    const next = await newCase(owner, 'lease', { state: 'draft', start: '2027-06-01', end: '2027-06-30' });
    await setState(owner, next, 'signing');
    await expect(moveOut(owner, lease, 'move_out_cancelled')).rejects.toMatchObject({ detail: expect.stringContaining('"end": "2027-06-30"') });
  });

  it('既有的重疊一路改到結案都不擋', async () => {
    const first = await newCase(owner, 'lease', { state: 'signing' });
    await asRole(db, 'app_owner', () => db.query('ALTER TABLE registry.case_terms DISABLE TRIGGER case_terms_no_overlap'));
    await newCase(broker, 'lease');
    await asRole(db, 'app_owner', () => db.query('ALTER TABLE registry.case_terms ENABLE TRIGGER case_terms_no_overlap'));
    for (const state of ['active', 'move_out', 'settling', 'closed']) await expect(setState(owner, first, state), state).resolves.toBeTruthy();
  });

  it('終止日不是存在的日期（舊資料）：當作沒有終止日', async () => {
    const lease = await newCase(owner, 'lease');
    await moveOut(owner, lease, 'move_out_started', early('2027-02-30'));
    expect(await mirror(lease)).toEqual({ terminated_on: null, handed_back_on: null });
  });

  describe('部署時的補資料與既有重疊的筆數（migration 0515）', () => {
    const BACKFILL = readFileSync(path.join(MIGRATIONS_DIR, '0515_case_term_overlap_backfill.sql'), 'utf8');
    /** 執行補資料，回傳印出的 NOTICE。 */
    const backfill = async () => {
      const notices: string[] = [];
      await asRole(db, 'app_owner', () => db.exec(BACKFILL, { onNotice: (n) => void notices.push(n.message ?? '') }));
      return notices;
    };
    const withoutTrigger = async (table: string, trigger: string, fn: () => Promise<unknown>) => {
      await asRole(db, 'app_owner', () => db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`));
      await fn();
      await asRole(db, 'app_owner', () => db.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`));
    };

    it('沒有重疊：印出 0 筆', async () => {
      await newCase(owner, 'lease');
      expect(await backfill()).toEqual(['案件期間的鏡像補了終止日或點交完成日 0 筆', '既有的期間重疊共 0 筆，沒有改動']);
    });

    it('補上上線前的終止日，取消過的不補；重跑不再補', async () => {
      const ended = await newCase(owner, 'lease', { end: '2027-12-31' });
      const cancelled = await newCase(owner, 'lease', { start: '2028-01-01', end: '2028-12-31' });
      await withoutTrigger('org.case_events', 'case_events_mirror_termination', async () => {
        await moveOut(owner, ended, 'move_out_started', early('2027-06-30'));
        await moveOut(owner, cancelled, 'move_out_started', early('2028-06-30'));
        await moveOut(owner, cancelled, 'move_out_cancelled');
      });
      expect((await backfill())[0]).toBe('案件期間的鏡像補了終止日或點交完成日 1 筆');
      expect([await mirror(ended), await mirror(cancelled)]).toEqual([{ terminated_on: '2027-06-30', handed_back_on: null }, { terminated_on: null, handed_back_on: null }]);
      expect((await backfill())[0]).toBe('案件期間的鏡像補了終止日或點交完成日 0 筆');
    });

    it('既有的重疊：紀錄只印每一類的筆數與總筆數，不印案件編號與期間；哪幾件由資料庫函式查；案件原樣留著', async () => {
      const lease = await newCase(operator, 'lease', { start: '2027-01-01', end: '2027-12-31' });
      const sublease = await newCase(operator, 'sublease', { start: '2027-01-01', end: '2027-12-31' });
      const others: string[] = [];
      await withoutTrigger('registry.case_terms', 'case_terms_no_overlap', async () => {
        others.push(await newCase(broker, 'lease', { start: '2027-06-01', end: '2027-08-31' }));
        others.push(await newCase(broker, 'lease', { start: '2027-10-01', end: '2028-05-31' }));
        others.push(await newCase(broker, 'sublease', { start: '2027-12-31', end: '2028-05-31' }));
      });
      const all = () => asRole(db, 'app_owner', () => db.query('SELECT * FROM registry.case_terms ORDER BY case_id')).then((r) => r.rows);
      const before = await all();
      const notices = (await backfill()).slice(1);
      expect([...notices].sort()).toEqual(['既有的期間重疊共 3 筆，沒有改動', '既有的期間重疊：租賃與租賃 2 筆', '既有的期間重疊：轉租與轉租 1 筆'].sort());
      expect(notices.at(-1)).toBe('既有的期間重疊共 3 筆，沒有改動');
      expect(await all()).toEqual(before);

      const listed = await asRole(db, 'app_owner', () => db.query('SELECT case_a, case_b, kinds, overlap_start::text AS s, overlap_end::text AS e FROM registry.existing_term_overlaps()'));
      const pair = (x: string, y: string) => { const [case_a, case_b] = [x, y].sort(); return { case_a, case_b }; };
      expect(listed.rows).toEqual([
        { ...pair(lease, others[0]!), kinds: '租賃與租賃', s: '2027-06-01', e: '2027-08-31' },
        { ...pair(lease, others[1]!), kinds: '租賃與租賃', s: '2027-10-01', e: '2027-12-31' },
        { ...pair(sublease, others[2]!), kinds: '轉租與轉租', s: '2027-12-31', e: '2027-12-31' },
      ]);
    });
  });

  it('部署時印出還沒歸還的件數（migration 0550）：包租與租賃分開，只有筆數；涵蓋多個單位的包租算一件；重跑不改資料', async () => {
    const past = { start: '2020-01-01', end: '2020-12-31' };
    const other = newUlid();
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type) SELECT $1, anchor_id, '0001', 'sublet' FROM registry.rental_units WHERE id = $2`, [other, unitId]));
    const master = await newCase(operator, 'master_lease', { ...past, state: 'draft' });
    await inOrg(operator, (tx) => tx.query('INSERT INTO org.case_targets (id, org_id, case_id, asset_id, rental_unit_id) VALUES ($1, $2, $3, $4, $4)', [newUlid(), operator, master, other]));
    await setState(operator, master, 'active');
    await newCase(broker, 'master_lease', { start: '2019-01-01', end: '2019-12-31', state: 'closed' });
    await newCase(owner, 'lease', { start: '2018-01-01', end: '2018-12-31' });
    const all = () => asRole(db, 'app_owner', () => db.query('SELECT * FROM registry.case_terms ORDER BY case_id, rental_unit_id')).then((r) => r.rows);
    const before = await all();
    const notices: string[] = [];
    const sql = readFileSync(path.join(MIGRATIONS_DIR, '0550_master_lease_holdover_overlap.sql'), 'utf8');
    await asRole(db, 'app_owner', () => db.exec(sql, { onNotice: (n) => void notices.push(n.message ?? '') }));
    expect(notices).toEqual([
      '已到期或終止、還沒點交歸還的包租案件 1 件，歸還或結束之前，同一個單位不能租給別人，也不能包租給別家業者',
      '已到期或終止、還沒點交歸還的租賃案件 1 件，歸還或結束之前，同一個單位不能包租給業者',
    ]);
    expect(await all()).toEqual(before);
  });
});

describe('前提案件是否生效', () => {
  // 日期是固定的（TODAY 在未來），網站的身分只收資料庫的今天（#856），所以這組測試用種子的身分問
  const prerequisites = (orgId: string, caseId: string, today = TODAY) =>
    asSeed(db, () => inOrg(orgId, (tx) => tx.query('SELECT kind, effective FROM registry.case_prerequisites($1, $2)', [caseId, today]))).then((r) => r.rows);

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
    const linked = await asSeed(db, () => inOrg(owner, (tx) => tx.query<{ ok: boolean }>('SELECT registry.link_brokering_case($1, $2) AS ok', [lease, TODAY])));
    expect(linked.rows).toEqual([{ ok: true }]);
    expect(await prerequisites(owner, lease)).toEqual([{ kind: 'brokered_under', effective: true }]);
    // 前提案件的內容讀不到
    expect((await inOrg(owner, (tx) => tx.query('SELECT 1 FROM org.cases WHERE id = $1', [letting]))).rows).toEqual([]);
    await setState(broker, letting, 'terminated');
    expect(await prerequisites(owner, lease)).toEqual([{ kind: 'brokered_under', effective: false }]);
    // 別的組織問這件案件：和不存在的案件相同
    expect(await prerequisites(operator, lease)).toEqual([]);
  });

  it('別組織主辦的案件：出租人與委託人讀得到前提是否生效，只有種類與布林（#484）', async () => {
    const mandate = await newCase(operator, 'management');
    const lease = await newCase(operator, 'lease', { state: 'draft', businessType: 'managed' });
    await inOrg(operator, (tx) => tx.query(LINK_CASE_SQL, [lease, 'managed_under', mandate]));
    const as = (partyId: string) =>
      asSeed(db, () => withTx({ kind: 'org', orgId: owner, partyId }, (tx) => tx.query('SELECT * FROM registry.case_prerequisites($1, $2)', [lease, TODAY]))).then((r) => r.rows);
    const join = async (relation: string) => {
      const partyId = newUlid();
      await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '成員')`, [partyId, `${partyId.toLowerCase()}@example.com`]));
      await inOrg(operator, (tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), operator, lease, partyId, relation]));
      return partyId;
    };
    const lessor = await join('lessor');
    const lessee = await join('lessee');
    expect(await as(lessor)).toEqual([{ kind: 'managed_under', effective: true }]);
    await setState(operator, mandate, 'terminated');
    expect(await as(lessor)).toEqual([{ kind: 'managed_under', effective: false }]);
    // 承租人、同一個組織裡不是成員的人、別的組織：和不存在的案件相同
    expect(await as(lessee)).toEqual([]);
    expect(await as(newUlid())).toEqual([]);
    expect(await prerequisites(broker, lease)).toEqual([]);
    expect(await prerequisites(broker, newUlid())).toEqual([]);
  });

  it('轉租案件的屋主讀不到包租案件的前提（P0-09 AC5，#484）', async () => {
    const master = await newCase(operator, 'master_lease');
    const sub = await newCase(operator, 'sublease', { state: 'draft' });
    await inOrg(operator, (tx) => tx.query(LINK_CASE_SQL, [sub, 'sublet_under', master]));
    const partyId = newUlid();
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '屋主')`, [partyId, `${partyId.toLowerCase()}@example.com`]));
    await inOrg(operator, (tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [newUlid(), operator, sub, partyId]));
    const rows = await asSeed(db, () => withTx({ kind: 'org', orgId: owner, partyId }, (tx) => tx.query('SELECT * FROM registry.case_prerequisites($1, $2)', [sub, TODAY])));
    expect(rows.rows).toEqual([]);
  });

  it('沒有生效的委託租賃，或案件不是自己的草稿：不帶入', async () => {
    const lease = await newCase(owner, 'lease', { state: 'draft' });
    const link = (orgId: string) => asSeed(db, () => inOrg(orgId, (tx) => tx.query<{ ok: boolean }>('SELECT registry.link_brokering_case($1, $2) AS ok', [lease, TODAY]))).then((r) => r.rows[0]!.ok);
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
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '外人')`, [stranger]));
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
    // 這個測試要撥時間（案件迄日是固定的 2027 年），資料庫只對種子的身分收過去與未來的時間（#856）
    const sweep = (at: string) => asSeed(db, () => inOrg(operator, (tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, $2)', [source, at])));
    await sweep(`${TODAY}T20:00:00+08:00`);
    expect(await listing(operator, id)).toMatchObject({ status: 'published' });
    await sweep('2027-03-16T00:00:00+08:00');
    expect(await listing(operator, id)).toMatchObject({ status: 'unlisted', unlisted_reason: 'case_ended' });
  });
});
