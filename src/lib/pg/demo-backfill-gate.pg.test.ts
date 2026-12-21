import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSeederLogin, openSeederLogin } from '../../../scripts/demo-backfill/seeder-login.mjs';
import { GATE_LOGIN } from './demo-backfill-gate-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { withClusterLock } from './pg-test-support';

// #1252：真的用密碼登入。安裝腳本、開門與關門都走補資料實際用的程式；只有 IAM 登入用一般密碼代替。

const adminUrl = process.env.TEST_DATABASE_URL;
const script = (name: string) => fileURLToPath(new URL(`../../../scripts/db/${name}`, import.meta.url));
const run = (name: string, env: Record<string, string>) => spawnSync(process.execPath, [script(name.split(' ')[0]), ...name.split(' ').slice(1)], { env: { ...process.env, ...env }, encoding: 'utf8' });

describe.skipIf(!adminUrl)('補示範資料的登入閘門（真實 PostgreSQL）', () => {
  let testDb: PgTestDatabase;
  let business: string;
  let gateUrl: string;
  const urlOf = (user: string, password: string, db: string) => {
    const u = new URL(adminUrl!);
    u.username = encodeURIComponent(user);
    u.password = password;
    u.pathname = `/${db}`;
    return u.toString();
  };
  const loginAs = async (url: string) => {
    const client = new Client({ connectionString: url });
    try {
      await client.connect();
      return (await client.query<{ u: string }>('SELECT session_user AS u')).rows[0].u;
    } finally {
      await client.end().catch(() => {});
    }
  };
  const cleanup = async (admin: Client) => {
    // 先收回種子的登入：後面的刪除失敗時，也不留下能登入的種子
    await admin.query(`DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'demo_seeder') THEN ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL VALID UNTIL 'infinity'; END IF;
    END $$`);
    await admin.query(`DROP SCHEMA IF EXISTS demo_backfill CASCADE; DROP ROLE IF EXISTS "${GATE_LOGIN}"`);
  };
  /** 建好種子與專用身分的角色再執行 body。角色是整個叢集共用的，所以不論成敗都在同一個鎖裡清理。 */
  const withGateRoles = async (body: (admin: Client) => Promise<void>) => {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await withClusterLock(adminUrl!, async () => {
        try {
          await cleanup(admin);
          expect(run('create-demo-seeder.mjs', { ADMIN_DATABASE_URL: adminUrl!, DEMO_SEEDER_PASSWORD: '' }).status).toBe(0);
          await admin.query(`CREATE ROLE "${GATE_LOGIN}" LOGIN PASSWORD 'iam-stand-in'`);
          await body(admin);
        } finally {
          await cleanup(admin);
        }
      });
    } finally {
      await admin.end();
    }
  };

  beforeAll(async () => {
    testDb = await createPgTestDatabase(adminUrl!, 1);
    const name = (await testDb.owner.query<{ d: string }>('SELECT current_database() AS d')).rows[0].d;
    const { host } = new URL(adminUrl!);
    business = `${host}/${name}`;
    gateUrl = urlOf(GATE_LOGIN, 'iam-stand-in', new URL(adminUrl!).pathname.slice(1));
  }, 120_000);
  afterAll(() => testDb.close());

  it('開門後種子能登入業務資料庫；過期後與關門後不能；重設密碼的腳本清掉過期的效期', async () => {
    await withGateRoles(async (admin) => {
      const check = () => run('create-demo-backfill-gate.mjs --check', { ADMIN_DATABASE_URL: adminUrl!, BACKFILL_DB_LOGIN: GATE_LOGIN }).status;
      expect(check()).toBe(3);
      const installed = run('create-demo-backfill-gate.mjs', { ADMIN_DATABASE_URL: adminUrl!, BACKFILL_DB_LOGIN: GATE_LOGIN });
      expect(`${installed.stdout}${installed.stderr}`).not.toContain(GATE_LOGIN);
      expect(installed.status).toBe(0);
      expect(check()).toBe(0);

      const seederUrl = await openSeederLogin(gateUrl, business);
      expect(await loginAs(seederUrl)).toBe('demo_seeder');

      await admin.query(`ALTER ROLE demo_seeder VALID UNTIL '2020-01-01'`);
      await expect(loginAs(seederUrl)).rejects.toMatchObject({ code: '28P01' });
      expect(run('create-demo-seeder.mjs', { ADMIN_DATABASE_URL: adminUrl!, DEMO_SEEDER_PASSWORD: 'rebuild' }).status).toBe(0);
      expect(await loginAs(`postgres://demo_seeder:rebuild@${business}`)).toBe('demo_seeder');
      expect(check(), '種子的角色有不會失效的密碼').toBe(3);

      const again = await openSeederLogin(gateUrl, business);
      await closeSeederLogin(gateUrl);
      await expect(loginAs(again)).rejects.toMatchObject({ code: '28P01' });
      expect(check()).toBe(0);

      // 入口程式開門之後才失敗（這裡缺點點簽金鑰），一樣要關門
      const entry = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', fileURLToPath(new URL('../../../scripts/demo-backfill.mjs', import.meta.url))], {
        env: { ...process.env, DATABASE_URL: '', DOTTEDSIGN_CLIENT_ID: '', DOTTEDSIGN_CLIENT_SECRET: '', BACKFILL_GATE_URL: gateUrl, BACKFILL_DATABASE: business }, encoding: 'utf8',
      });
      expect([entry.status, entry.stderr]).toEqual([1, expect.stringContaining('補示範資料失敗：缺少點點簽沙盒的金鑰')]);
      expect((await admin.query(`SELECT rolcanlogin AS open FROM pg_roles WHERE rolname = 'demo_seeder'`)).rows).toEqual([{ open: false }]);

      await admin.query('GRANT EXECUTE ON FUNCTION demo_backfill.open_seeder_login() TO app_rw');
      expect(check(), '別的身分也能開門').toBe(3);
      await admin.query('REVOKE EXECUTE ON FUNCTION demo_backfill.open_seeder_login() FROM app_rw');
      expect(check()).toBe(0);
      await admin.query(`GRANT app_rw TO "${GATE_LOGIN}"`);
      expect(check(), '專用身分多了別的角色').toBe(3);
    });
  }, 120_000);

  it('身分被盜用時的處理（docs/deployment.md）：關門不會中斷已建立的連線；收回開門的權限後開不了門，重新安裝會恢復', async () => {
    await withGateRoles(async (admin) => {
      const env = { ADMIN_DATABASE_URL: adminUrl!, BACKFILL_DB_LOGIN: GATE_LOGIN };
      expect(run('create-demo-backfill-gate.mjs', env).status).toBe(0);
      const seeder = new Client({ connectionString: await openSeederLogin(gateUrl, business) });
      await seeder.connect();
      try {
        await closeSeederLogin(gateUrl);
        expect((await seeder.query('SELECT session_user AS u')).rows).toEqual([{ u: 'demo_seeder' }]);
      } finally {
        await seeder.end();
      }
      await admin.query(`REVOKE EXECUTE ON FUNCTION demo_backfill.open_seeder_login() FROM "${GATE_LOGIN}"`);
      await expect(openSeederLogin(gateUrl, business)).rejects.toMatchObject({ code: '42501' });
      expect(run('create-demo-backfill-gate.mjs --check', env).status).toBe(3);
      expect(run('create-demo-backfill-gate.mjs', env).status).toBe(0);
      expect(run('create-demo-backfill-gate.mjs --check', env).status).toBe(0);
    });
  }, 120_000);

  it('中途失敗時，共用叢集不留下這個測試開放的登入', async () => {
    await expect(withGateRoles(async () => {
      expect(run('create-demo-seeder.mjs', { ADMIN_DATABASE_URL: adminUrl!, DEMO_SEEDER_PASSWORD: 'left-behind' }).status).toBe(0);
      expect(await loginAs(`postgres://demo_seeder:left-behind@${business}`)).toBe('demo_seeder');
      throw new Error('中途失敗');
    })).rejects.toThrow('中途失敗');
    await expect(loginAs(`postgres://demo_seeder:left-behind@${business}`)).rejects.toMatchObject({ code: '28P01' });
    const { rows } = await testDb.owner.query(`SELECT rolname FROM pg_authid WHERE rolname IN ('demo_seeder', $1) AND (rolcanlogin OR rolpassword IS NOT NULL)`, [GATE_LOGIN]);
    expect(rows).toEqual([]);
  }, 120_000);
});
