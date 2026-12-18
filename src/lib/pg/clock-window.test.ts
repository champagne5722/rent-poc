import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { setSeedClock } from './seed-clock';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// #856：網站的請求不得寫入過去或未來的時間，只有種子能寫回溯的時間（migration 0001 的 demo_seeder 與 control.clock_ok）。
// 簽署、申請失效與刊登的時間有法律效果，所以三件事都要有測試：
// 1. 網站的身分（app_rw）傳過去或未來的時間一律被擋，種子的身分（session_user 是 demo_seeder）不受限。
// 2. 種子的身分判斷不能被網站偽造：SET ROLE、SET LOCAL 與 set_config 都改不了。
// 3. 之後新增的函式漏了這個檢查，系統目錄檢查會失敗。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const HOUR = 3_600_000;
const ownerOrg = newUlid();
const practiceOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();
const kit = createRequestKit(() => ({ db, withTx, ownerOrg, practiceOrg, ownerParty, practiceParty, entityId }));

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
});

/** 把連線換成種子的身分。session_user 是 demo_seeder，權限與 app_rw 相同。 */
const becomeSeed = () => db.exec('SET SESSION AUTHORIZATION demo_seeder');
const ago = (ms: number) => new Date(Date.now() - ms);
const sqlOk = (sql: string, params: unknown[] = []) => db.query<{ ok: boolean }>(sql, params).then((r) => r.rows[0].ok);

describe('control.clock_ok：網站只收資料庫時間前後 5 分鐘內的值', () => {
  it('網站的身分（app_rw）：現在、前後 4 分鐘通過；超過 5 分鐘的過去與未來被擋；空值不通過', async () => {
    expect(await sqlOk('SELECT control.clock_ok(now()) AS ok')).toBe(true);
    expect(await sqlOk(`SELECT control.clock_ok(now() - interval '4 minutes') AS ok`)).toBe(true);
    expect(await sqlOk(`SELECT control.clock_ok(now() + interval '4 minutes') AS ok`)).toBe(true);
    expect(await sqlOk(`SELECT control.clock_ok(now() - interval '6 minutes') AS ok`)).toBe(false);
    expect(await sqlOk(`SELECT control.clock_ok(now() + interval '6 minutes') AS ok`)).toBe(false);
    expect(await sqlOk(`SELECT control.clock_ok(now() - interval '40 days') AS ok`)).toBe(false);
    expect(await sqlOk('SELECT control.clock_ok(NULL) AS ok')).toBe(false);
  });

  it('種子的身分（session_user 是 demo_seeder）：過去與未來都通過，空值仍不通過', async () => {
    await becomeSeed();
    expect(await sqlOk(`SELECT control.clock_ok(now() - interval '40 days') AS ok`)).toBe(true);
    expect(await sqlOk(`SELECT control.clock_ok(now() + interval '40 days') AS ok`)).toBe(true);
    expect(await sqlOk('SELECT control.clock_ok(NULL) AS ok')).toBe(false);
  });

  it('網站的身分不能把自己變成種子：SET ROLE demo_seeder 之後 session_user 還是原本的登入身分，檢查仍然擋下', async () => {
    const raw = await testDb.raw();
    await raw.exec('SET ROLE demo_seeder');
    const { rows } = await raw.query<{ cur: string; sess: string; ok: boolean }>(
      `SELECT current_user AS cur, session_user AS sess, control.clock_ok(now() - interval '40 days') AS ok`,
    );
    expect(rows[0].cur).toBe('demo_seeder');
    expect(rows[0].sess).not.toBe('demo_seeder');
    expect(rows[0].ok).toBe(false);
  });

  it('demo_seeder 沒有多餘的權力，app_rw 不是它的成員，所以網站的連線不可能改用它', async () => {
    const { rows } = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolcanlogin: boolean }>(
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'demo_seeder'`,
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false }]);
    expect(await sqlOk(`SELECT pg_has_role('demo_seeder', 'app_rw', 'member') AS ok`)).toBe(true);
    expect(await sqlOk(`SELECT pg_has_role('app_rw', 'demo_seeder', 'member') AS ok`)).toBe(false);
  });
});

describe('收 p_now 的資料庫函式：網站傳過去的時間被擋，種子的身分放行', () => {
  const OUT_OF_WINDOW = /p_now 必須在資料庫時間前後 5 分鐘內/;

  it('公開的申請連結檢視（mandate_request_link_view）：app_rw 傳一小時前被擋，傳現在通過，種子傳 40 天前通過', async () => {
    const hash = 'a'.repeat(64);
    await expect(db.query('SELECT * FROM registry.mandate_request_link_view($1, $2)', [hash, ago(HOUR)])).rejects.toThrow(OUT_OF_WINDOW);
    await expect(db.query('SELECT * FROM registry.mandate_request_link_view($1, $2)', [hash, new Date(Date.now() + HOUR)])).rejects.toThrow(OUT_OF_WINDOW);
    await expect(db.query('SELECT * FROM registry.mandate_request_link_view($1, $2)', [hash, new Date()])).resolves.toBeTruthy();
    await becomeSeed();
    await expect(db.query('SELECT * FROM registry.mandate_request_link_view($1, $2)', [hash, ago(40 * 24 * HOUR)])).resolves.toBeTruthy();
  });

  it('原本只擋未來的函式（拒絕申請）現在也擋過去：不能靠過去的時間讓已失效的申請復活', async () => {
    await kit.seedBase();
    const unit = await kit.seedUnit({ established: true, ownerHolds: true });
    const requestId = await kit.seedRequest('pending_practice', [unit.unitId]);
    await kit.owner(async () => {
      const userId = newUlid();
      await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, practiceParty]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), practiceOrg, userId]);
    });
    const decline = (at: Date) =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, (tx) => tx.query('SELECT * FROM registry.decline_mandate_request($1, $2, $3)', [requestId, newUlid(), at]));
    await expect(decline(ago(HOUR))).rejects.toThrow(OUT_OF_WINDOW);
    await expect(decline(new Date(Date.now() + HOUR))).rejects.toThrow(OUT_OF_WINDOW);
    // 時間合格時照常處理。這份申請的連結已過期，所以結果是不能拒絕，重點是沒有被時間的規則擋下
    const { rows } = await decline(new Date());
    expect(rows[0]).toMatchObject({ outcome: 'not_pending' });
  });

  it('原本沒有時間檢查的函式（建立申請、送出申請、讀取列表），時間不合格時先被擋，不必有權限', async () => {
    const hash = 'b'.repeat(64);
    const calls: Array<[string, unknown[]]> = [
      ['SELECT * FROM registry.create_mandate_request($1, $2, $3, $4, $5)', [newUlid(), 'management', hash, null, ago(40 * 24 * HOUR)]],
      ['SELECT * FROM registry.submit_mandate_request($1, $2, $3, $4)', [newUlid(), [newUlid()], newUlid(), ago(40 * 24 * HOUR)]],
      ['SELECT * FROM registry.mandate_requests_for_practice($1, $2)', [newUlid(), new Date(Date.now() + 40 * 24 * HOUR)]],
      ['SELECT * FROM registry.mandate_requests_for_owner($1, $2)', [newUlid(), ago(40 * 24 * HOUR)]],
      ['SELECT * FROM registry.owner_request_progress($1, $2)', [newUlid(), ago(40 * 24 * HOUR)]],
    ];
    for (const [sql, params] of calls) {
      await expect(db.query(sql, params), sql).rejects.toThrow(OUT_OF_WINDOW);
    }
  });

  it('刊登的詢問（org.submit_listing_inquiry）：p_now 不帶時用資料庫時間，帶過去的時間被擋，種子的身分放行並以它為收件時間', async () => {
    const args = [newUlid(), newUlid(), '王小明', '0912345678', 'ask@example.com', null, null, 'v1'];
    // 刊登不存在時回零列，但時間的檢查在最前面
    await expect(db.query('SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8, $9)', [...args, ago(40 * 24 * HOUR)])).rejects.toThrow(OUT_OF_WINDOW);
    await expect(db.query('SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8)', args)).resolves.toBeTruthy();
    await becomeSeed();
    const past = ago(40 * 24 * HOUR);
    await expect(db.query('SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8, $9)', [...args, past])).resolves.toBeTruthy();
    // 稽核鏈有一筆示範資料寫入：帶入的時間是 40 天前，實際寫入的時間是現在
    await db.exec('SET SESSION AUTHORIZATION postgres');
    await db.exec('SET ROLE audit_owner');
    const { rows } = await db.query<{ payload: { kind: string; injected_at: string; written_at: string } }>(`SELECT payload FROM audit.events WHERE action = 'demo_seed.write'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.kind).toBe('org.submit_listing_inquiry');
    expect(new Date(rows[0].payload.injected_at).getTime()).toBe(past.getTime());
    expect(Math.abs(Date.now() - new Date(rows[0].payload.written_at).getTime())).toBeLessThan(5 * 60_000);
  });

  it('registry.create_titleholder（0325）：p_now 與資料庫時間差超過 5 分鐘被擋，檢查在權限判斷之前', async () => {
    await expect(
      db.query('SELECT * FROM registry.create_titleholder($1, $2, $3, $4, $5, $6, $7)', [newUlid(), 'natural_person', '王大明', null, null, 'self', ago(40 * 24 * HOUR)]),
    ).rejects.toThrow(OUT_OF_WINDOW);
  });
});

describe('系統目錄檢查：每個 app_rw 能執行而且收 p_now 或 p_at 的函式，本文都呼叫時間檢查', () => {
  // 例外要寫理由。新增函式時不得加進這張表，要補上 control.require_clock(p_now)
  const EXCEPTIONS: Record<string, string> = {
    'audit.record_anchor': '稽核錨定的排程用，只能在沒有組織脈絡的 control 交易呼叫。p_at 是錨定當下的時間，外部的時間戳服務可能晚到，不適用 5 分鐘',
    'audit.record_anchor_failure': '同上',
    'control.clock_ok': '時間檢查本身',
    'control.require_clock': '時間檢查本身',
    'control.require_clock_w': '時間檢查本身',
    'control.note_demo_write': '稽核本身',
  };

  it('沒有漏掉的函式', async () => {
    const { rows } = await db.query<{ fn: string; src: string; vol: string }>(
      `SELECT n.nspname || '.' || p.proname AS fn, p.prosrc AS src, p.provolatile AS vol
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('registry', 'org', 'control', 'audit', 'vault')
          AND has_function_privilege('app_rw', p.oid, 'EXECUTE')
          AND p.proargnames && ARRAY['p_now', 'p_at']`,
    );
    expect(rows.length).toBeGreaterThan(30);
    // 唯讀（STABLE）的函式檢查時間；會寫入（VOLATILE）的函式還要在稽核鏈記下示範資料寫入
    const checked = rows.filter((r) => !(r.fn in EXCEPTIONS));
    expect(checked.filter((r) => !/control\.(require_clock|require_clock_w|clock_ok)\(/.test(r.src)).map((r) => r.fn)).toEqual([]);
    expect(checked.filter((r) => r.vol === 'v' && !/control\.(require_clock_w|note_demo_write)\(/.test(r.src)).map((r) => r.fn)).toEqual([]);
    // 例外清單不得有已不存在的項目
    const names = new Set(rows.map((r) => r.fn));
    for (const fn of Object.keys(EXCEPTIONS)) expect(names.has(fn), `${fn} 已不存在，從例外清單移除`).toBe(true);
  });
});

describe('control.clock_now：沒有時間參數、讀取當下判定的函式用的「現在」', () => {
  const setAt = (at: Date) => db.query(`SELECT set_config('app.clock_at', $1, false)`, [at.toISOString()]);

  it('網站的身分：就算設了 app.clock_at 也一律回資料庫時間', async () => {
    await setAt(ago(40 * 24 * HOUR));
    const { rows } = await db.query<{ drift: number }>(`SELECT abs(extract(epoch FROM (control.clock_now() - now())))::float AS drift`);
    expect(rows[0].drift).toBeLessThan(1);
  });

  it('種子的身分：沒設 app.clock_at 時回資料庫時間，設了就回設的值', async () => {
    await becomeSeed();
    const before = await db.query<{ drift: number }>(`SELECT abs(extract(epoch FROM (control.clock_now() - now())))::float AS drift`);
    expect(before.rows[0].drift).toBeLessThan(1);
    const at = ago(10 * 24 * HOUR);
    await setAt(at);
    const { rows } = await db.query<{ t: Date }>('SELECT control.clock_now() AS t');
    expect(rows[0].t.toISOString()).toBe(at.toISOString());
  });

  it('申請接受後 30 天失效：網站看到已失效的申請，種子把時鐘撥回失效之前就看得到有效（業者讀得到申請帶來的物件）', async () => {
    await kit.seedBase();
    const unit = await kit.seedUnit({ established: true, ownerHolds: true });
    const requestId = await kit.seedRequest('accepted', [unit.unitId], { hoursSinceAccepted: 31 * 24 });
    await db.exec('RESET ROLE');
    await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, unit.unitId, requestId]);
    await db.exec('SET ROLE app_rw');
    const read = () => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => (await tx.query('SELECT id FROM org.properties')).rows.length);
    expect(await read()).toBe(0);

    await db.exec('RESET ROLE');
    await becomeSeed();
    const readAt = (at: Date | null) =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => {
        if (at) await setSeedClock(tx, at);
        return (await tx.query('SELECT id FROM org.properties')).rows.length;
      });
    // 種子沒撥時鐘：和網站一樣
    expect(await readAt(null)).toBe(0);
    // 接受之後第 10 天
    expect(await readAt(ago(21 * 24 * HOUR))).toBe(1);
    // 接受之後第 31 天以後
    expect(await readAt(ago(HOUR))).toBe(0);
  });
});
