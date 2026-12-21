import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLOSE_SQL, GATE_LOGIN, GATE_SQL, OPEN_SQL } from './demo-backfill-gate-suite';
import { createTestDb, type TestDb } from './test-harness';

// #1252：種子的角色平常不能登入。補資料的專用身分只能經兩個函式開門與關門，開門後的密碼 3 小時失效。
// 管理者用沒有 SUPERUSER、只有 CREATEROLE 與種子角色 ADMIN 的身分，和 Cloud SQL 的 postgres 相同。

let testDb: TestDb;
let db: PGliteInterface;
const as = (role: string) => db.exec(`SET SESSION AUTHORIZATION "${role}"`);
const install = async () => {
  await as('cloud_admin');
  await db.query(`SELECT set_config('demo_backfill.login_role', $1, false)`, [GATE_LOGIN]);
  await db.exec(GATE_SQL);
};
const seeder = async () => {
  await as('postgres');
  return (
    await db.query<{ login: boolean; has_password: boolean; minutes: number | null }>(
      `SELECT rolcanlogin AS login, rolpassword IS NOT NULL AS has_password,
              CASE WHEN isfinite(rolvaliduntil) THEN round(extract(epoch FROM rolvaliduntil - now()) / 60)::int END AS minutes
         FROM pg_authid WHERE rolname = 'demo_seeder'`,
    )
  ).rows[0];
};

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.raw();
  await db.exec(`CREATE ROLE cloud_admin LOGIN CREATEROLE; GRANT demo_seeder TO cloud_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
    GRANT CREATE ON DATABASE postgres TO cloud_admin; CREATE ROLE "${GATE_LOGIN}" LOGIN;`);
});

describe('補示範資料的登入閘門', () => {
  it('安裝後種子的角色不能登入，重複安裝結果相同', async () => {
    await install();
    await install();
    expect(await seeder()).toMatchObject({ login: false, has_password: false });
  });

  it('專用身分開門：種子的角色能登入，密碼每次不同，3 小時失效', async () => {
    await install();
    await as(GATE_LOGIN);
    const first = (await db.query<{ password: string }>(OPEN_SQL)).rows[0].password;
    const second = (await db.query<{ password: string }>(OPEN_SQL)).rows[0].password;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
    expect(await seeder()).toEqual({ login: true, has_password: true, minutes: 180 });
  });

  it('專用身分關門：不能登入，密碼清掉；沒開過門也能關', async () => {
    await install();
    await as(GATE_LOGIN);
    await db.query(CLOSE_SQL);
    await db.query(OPEN_SQL);
    await db.query(CLOSE_SQL);
    expect(await seeder()).toMatchObject({ login: false, has_password: false });
  });

  it.each(['app_rw', 'app_owner', 'demo_seeder'])('%s 不能開門，也不能關門', async (role) => {
    await install();
    await as(role);
    await expect(db.query(OPEN_SQL)).rejects.toMatchObject({ code: '42501' });
    await expect(db.query(CLOSE_SQL)).rejects.toMatchObject({ code: '42501' });
  });

  it('專用身分自己不能改角色、不能換成種子的角色、不能讀業務資料、不能呼叫時間規則', async () => {
    await install();
    await as(GATE_LOGIN);
    for (const sql of [
      `ALTER ROLE demo_seeder PASSWORD 'x'`,
      'SET ROLE demo_seeder',
      'SET ROLE app_rw',
      'SELECT count(*) FROM org.cases',
      `SELECT control.require_clock(now() - interval '1 day')`,
    ]) await expect(db.query(sql), sql).rejects.toMatchObject({ code: '42501' });
  });

  it('回溯時間仍只看 session_user：開著門時，網站與專用身分都不能用過去的時間（ADR-0115）', async () => {
    await install();
    await as(GATE_LOGIN);
    await db.query(OPEN_SQL);
    // 就算誤把網站的權限給了專用身分，時間規則仍擋下
    await as('postgres');
    await db.exec(`GRANT app_rw TO "${GATE_LOGIN}"`);
    for (const role of ['app_rw', GATE_LOGIN]) {
      await as(role);
      await expect(db.query(`SELECT control.require_clock(now() - interval '1 day')`), role).rejects.toMatchObject({ code: '22023' });
    }
    await as('demo_seeder');
    await expect(db.query(`SELECT control.require_clock(now() - interval '1 day')`)).resolves.toBeDefined();
  });

  it('專用身分有多餘的權限時拒絕安裝', async () => {
    await db.exec(`GRANT app_rw TO "${GATE_LOGIN}"`);
    await expect(install()).rejects.toThrow('app_rw');
  });
});
