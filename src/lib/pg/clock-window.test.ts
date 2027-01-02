import type { PGliteInterface } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setReviewDelivery } from '../contracts';
import { publishListing } from '../listings/repository';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { setSeedClock } from './seed-clock';
import { createTestDb, DEMO_SEEDER_SQL, type TestDb } from './test-harness';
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

describe('系統目錄檢查：每個 app_rw 能執行而且收時間或日期參數的函式，本文都做時間檢查', () => {
  // 例外要寫理由。新增函式時不得加進這張表，要補上 control.require_clock(p_now)（時間點）或 control.require_today(p_today)（日期）。
  // 判斷依據是參數的型別（date、timestamp、timestamptz），不是參數的名稱：名稱叫別的也一樣要列入。
  const EXCEPTIONS: Record<string, string> = {
    'audit.record_anchor': '稽核錨定的排程用，只能在沒有組織脈絡的 control 交易呼叫。p_at 是錨定當下的時間，外部的時間戳服務可能晚到，不適用 5 分鐘',
    'audit.record_anchor_failure': '稽核錨定失敗的紀錄，與 audit.record_anchor 同一個排程呼叫，p_at 是排程當下的時間',
    'control.clock_ok': '時間檢查本身',
    'control.require_clock': '時間檢查本身',
    'control.require_clock_w': '時間檢查本身',
    'control.require_today': '日期檢查本身',
    'control.require_today_w': '日期檢查本身',
    'control.require_provider_time': '服務商事件時間的檢查本身',
    'control.note_demo_write': '稽核本身',
    'control.inbox_insert': 'p_occurred_at 是簽署服務商的事件時間原值（重送時可能很早），在這裡不限制；事件進合約歷程與簽署人時，由 org.contract_events 等的觸發器套用服務商事件的界線',
    'org.case_party_name': 'p_at 是一筆既有紀錄自己的時間（例如點交確認的時間），不是系統時間；函式只讀，用它挑出當時有效的是哪一列成員（#1783）',
    'registry.case_term_available': '兩個日期是合約期間（使用者填的租期），不是系統的時間點；函式只讀，回傳期間有沒有重疊',
    'registry.case_term_conflict': '兩個日期是合約期間（使用者填的租期），不是系統的時間點；函式只讀，回傳期間和哪一種案件衝突（#1260）',
    'registry.case_term_overlap': '兩個日期是合約期間（使用者填的租期），不是系統的時間點；函式只讀，回傳重疊的那一段期間（#1605）',
    'registry.create_employment': 'p_started_on 是任職起日，營運事實由使用者申報（任職的事實日），不是系統時間；之後由營運者審核',
    'registry.end_employment': 'p_ended_on 是任職迄日，由使用者申報的營運事實，不是系統時間',
    'registry.decide_co_owner_consent': 'p_period_start、p_period_end 是共有人同意書上寫的授權期間，是文件內容，不是系統時間',
    'registry.end_co_owner_consent': 'p_requested_on 是當事人要求終止的日期（文件內容），不是系統時間',
    'registry.record_consent_check': 'p_valid_until 是查核結果的有效期限，由營運者依查到的文件填',
    'registry.record_practitioner_check': 'p_valid_until 是查核結果的有效期限，由營運者依查到的證書填',
    'registry.submit_practitioner': 'p_issued_on、p_valid_until 是證書上載明的核發日與有效期限，是文件內容',
    'registry.submit_ownership_transcript': 'p_acquired_at 是謄本上載明的取得日期，是文件內容，可以是很久以前',
    'registry.record_ownership_contact':
      'p_contacted_at 是營運者事後補登的聯絡時間（電話聯絡之後才記），不適用「現在前後 5 分鐘」（ADR-0115 的例外）。' +
      '界線在函式內：不得早於衝突個案建立，不得晚於資料庫時間 300 秒，下方有專門的測試',
  };
  const CHECKS = /control\.(require_clock|require_clock_w|clock_ok|require_today|require_today_w|require_provider_time)\(/;

  it('沒有漏掉的函式', async () => {
    const { rows } = await db.query<{ fn: string; src: string; vol: string }>(
      `SELECT n.nspname || '.' || p.proname AS fn, p.prosrc AS src, p.provolatile AS vol
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND has_function_privilege('app_rw', p.oid, 'EXECUTE')
          AND EXISTS (SELECT 1 FROM unnest(p.proargtypes::oid[]) a WHERE a IN ('date'::regtype::oid, 'timestamp'::regtype::oid, 'timestamptz'::regtype::oid))`,
    );
    expect(rows.length).toBeGreaterThan(30);
    const checked = rows.filter((r) => !(r.fn in EXCEPTIONS));
    expect(checked.length).toBeGreaterThan(30);
    expect(checked.filter((r) => !CHECKS.test(r.src)).map((r) => r.fn)).toEqual([]);
    // 唯讀（STABLE）的函式檢查時間；會寫入（VOLATILE）的函式還要在稽核鏈記下示範資料寫入
    expect(checked.filter((r) => r.vol === 'v' && !/control\.(require_clock_w|require_today_w|note_demo_write)\(/.test(r.src)).map((r) => r.fn)).toEqual([]);
    // 例外清單不得有已不存在的項目，每一項都要有理由
    const names = new Set(rows.map((r) => r.fn));
    for (const [fn, reason] of Object.entries(EXCEPTIONS)) {
      expect(names.has(fn), `${fn} 已不存在，從例外清單移除`).toBe(true);
      expect(reason.length, `${fn} 缺理由`).toBeGreaterThan(3);
    }
  });

  // 每一個時間參數（date、timestamp、timestamptz 的輸入參數）都要被檢查，不論函式有一個或兩個以上：
  // 只檢查其中一個，另一個仍然能帶過去的時間；只有一個參數時也要確認檢查的就是那個參數，不是別的東西。
  // 不檢查的參數寫在這裡，理由必須說明為什麼它不是系統時間。鍵是「函式.參數」。目前沒有這種參數（整個函式的例外在 EXCEPTIONS）
  const PARAM_EXCEPTIONS: Record<string, string> = {};
  const CHECK_CALL = (param: string) => new RegExp(`control\\.(require_clock|require_clock_w|clock_ok|require_today|require_today_w|require_provider_time)\\([^)]*\\b${param}\\b`);
  const uncheckedParams = (fn: string, src: string, params: string[]) => params.filter((param) => !(`${fn}.${param}` in PARAM_EXCEPTIONS) && !CHECK_CALL(param).test(src));

  /**
   * 每個 app_rw 能執行的函式，與它的時間輸入參數名稱。
   * proargtypes 是 oidvector（下標從 0 起），proargnames 是 text[]（下標從 1 起），直接用下標對會錯一位，所以兩邊都用 WITH ORDINALITY（一律從 1 起）。
   * 有 OUT 參數的函式，proargnames 含全部參數，型別與模式用 proallargtypes 與 proargmodes；只留輸入參數。
   */
  const scanTimeParams = async (conn: PGliteInterface, onlyFn?: string) =>
    (
      await conn.query<{ fn: string; src: string; params: string[]; unnamed: boolean }>(
        `SELECT n.nspname || '.' || p.proname AS fn, p.prosrc AS src,
                ARRAY(
                  SELECT a.name
                    FROM unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) WITH ORDINALITY AS t(typ, ord)
                    JOIN unnest(p.proargnames) WITH ORDINALITY AS a(name, ord) ON a.ord = t.ord
                    LEFT JOIN unnest(p.proargmodes) WITH ORDINALITY AS m(mode, ord) ON m.ord = t.ord
                   WHERE t.typ IN ('date'::regtype::oid, 'timestamp'::regtype::oid, 'timestamptz'::regtype::oid) AND coalesce(m.mode, 'i') IN ('i', 'b', 'v')
                   ORDER BY t.ord) AS params,
                (p.proargnames IS NULL AND EXISTS (SELECT 1 FROM unnest(p.proargtypes::oid[]) x WHERE x IN ('date'::regtype::oid, 'timestamp'::regtype::oid, 'timestamptz'::regtype::oid))) AS unnamed
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND has_function_privilege('app_rw', p.oid, 'EXECUTE')
            AND ($1::text IS NULL OR n.nspname || '.' || p.proname = $1)`,
        [onlyFn ?? null],
      )
    ).rows;

  it('檢查方法本身：兩個時間參數只檢查其中一個，會抓到沒檢查的那個', () => {
    expect(uncheckedParams('x.f', `BEGIN PERFORM control.require_clock_w(p_start, 'x'); END`, ['p_start', 'p_end'])).toEqual(['p_end']);
    expect(uncheckedParams('x.f', `BEGIN PERFORM control.require_clock_w(p_start, 'x'); PERFORM control.require_clock(p_end); END`, ['p_start', 'p_end'])).toEqual([]);
    // 參數只在別處出現（沒有放進檢查函式）不算檢查
    expect(uncheckedParams('x.f', `BEGIN PERFORM control.require_clock_w(p_start, 'x'); RETURN p_end; END`, ['p_start', 'p_end'])).toEqual(['p_end']);
  });

  it('查詢真的抓得到函式：測試專用的兩參數函式只檢查其中一個，掃描結果能指出沒檢查的那個（證明下標沒有錯位）', async () => {
    const raw = await testDb.raw();
    await raw.exec(`
      CREATE FUNCTION control.zz_probe_two(p_note text, p_start timestamptz, p_end timestamptz) RETURNS void
      LANGUAGE plpgsql AS $$ BEGIN PERFORM control.require_clock_w(p_start, 'probe'); END $$;
      GRANT EXECUTE ON FUNCTION control.zz_probe_two(text, timestamptz, timestamptz) TO app_rw`);
    const [probe] = await scanTimeParams(raw, 'control.zz_probe_two');
    expect(probe.params).toEqual(['p_start', 'p_end']);
    expect(uncheckedParams(probe.fn, probe.src, probe.params)).toEqual(['p_end']);
  });

  it('每一個時間參數都被檢查：函式有一個或兩個以上都一樣；時間參數沒有命名的函式不允許', async () => {
    const rows = await scanTimeParams(db);
    const withParams = rows.filter((r) => !(r.fn in EXCEPTIONS) && r.params.length > 0);
    // 查詢要真的抓到東西：單一參數與多參數的函式都有，否則這個檢查沒有對象
    expect(withParams.length).toBeGreaterThan(30);
    expect(rows.filter((r) => !(r.fn in EXCEPTIONS) && r.unnamed).map((r) => r.fn), '時間參數沒有名稱的函式').toEqual([]);
    const unchecked = withParams.flatMap((r) => uncheckedParams(r.fn, r.src, r.params).map((param) => `${r.fn}.${param}`));
    expect(unchecked).toEqual([]);
    // 例外的參數必須還存在並附理由
    const known = new Set(rows.flatMap((r) => r.params.map((param) => `${r.fn}.${param}`)));
    for (const [key, reason] of Object.entries(PARAM_EXCEPTIONS)) {
      expect(known.has(key), `${key} 已不存在，從例外清單移除`).toBe(true);
      expect(reason.length, `${key} 缺理由`).toBeGreaterThan(3);
    }
  });

  it('收 p_now 或 p_at 的函式一定在檢查的範圍（型別判斷不會漏掉以名稱判斷的函式）', async () => {
    const { rows } = await db.query<{ fn: string }>(
      `SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('registry', 'org', 'control', 'audit', 'vault') AND has_function_privilege('app_rw', p.oid, 'EXECUTE')
          AND p.proargnames && ARRAY['p_now', 'p_at'] AND NOT EXISTS (SELECT 1 FROM unnest(p.proargtypes::oid[]) a WHERE a IN ('timestamptz'::regtype::oid))`,
    );
    expect(rows).toEqual([]);
  });
});

describe('營運者補登的聯絡時間（registry.record_ownership_contact）的界線', () => {
  it('函式本文有兩條界線：不得早於衝突個案建立，不得晚於資料庫時間 300 秒', async () => {
    const { rows } = await db.query<{ src: string }>(`SELECT p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'registry' AND p.proname = 'record_ownership_contact'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].src).toMatch(/v_when > clock_timestamp\(\) \+ interval '300 seconds' OR v_when < v_c\.created_at/);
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

// 以下是 #856 獨立審查補上的資料庫層規則：網站不能寫有法律效果的時間。
const orgCtx = () => ({ kind: 'org' as const, orgId: ownerOrg, partyId: ownerParty });
const leaveSeed = async () => {
  // PGlite 的 RESET SESSION AUTHORIZATION 不會回到原本的身分，所以明確指定登入時的 postgres
  await db.exec('SET SESSION AUTHORIZATION postgres');
  await db.exec('SET ROLE app_rw');
};
const audits = async (kind: string) => {
  await db.exec('SET SESSION AUTHORIZATION postgres');
  await db.exec('SET ROLE audit_owner');
  const { rows } = await db.query<{ payload: { kind: string; injected_at: string } }>(`SELECT payload FROM audit.events WHERE action = 'demo_seed.write' AND payload ->> 'kind' = $1`, [kind]);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE app_rw');
  return rows;
};

/**
 * 一份合約與它的簽署任務。任務的建立時間是 createdAt，合約的建立時間是 contractAt（預設比任務早一天，與正式流程一致：合約先於送簽建立）。
 * 帶 caseAt 時先建一個案件（建立時間是 caseAt），合約新增時就掛在這個案件：正式流程只在新增合約時寫案件編號，有簽署任務後不得改（0317 第 4 條）。
 * 用擁有者身分關掉時間觸發器寫入，只有測試這樣做。
 */
async function seedContractWithTask(createdAt: Date, contractAt: Date = new Date(createdAt.getTime() - 24 * HOUR), caseAt?: Date) {
  await kit.seedBase();
  const contractId = newUlid();
  const taskId = newUlid();
  const caseId = caseAt ? newUlid() : null;
  await kit.owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
    if (caseId) {
      await db.exec('ALTER TABLE org.cases DISABLE TRIGGER cases_time_guard');
      await db.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, created_at, updated_at) VALUES ($1, current_setting('app.org_id', true), 'lease', 'draft', 'managed', '案件', $2, $2)`,
        [caseId, caseAt],
      );
      await db.exec('ALTER TABLE org.cases ENABLE TRIGGER cases_time_guard');
    }
    await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER contracts_time_guard');
    await db.query(`INSERT INTO org.contracts (id, org_id, fields, created_at, case_id) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb, $2, $3)`, [contractId, contractAt, caseId]);
    await db.exec('ALTER TABLE org.contracts ENABLE TRIGGER contracts_time_guard');
    await db.exec('ALTER TABLE org.sign_tasks DISABLE TRIGGER sign_tasks_time_guard');
    await db.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, created_at) VALUES ($1, $2, 'mock', 'ref-' || $1, 'contract', $3, $4)`, [taskId, ownerOrg, contractId, createdAt]);
    await db.exec('ALTER TABLE org.sign_tasks ENABLE TRIGGER sign_tasks_time_guard');
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return { contractId, taskId, caseId: caseId ?? '' };
}

/** 案件的建立時間改成過去（測試用擁有者身分關掉時間觸發器，只有測試這樣做）。 */
async function backdateCase(caseId: string, at: Date) {
  await kit.owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
    await db.exec('ALTER TABLE org.cases DISABLE TRIGGER cases_time_guard');
    await db.query('UPDATE org.cases SET created_at = $2 WHERE id = $1', [caseId, at]);
    await db.exec('ALTER TABLE org.cases ENABLE TRIGGER cases_time_guard');
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

/** 網站的身分新增案件（時間觸發器照常檢查）。 */
const insertCase = (id: string, createdAt: Date, updatedAt: Date | null = null) =>
  withTx(orgCtx(), (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, created_at, updated_at) VALUES ($1, current_setting('app.org_id', true), 'lease', 'draft', 'managed', '案件', $2, $3)`,
      [id, createdAt, updatedAt],
    ),
  );
/** 網站的身分新增案件事件（時間觸發器照常檢查）。 */
const insertCaseEvent = (caseId: string, type: string, at: Date, payload: Record<string, unknown> = {}) =>
  withTx(orgCtx(), (tx) =>
    tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, payload, occurred_at) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4::jsonb, $5)`, [newUlid(), caseId, type, JSON.stringify(payload), at]),
  );

const PROVIDER_RANGE = /不得早於簽署任務建立，也不得晚於資料庫時間 5 分鐘/;
const insertEvent = (contractId: string, type: string, at: Date) =>
  withTx(orgCtx(), (tx) =>
    tx.query(`INSERT INTO org.contract_events (id, org_id, contract_id, type, actor, created_at) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'system', $4)`, [newUlid(), contractId, type, at]),
  );

describe('org.contract_events：服務商事件的時間有界線，其他類型照 5 分鐘規則（#7）', () => {
  it('簽署、完成、拒簽：晚於簽署任務建立、不晚於現在 4 分鐘的通過；早於任務建立或晚於現在 6 分鐘的被擋', async () => {
    const { contractId } = await seedContractWithTask(ago(10 * 24 * HOUR));
    for (const type of ['signer_signed', 'tenant_signed', 'completed', 'declined']) {
      await expect(insertEvent(contractId, type, ago(2 * 24 * HOUR)), `${type} 在任務建立之後`).resolves.toBeTruthy();
      await expect(insertEvent(contractId, type, new Date(Date.now() + 4 * 60_000)), `${type} 在現在之後 4 分鐘`).resolves.toBeTruthy();
      await expect(insertEvent(contractId, type, ago(11 * 24 * HOUR)), `${type} 早於任務建立`).rejects.toThrow(PROVIDER_RANGE);
      await expect(insertEvent(contractId, type, new Date(Date.now() + 6 * 60_000)), `${type} 晚於現在 6 分鐘`).rejects.toThrow(PROVIDER_RANGE);
    }
  });

  it('複製、建立、送簽等不是服務商事件的類型：5 分鐘規則，過去的時間被擋', async () => {
    const { contractId } = await seedContractWithTask(ago(10 * 24 * HOUR));
    for (const type of ['copied', 'created', 'sent', 'credential_lapsed', 'auto_void_failed', 'signers_merged']) {
      await expect(insertEvent(contractId, type, ago(2 * 24 * HOUR)), type).rejects.toThrow(OUT_OF_WINDOW_ANY);
      await expect(insertEvent(contractId, type, new Date()), type).resolves.toBeTruthy();
    }
  });

  it('沒有簽署任務的舊合約手動撤回（voided）：5 分鐘規則；有簽署任務的 voided 是服務商事件', async () => {
    const { contractId } = await seedContractWithTask(ago(10 * 24 * HOUR));
    const bare = newUlid();
    await withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb)`, [bare]));
    await expect(insertEvent(bare, 'voided', ago(2 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(insertEvent(bare, 'voided', new Date())).resolves.toBeTruthy();
    await expect(insertEvent(contractId, 'voided', ago(2 * 24 * HOUR))).resolves.toBeTruthy();
  });

  it('種子的身分不受界線限制，並在稽核鏈留一筆', async () => {
    const { contractId } = await seedContractWithTask(ago(10 * 24 * HOUR));
    await becomeSeed();
    await expect(insertEvent(contractId, 'copied', ago(2 * 24 * HOUR))).resolves.toBeTruthy();
    await expect(insertEvent(contractId, 'signer_signed', ago(11 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('org.contract_events')).length).toBe(2);
  });
});

const OUT_OF_WINDOW_ANY = /必須在資料庫時間前後 5 分鐘內/;

describe('org.signers.signed_at 與 org.signing_lapses.event_at：服務商事件的界線（#8）', () => {
  async function seedSigner(createdAt: Date) {
    const base = await seedContractWithTask(createdAt);
    const signerId = newUlid();
    await withTx(orgCtx(), (tx) =>
      tx.query(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, current_setting('app.org_id', true), $2, 0, 'party_a', 'n', 'a@example.com')`, [signerId, base.taskId]),
    );
    return { ...base, signerId };
  }
  const sign = (signerId: string, at: Date) => withTx(orgCtx(), (tx) => tx.query(`UPDATE org.signers SET status = 'signed', signed_at = $2 WHERE id = $1`, [signerId, at]));
  const lapse = (contractId: string, signerId: string, at: Date) =>
    withTx(orgCtx(), (tx) =>
      tx.query(
        `INSERT INTO org.signing_lapses (id, org_id, contract_id, signer_id, rule_id, state, event_at) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'void_pending', $5)`,
        [newUlid(), contractId, signerId, newUlid(), at],
      ),
    );

  it('簽署人的簽署時間：任務建立之後通過，早於任務建立或晚於現在 6 分鐘被擋，種子放行', async () => {
    const { signerId } = await seedSigner(ago(10 * 24 * HOUR));
    await expect(sign(signerId, ago(11 * 24 * HOUR))).rejects.toThrow(PROVIDER_RANGE);
    await expect(sign(signerId, new Date(Date.now() + 6 * 60_000))).rejects.toThrow(PROVIDER_RANGE);
    await expect(sign(signerId, ago(2 * 24 * HOUR))).resolves.toBeTruthy();
    await becomeSeed();
    await expect(sign(signerId, ago(11 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('org.signers')).length).toBe(1);
  });

  it('失效紀錄的事件時間：同一條界線', async () => {
    const { contractId, signerId } = await seedSigner(ago(10 * 24 * HOUR));
    await expect(lapse(contractId, signerId, ago(11 * 24 * HOUR))).rejects.toThrow(PROVIDER_RANGE);
    await expect(lapse(contractId, signerId, new Date(Date.now() + 6 * 60_000))).rejects.toThrow(PROVIDER_RANGE);
    await expect(lapse(contractId, signerId, ago(2 * 24 * HOUR))).resolves.toBeTruthy();
  });

  it('簽署任務的建立時間建立後不能改：UPDATE created_at 被擋，改別的欄位不受影響，種子放行', async () => {
    const { taskId } = await seedContractWithTask(new Date());
    const update = (sql: string, params: unknown[] = []) => withTx(orgCtx(), (tx) => tx.query(sql, [taskId, ...params]));
    await expect(update(`UPDATE org.sign_tasks SET created_at = $2 WHERE id = $1`, [ago(40 * 24 * HOUR)])).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(update(`UPDATE org.sign_tasks SET created_at = created_at, updated_at = now() WHERE id = $1`)).resolves.toBeTruthy();
    await expect(update(`UPDATE org.sign_tasks SET status = 'completed' WHERE id = $1`)).resolves.toBeTruthy();
    await becomeSeed();
    await expect(update(`UPDATE org.sign_tasks SET created_at = $2 WHERE id = $1`, [ago(40 * 24 * HOUR)])).resolves.toBeTruthy();
  });
});

describe('org.listings：發布、經紀人確認與下架的時間（#9）', () => {
  const draft = () =>
    withTx({ kind: 'org', orgId: ownerOrg }, async (tx) => {
      const [unitId, propertyId, id] = [newUlid(), newUlid(), newUlid()];
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '時間測試地址']);
      await tx.query("INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '時間', '時間測試地址')", [propertyId, ownerOrg, unitId]);
      await tx.query(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label)
         VALUES ($1, $2, $3, $4, '時間', 10000, 20000, '臺北市', '大安區', '某路', '套房', '屋主自租')`,
        [id, ownerOrg, propertyId, unitId],
      );
      return id;
    });
  const basis = { sourceCaseId: null, listerLabel: null, brokerEmploymentId: null };
  const publishAt = (id: string, at?: Date) => withTx({ kind: 'org', orgId: ownerOrg }, (tx) => publishListing(tx, id, basis, at));
  const setSql = (id: string, sql: string, at: Date) => withTx({ kind: 'org', orgId: ownerOrg }, (tx) => tx.query(sql, [id, at]));

  it('publishListing：網站傳過去或未來的時間被擋，不傳時間用資料庫時間，種子放行並記稽核', async () => {
    await kit.seedBase();
    const id = await draft();
    await expect(publishAt(id, ago(HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(publishAt(id, new Date(Date.now() + HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    expect(await publishAt(id)).toBe(true);
    const seedId = await draft();
    await becomeSeed();
    const past = ago(40 * 24 * HOUR);
    expect(await publishAt(seedId, past)).toBe(true);
    await leaveSeed();
    expect((await audits('listing.publish')).map((r) => new Date(r.payload.injected_at).getTime())).toEqual([past.getTime()]);
  });

  it('資料庫的觸發器：直接寫過去的發布時間、經紀人確認時間與下架時間被擋（不經 lib 函式）', async () => {
    await kit.seedBase();
    const id = await draft();
    await expect(setSql(id, `UPDATE org.listings SET published_at = $2 WHERE id = $1`, ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(setSql(id, `UPDATE org.listings SET broker_confirmed_at = $2 WHERE id = $1`, ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(setSql(id, `UPDATE org.listings SET unlisted_at = $2 WHERE id = $1`, ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    // 改別的欄位不受影響
    await expect(setSql(id, `UPDATE org.listings SET title = 'x' WHERE id = $1 AND $2::timestamptz IS NOT NULL`, new Date())).resolves.toBeTruthy();
  });
});

describe('registry.link_brokering_case 與 case_prerequisites：p_today 必須是資料庫的今天（#10）', () => {
  const taipeiDate = (offsetDays = 0) => new Date(Date.now() + offsetDays * 24 * HOUR + 8 * HOUR).toISOString().slice(0, 10);
  const link = (day: string) => withTx(orgCtx(), (tx) => tx.query<{ linked: boolean }>('SELECT registry.link_brokering_case($1, $2::date) AS linked', [newUlid(), day]));
  const prereq = (day: string) => withTx(orgCtx(), (tx) => tx.query('SELECT * FROM registry.case_prerequisites($1, $2::date)', [newUlid(), day]));

  it('網站的身分：今天通過，其他日期被擋；寫入與讀取兩個函式都一樣', async () => {
    await kit.seedBase();
    await expect(link(taipeiDate())).resolves.toBeTruthy();
    await expect(prereq(taipeiDate())).resolves.toBeTruthy();
    for (const day of [taipeiDate(-30), taipeiDate(30)]) {
      await expect(link(day), day).rejects.toThrow(/p_today 必須是資料庫的今天/);
      await expect(prereq(day), day).rejects.toThrow(/p_today 必須是資料庫的今天/);
    }
  });

  it('種子的身分：任何日期通過，寫入的函式在稽核鏈留一筆', async () => {
    await kit.seedBase();
    await becomeSeed();
    await expect(link(taipeiDate(-30))).resolves.toBeTruthy();
    await expect(prereq(taipeiDate(-30))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('registry.link_brokering_case')).length).toBe(1);
  });
});

describe('setSeedClock：撥時鐘在稽核鏈留一筆（#5）', () => {
  it('種子撥到過去的時間，稽核鏈記撥到的時間；撥回資料庫時間與網站的身分不記', async () => {
    await kit.seedBase();
    const at = ago(5 * 24 * HOUR);
    await becomeSeed();
    await withTx(orgCtx(), async (tx) => {
      await setSeedClock(tx, at);
      await setSeedClock(tx, null);
    });
    await leaveSeed();
    expect((await audits('seed.clock')).map((r) => new Date(r.payload.injected_at).getTime())).toEqual([at.getTime()]);
    await withTx(orgCtx(), (tx) => setSeedClock(tx, at));
    expect((await audits('seed.clock')).length).toBe(1);
  });
});

describe('直接寫表的時間欄位：案件、案件事件、合約與營運端資料（#909）', () => {

  it('org.cases：created_at 與 updated_at 超過 5 分鐘被擋（新增與更新），現在通過，更新別的欄位不受影響', async () => {
    await kit.seedBase();
    await expect(insertCase(newUlid(), ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(insertCase(newUlid(), new Date(), ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(insertCase(newUlid(), new Date(Date.now() + 40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    const id = newUlid();
    await expect(insertCase(id, new Date(), new Date())).resolves.toBeTruthy();
    const update = (sql: string, params: unknown[] = []) => withTx(orgCtx(), (tx) => tx.query(sql, [id, ...params]));
    await expect(update(`UPDATE org.cases SET updated_at = $2 WHERE id = $1`, [ago(40 * 24 * HOUR)])).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(update(`UPDATE org.cases SET created_at = $2 WHERE id = $1`, [ago(40 * 24 * HOUR)])).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(update(`UPDATE org.cases SET title = '新標題' WHERE id = $1`)).resolves.toBeTruthy();
    await expect(update(`UPDATE org.cases SET updated_at = $2 WHERE id = $1`, [new Date()])).resolves.toBeTruthy();
  });

  it('org.cases：種子的身分不受限，每一個時間欄位在稽核鏈留一筆', async () => {
    await kit.seedBase();
    await becomeSeed();
    await expect(insertCase(newUlid(), ago(40 * 24 * HOUR), ago(39 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    const rows = await audits('org.cases.created_at');
    expect(rows).toHaveLength(1);
    expect((await audits('org.cases.updated_at')).length).toBe(1);
  });

  it('org.case_events：一般事件（建立、放棄等）5 分鐘規則；種子放行並記稽核', async () => {
    await kit.seedBase();
    const caseId = newUlid();
    await insertCase(caseId, new Date());
    for (const type of ['created', 'contract_sent', 'aborted', 'closed']) {
      await expect(insertCaseEvent(caseId, type, ago(2 * 24 * HOUR)), type).rejects.toThrow(OUT_OF_WINDOW_ANY);
      await expect(insertCaseEvent(caseId, type, new Date(Date.now() + 40 * 24 * HOUR)), type).rejects.toThrow(OUT_OF_WINDOW_ANY);
      await expect(insertCaseEvent(caseId, type, new Date()), type).resolves.toBeTruthy();
    }
    await becomeSeed();
    await expect(insertCaseEvent(caseId, 'created', ago(40 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('org.case_events.occurred_at')).length).toBe(1);
  });

  it('org.case_events：服務商回報的結果（完成、拒簽、撤回，與案件拒絕它們時的 input_rejected）有界線：簽署任務建立之後、不晚於現在 5 分鐘', async () => {
    // 合約屬於這個案件，簽署任務才算這個案件的（合約新增時就掛在案件，與正式流程一致）
    const { contractId, caseId } = await seedContractWithTask(ago(10 * 24 * HOUR), undefined, ago(15 * 24 * HOUR));
    for (const type of ['contract_completed', 'contract_declined', 'contract_voided']) {
      await expect(insertCaseEvent(caseId, type, ago(2 * 24 * HOUR), { contractId }), `${type} 在任務建立之後`).resolves.toBeTruthy();
      await expect(insertCaseEvent(caseId, type, ago(11 * 24 * HOUR), { contractId }), `${type} 早於任務建立`).rejects.toThrow(PROVIDER_RANGE);
      await expect(insertCaseEvent(caseId, type, new Date(Date.now() + 6 * 60_000), { contractId }), `${type} 晚於現在`).rejects.toThrow(PROVIDER_RANGE);
    }
    await expect(insertCaseEvent(caseId, 'input_rejected', ago(2 * 24 * HOUR), { inputType: 'contract_completed', contractId })).resolves.toBeTruthy();
    await expect(insertCaseEvent(caseId, 'input_rejected', ago(11 * 24 * HOUR), { inputType: 'contract_completed', contractId })).rejects.toThrow(PROVIDER_RANGE);
    // 案件拒絕的是別種輸入：5 分鐘規則
    await expect(insertCaseEvent(caseId, 'input_rejected', ago(2 * 24 * HOUR), { inputType: 'abandon' })).rejects.toThrow(OUT_OF_WINDOW_ANY);
    // 文件的結果從 documentId 找簽署任務，文件必須屬於這個案件
    const documentId = newUlid();
    await kit.owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      // 文件在簽署任務之前建立（服務商事件的下界含文件的建立時間）
      await db.exec('ALTER TABLE org.documents DISABLE TRIGGER documents_time_guard');
      await db.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, status, created_at, updated_at) VALUES ($1, $2, $3, 'sublease_consent', 'signing', $4, $4)`, [documentId, ownerOrg, caseId, ago(11 * 24 * HOUR)]);
      await db.exec('ALTER TABLE org.documents ENABLE TRIGGER documents_time_guard');
      await db.exec('ALTER TABLE org.sign_tasks DISABLE TRIGGER sign_tasks_time_guard');
      await db.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, created_at) VALUES ($1, $2, 'mock', 'doc-ref', 'sublease_consent', $3, $4)`, [newUlid(), ownerOrg, documentId, ago(10 * 24 * HOUR)]);
      await db.exec('ALTER TABLE org.sign_tasks ENABLE TRIGGER sign_tasks_time_guard');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await expect(insertCaseEvent(caseId, 'document_completed', ago(2 * 24 * HOUR), { documentId })).resolves.toBeTruthy();
    await expect(insertCaseEvent(caseId, 'document_completed', ago(11 * 24 * HOUR), { documentId })).rejects.toThrow(PROVIDER_RANGE);
    // 別的案件的簽署任務不能借來當下界：payload 指向本案件以外的合約或文件，退回 5 分鐘規則
    const otherCase = newUlid();
    await insertCase(otherCase, new Date());
    await expect(insertCaseEvent(otherCase, 'contract_completed', ago(2 * 24 * HOUR), { contractId })).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(insertCaseEvent(otherCase, 'document_completed', ago(2 * 24 * HOUR), { documentId })).rejects.toThrow(OUT_OF_WINDOW_ANY);
    // 合約的簽署任務不能拿來當文件的下界，反過來也一樣
    await expect(insertCaseEvent(caseId, 'document_completed', ago(2 * 24 * HOUR), { documentId: contractId })).rejects.toThrow(OUT_OF_WINDOW_ANY);
    // 找不到簽署任務：退回 5 分鐘規則
    await expect(insertCaseEvent(caseId, 'contract_completed', ago(2 * 24 * HOUR), { contractId: newUlid() })).rejects.toThrow(OUT_OF_WINDOW_ANY);
  });

  it('org.contracts.created_at：新增與更新超過 5 分鐘被擋，種子放行並記稽核', async () => {
    await kit.seedBase();
    const insert = (at: Date) => withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields, created_at) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb, $2)`, [newUlid(), at]));
    await expect(insert(ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(insert(new Date())).resolves.toBeTruthy();
    const id = newUlid();
    await withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb)`, [id]));
    await expect(withTx(orgCtx(), (tx) => tx.query(`UPDATE org.contracts SET created_at = $2 WHERE id = $1`, [id, ago(40 * 24 * HOUR)]))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await becomeSeed();
    await expect(insert(ago(40 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('org.contracts.created_at')).length).toBe(1);
  });

  // 觸發器在外鍵與其他限制之前執行，所以被擋的情況只需要最小的列。$2 是 created_at
  const OPS_INSERTS: Record<string, string> = {
    ops_roles: `INSERT INTO control.ops_roles (id, name, created_at) VALUES ($1, 'r', $2)`,
    ops_departments: `INSERT INTO control.ops_departments (id, name, created_at) VALUES ($1, 'd', $2)`,
    ops_staff: `INSERT INTO control.ops_staff (id, user_id, department_id, created_at) VALUES ($1, $3, $3, $2)`,
    ops_invitations: `INSERT INTO control.ops_invitations (id, email, display_name, token_hash, expires_at, department_id, role_ids, created_at)
      VALUES ($1, 'a@example.com', 'n', repeat('a', 64), now(), $3, ARRAY[$3], $2)`,
  };
  it.each(Object.keys(OPS_INSERTS))('control.%s.created_at：超過 5 分鐘被擋', async (table) => {
    const run = (at: Date) => withTx({ kind: 'control' }, (tx) => tx.query(OPS_INSERTS[table], ['ops_staff', 'ops_invitations'].includes(table) ? [newUlid(), at, newUlid()] : [newUlid(), at]));
    await expect(run(ago(40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(run(new Date(Date.now() + 40 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
  });

  it('ops_roles 與 ops_departments：現在通過', async () => {
    await expect(withTx({ kind: 'control' }, (tx) => tx.query(OPS_INSERTS.ops_roles, [newUlid(), new Date()]))).resolves.toBeTruthy();
    await expect(withTx({ kind: 'control' }, (tx) => tx.query(OPS_INSERTS.ops_departments, [newUlid(), new Date()]))).resolves.toBeTruthy();
  });

  it('ops_roles：種子的身分放行並記稽核', async () => {
    const run = (at: Date) => withTx({ kind: 'control' }, (tx) => tx.query(`INSERT INTO control.ops_roles (id, name, created_at) VALUES ($1, $3, $2)`, [newUlid(), at, `角色${newUlid()}`]));
    await becomeSeed();
    await expect(run(ago(40 * 24 * HOUR))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('control.ops_roles.created_at')).length).toBe(1);
  });
});

describe('服務商事件的下界：借用別的時間的繞法都被擋下（#856 第三次審查）', () => {
  const taskAt = () => ago(10 * 24 * HOUR);

  it('改簽署任務的標的：任務的組織、標的種類與標的 ID 建立後不得修改', async () => {
    const { taskId, contractId } = await seedContractWithTask(taskAt());
    const update = (sql: string, params: unknown[]) => withTx(orgCtx(), (tx) => tx.query(sql, [taskId, ...params]));
    await expect(update('UPDATE org.sign_tasks SET subject_id = $2 WHERE id = $1', [newUlid()])).rejects.toThrow(/簽署任務的組織與簽署標的建立後不得修改/);
    await expect(update(`UPDATE org.sign_tasks SET subject_type = 'handover_certificate' WHERE id = $1`, [])).rejects.toThrow(/簽署任務的組織與簽署標的建立後不得修改/);
    await expect(update('UPDATE org.sign_tasks SET org_id = $2 WHERE id = $1', [practiceOrg])).rejects.toThrow();
    // 改別的欄位不受影響，標的值相同的寫入也放行
    await expect(update(`UPDATE org.sign_tasks SET status = 'completed', subject_id = $2 WHERE id = $1`, [contractId])).resolves.toBeTruthy();
  });

  it('改合約的案件：合約有簽署任務之後 case_id 不得修改；沒有簽署任務的合約照舊可以改', async () => {
    const { contractId } = await seedContractWithTask(taskAt(), undefined, ago(12 * 24 * HOUR));
    const [caseA, caseB] = [newUlid(), newUlid()];
    await insertCase(caseA, new Date());
    await insertCase(caseB, new Date());
    const setCase = (id: string, caseId: string | null) => withTx(orgCtx(), (tx) => tx.query('UPDATE org.contracts SET case_id = $2 WHERE id = $1', [id, caseId]));
    await expect(setCase(contractId, caseB)).rejects.toThrow(/已有簽署任務的合約不得改案件/);
    await expect(setCase(contractId, null)).rejects.toThrow(/已有簽署任務的合約不得改案件/);
    const bare = newUlid();
    await withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb)`, [bare]));
    await expect(setCase(bare, caseA)).resolves.toBeTruthy();
    await expect(setCase(bare, caseB)).resolves.toBeTruthy();
  });

  it('下界取簽署任務、合約、案件三者建立時間中最晚的：合約晚於任務建立時，事件不得早於合約', async () => {
    // 任務是 10 天前的（借來的舊任務），合約是 1 天前建的：事件落在任務之後、合約之前，被擋
    const { contractId } = await seedContractWithTask(taskAt(), ago(24 * HOUR));
    await expect(insertEvent(contractId, 'signer_signed', ago(5 * 24 * HOUR))).rejects.toThrow(PROVIDER_RANGE);
    await expect(insertEvent(contractId, 'signer_signed', ago(12 * HOUR))).resolves.toBeTruthy();
  });

  it('案件的建立時間也是下界：合約與任務很早、案件很晚時，案件事件不得早於案件建立', async () => {
    const { contractId, caseId } = await seedContractWithTask(taskAt(), ago(11 * 24 * HOUR), ago(2 * 24 * HOUR));
    await expect(insertCaseEvent(caseId, 'contract_completed', ago(5 * 24 * HOUR), { contractId })).rejects.toThrow(PROVIDER_RANGE);
    await expect(insertCaseEvent(caseId, 'contract_completed', ago(24 * HOUR), { contractId })).resolves.toBeTruthy();
    // 合約事件與簽署人的簽署時間也用同一個下界
    await expect(insertEvent(contractId, 'completed', ago(5 * 24 * HOUR))).rejects.toThrow(PROVIDER_RANGE);
  });

  it('紙本附件二沒有簽署任務：文件的結果事件下界取文件與案件建立時間中較晚的，不退回 5 分鐘規則', async () => {
    // 紙本的附件二跟著契約書簽，不另建簽署任務（src/lib/case-documents/paper.ts）。業者延遲補送時，事件時間是對方確認的時間，可能早於現在很多
    await kit.seedBase();
    const caseId = newUlid();
    const documentId = newUlid();
    await insertCase(caseId, new Date());
    await backdateCase(caseId, ago(15 * 24 * HOUR));
    await kit.owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      await db.exec('ALTER TABLE org.documents DISABLE TRIGGER documents_time_guard');
      await db.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, status, created_at, updated_at) VALUES ($1, $2, $3, 'sublease_consent', 'signing', $4, $4)`, [documentId, ownerOrg, caseId, ago(10 * 24 * HOUR)]);
      await db.exec('ALTER TABLE org.documents ENABLE TRIGGER documents_time_guard');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    for (const type of ['document_completed', 'document_declined', 'document_voided']) {
      await expect(insertCaseEvent(caseId, type, ago(11 * 24 * HOUR), { documentId }), `${type} 早於文件建立`).rejects.toThrow(PROVIDER_RANGE);
      await expect(insertCaseEvent(caseId, type, ago(2 * 24 * HOUR), { documentId }), `${type} 在文件建立之後`).resolves.toBeTruthy();
    }
    await expect(insertCaseEvent(caseId, 'input_rejected', ago(2 * 24 * HOUR), { inputType: 'document_completed', documentId })).resolves.toBeTruthy();
    // 別的案件的文件不能借來當下界：退回 5 分鐘規則
    const otherCase = newUlid();
    await insertCase(otherCase, new Date());
    await expect(insertCaseEvent(otherCase, 'document_completed', ago(2 * 24 * HOUR), { documentId })).rejects.toThrow(OUT_OF_WINDOW_ANY);
  });

  it('下界有 60 秒容差：早於下界 30 秒可收，早於 10 分鐘被擋（服務商與平台的時鐘有誤差）', async () => {
    const task = taskAt();
    const { contractId } = await seedContractWithTask(task, new Date(task.getTime() - 24 * HOUR));
    await expect(insertEvent(contractId, 'signer_signed', new Date(task.getTime() - 30_000))).resolves.toBeTruthy();
    await expect(insertEvent(contractId, 'signer_signed', new Date(task.getTime() - 10 * 60_000))).rejects.toThrow(PROVIDER_RANGE);
    // 上界不放寬
    await expect(insertEvent(contractId, 'signer_signed', new Date(Date.now() + 6 * 60_000))).rejects.toThrow(PROVIDER_RANGE);
  });
});

describe('org.documents 的時間欄位（#856 第三次審查）', () => {
  /** 文件與它的簽署任務。文件建立在任務之前一天，案件更早。用擁有者身分關掉時間觸發器寫入，只有測試這樣做。 */
  async function seedDocument(taskCreatedAt: Date) {
    await kit.seedBase();
    const caseId = newUlid();
    await insertCaseRow(caseId);
    await backdateCase(caseId, new Date(taskCreatedAt.getTime() - 2 * 24 * HOUR));
    const documentId = newUlid();
    await kit.owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      await db.exec('ALTER TABLE org.documents DISABLE TRIGGER documents_time_guard');
      await db.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, status, created_at, updated_at) VALUES ($1, $2, $3, 'sublease_consent', 'signing', $4, $4)`, [documentId, ownerOrg, caseId, new Date(taskCreatedAt.getTime() - 24 * HOUR)]);
      await db.exec('ALTER TABLE org.documents ENABLE TRIGGER documents_time_guard');
      await db.exec('ALTER TABLE org.sign_tasks DISABLE TRIGGER sign_tasks_time_guard');
      await db.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, created_at) VALUES ($1, $2, 'mock', 'doc-' || $1, 'sublease_consent', $3, $4)`, [newUlid(), ownerOrg, documentId, taskCreatedAt]);
      await db.exec('ALTER TABLE org.sign_tasks ENABLE TRIGGER sign_tasks_time_guard');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    return { caseId, documentId };
  }
  const insertCaseRow = (id: string) =>
    withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, current_setting('app.org_id', true), 'lease', 'draft', 'managed', '案件')`, [id]));
  const complete = (id: string, completedAt: Date, updatedAt: Date = new Date()) =>
    withTx(orgCtx(), (tx) => tx.query(`UPDATE org.documents SET status = 'completed', completed_at = $2, updated_at = $3 WHERE id = $1`, [id, completedAt, updatedAt]));

  it('completed_at 用服務商的界線：任務與文件建立之後可以很早，早於下界或晚於現在 5 分鐘被擋', async () => {
    const { documentId } = await seedDocument(ago(10 * 24 * HOUR));
    await expect(complete(documentId, ago(11 * 24 * HOUR))).rejects.toThrow(PROVIDER_RANGE);
    await expect(complete(documentId, new Date(Date.now() + 6 * 60_000))).rejects.toThrow(PROVIDER_RANGE);
    await expect(complete(documentId, ago(2 * 24 * HOUR))).resolves.toBeTruthy();
  });

  it('updated_at 與 created_at 用 5 分鐘規則：重送的事件時間可以早，這一列的更新時間不行', async () => {
    const { documentId, caseId } = await seedDocument(ago(10 * 24 * HOUR));
    await expect(complete(documentId, ago(2 * 24 * HOUR), ago(2 * 24 * HOUR))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, created_at) VALUES ($1, current_setting('app.org_id', true), $2, 'property_disclosure', $3)`, [newUlid(), caseId, ago(3 * 24 * HOUR)]))).rejects.toThrow(OUT_OF_WINDOW_ANY);
    await expect(withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, current_setting('app.org_id', true), $2, 'property_disclosure')`, [newUlid(), caseId]))).resolves.toBeTruthy();
  });

  it('種子的身分不受限，每個欄位記一筆稽核，kind 是欄位名', async () => {
    const { documentId, caseId } = await seedDocument(ago(10 * 24 * HOUR));
    await becomeSeed();
    await expect(complete(documentId, ago(11 * 24 * HOUR), ago(11 * 24 * HOUR))).resolves.toBeTruthy();
    await expect(withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, created_at, updated_at) VALUES ($1, current_setting('app.org_id', true), $2, 'property_disclosure', $3, $3)`, [newUlid(), caseId, ago(30 * 24 * HOUR)]))).resolves.toBeTruthy();
    await leaveSeed();
    expect((await audits('org.documents.completed_at')).length).toBe(1);
    expect((await audits('org.documents.updated_at')).length).toBe(2);
    expect((await audits('org.documents.created_at')).length).toBe(1);
  });
});

describe('種子角色的建置檔：建立後檢查成員關係（#12）', () => {
  const sql = readFileSync(DEMO_SEEDER_SQL, 'utf8');
  it('正常的環境：可重複執行，不丟例外', async () => {
    const raw = await testDb.raw();
    await expect(raw.exec(sql)).resolves.toBeTruthy();
  });

  it('demo_seeder 是 app_rw 以外角色的成員：丟例外', async () => {
    const raw = await testDb.raw();
    await raw.exec('CREATE ROLE extra_power NOLOGIN; GRANT extra_power TO demo_seeder');
    await expect(raw.exec(sql)).rejects.toThrow(/demo_seeder 不得是 app_rw 以外角色的成員：extra_power/);
  });

  it('app_rw 已經是 demo_seeder 的成員：先被這個檔案的檢查擋下，錯誤訊息是自訂的，不是 PostgreSQL 的循環授權錯誤', async () => {
    const raw = await testDb.raw();
    // 成員關係的方向反過來：demo_seeder 不是 app_rw 的成員，app_rw 是 demo_seeder 的成員
    await raw.exec('REVOKE app_rw FROM demo_seeder');
    await raw.exec('GRANT demo_seeder TO app_rw');
    const failure = await raw.exec(sql).then(
      () => null,
      (e: Error) => e.message,
    );
    expect(failure).toMatch(/app_rw 不得是 demo_seeder 的成員（網站的連線能 SET ROLE 成種子的身分）/);
    expect(failure).not.toMatch(/circular|循環/i);
  });
});

describe('org.contracts 的契約交付日：記下的填寫時間跟著資料庫的「現在」（#856 追加）', () => {
  const draftContract = async () => {
    await kit.seedBase();
    const id = newUlid();
    await withTx(orgCtx(), (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), '{}'::jsonb)`, [id]));
    return id;
  };
  /** 正式的寫入函式（setReviewDelivery），在 app.clock_at 撥到 clockAt 的交易內。 */
  const deliver = (id: string, deliveredOn: string, clockAt: Date) =>
    withTx(orgCtx(), async (tx) => {
      await setSeedClock(tx, clockAt);
      const ok = await setReviewDelivery(tx, id, deliveredOn);
      const { rows } = await tx.query<{ at: Date }>('SELECT review_delivered_at AS at FROM org.contracts WHERE id = $1', [id]);
      return { ok, at: rows[0].at };
    });
  const taipeiDay = (d: Date) => new Date(d.getTime() + 8 * HOUR).toISOString().slice(0, 10);

  it('網站的身分：撥了時鐘也一律記資料庫時間', async () => {
    const id = await draftContract();
    const past = ago(40 * 24 * HOUR);
    const { ok, at } = await deliver(id, taipeiDay(past), past);
    expect(ok).toBe(true);
    expect(Math.abs(at.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('種子的身分：記撥好的時間（過去的交付），並在稽核鏈留一筆', async () => {
    const id = await draftContract();
    const past = ago(40 * 24 * HOUR);
    await becomeSeed();
    const { ok, at } = await deliver(id, taipeiDay(past), past);
    await leaveSeed();
    expect(ok).toBe(true);
    expect(at.toISOString()).toBe(past.toISOString());
    expect((await audits('org.contracts.review_delivered_at')).map((r) => new Date(r.payload.injected_at).getTime())).toEqual([past.getTime()]);
  });

  it('種子的身分：交付日不得晚於撥好的那一天', async () => {
    const id = await draftContract();
    const past = ago(40 * 24 * HOUR);
    await becomeSeed();
    await expect(deliver(id, taipeiDay(new Date(past.getTime() + 2 * 24 * HOUR)), past)).rejects.toThrow(/交付日不得晚於今天/);
    await leaveSeed();
  });
});
