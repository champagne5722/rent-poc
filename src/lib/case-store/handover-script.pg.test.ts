import { execFile } from 'node:child_process';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupPgRouteDb, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { dropTestDatabase } from '../pg/pg-database-kit';
import type { RouteDb } from '../pg/route-test-kit';
import { custodies, ownerSql, seedManagedLease } from './handover-test-kit';

// npm run db:handover（scripts/handover.mjs）對真實 PostgreSQL 從頭到尾執行一次（#1594 預審必改 2）。
// 各段 SQL 的條件在 handover-ops.test.ts 用 PGlite 測；這裡測的是腳本本身：連線、交易、切成 app_owner、結束碼與印出的文字。
// 只在有 TEST_DATABASE_URL 時執行。腳本用管理者的連線字串，和部署時用 app_owner 一樣會先切成資料表擁有者。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('npm run db:handover（真實 PostgreSQL）', () => {
  let db: ConcurrentRouteDb;
  let kit: RouteDb;
  let databaseUrl: string;
  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 3);
    kit = db.kit as RouteDb; // 只用到組織編號與 asOwner
    const name = await kit.asOwner(async (o) => (await o.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name);
    const url = new URL(adminUrl!);
    url.pathname = `/${name}`;
    databaseUrl = url.toString();
  });
  afterAll(() => db?.close());

  const cliOn = (url: string, ...args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/handover.mjs', ...args],
        { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url } },
        (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
      );
    });
  const cli = (...args: string[]) => cliOn(databaseUrl, ...args);
  const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis]);

  it('部署前數件數、上線後換手、出事時關掉並換回、恢復後再換手：每一步的結果與印出的件數', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { createdNow: true });
    await ownerSql(kit, `UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandate.caseId]);
    const printed: string[] = [];
    const run = async (...args: string[]) => {
      const result = await cli(...args);
      printed.push(result.out);
      return result;
    };

    // 部署前：只讀
    expect(await run('count')).toMatchObject({ code: 0, out: expect.stringContaining('會交給屋主 1 件（委託已終止 1、已到期 0、期間已過還沒標成到期 0）') });
    expect(await run('status')).toMatchObject({ code: 0, out: expect.stringMatching(/換手：開著。每日對帳的計時器：開著。[\s\S]*由屋主經手、還沒結束的案件 0 件/) });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);

    // 上線後
    expect(await run('run')).toMatchObject({ code: 0, out: expect.stringContaining('由屋主接手 1 件') });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(await run('run')).toMatchObject({ code: 0, out: expect.stringContaining('由屋主接手 0 件') });
    expect(await run('count')).toMatchObject({ code: 0, out: expect.stringContaining('會交給屋主 0 件') });

    // 出事：沒有 --confirm 只說會做什麼，什麼都不改
    expect(await run('revert')).toMatchObject({ code: 2, out: expect.stringContaining('把 1 件案件換回業者') });
    expect(await handlers(leaseCaseId)).toHaveLength(2);
    expect(await run('revert', '--confirm')).toMatchObject({ code: 0, out: expect.stringMatching(/換手：已關掉[\s\S]*換回業者 1 件/) });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'handover_reverted']]);
    expect(await run('status')).toMatchObject({ code: 0, out: expect.stringMatching(/換手：關掉。[\s\S]*換回業者、仍由業者經手的 1 件/) });
    // 關掉的期間再執行換手：一件都不換
    expect(await run('run')).toMatchObject({ code: 0, out: expect.stringContaining('由屋主接手 0 件') });
    expect(await handlers(leaseCaseId)).toHaveLength(3);

    // 計時器的開關是另一個
    expect(await run('disable', 'timer')).toMatchObject({ code: 0, out: expect.stringContaining('每日對帳的計時器：已關掉') });
    expect(await run('status')).toMatchObject({ code: 0, out: expect.stringContaining('換手：關掉。每日對帳的計時器：關掉。') });

    // 恢復
    expect(await run('enable', 'all')).toMatchObject({ code: 0 });
    expect(await run('run')).toMatchObject({ code: 0, out: expect.stringContaining('由屋主接手 1 件') });
    expect((await handlers(leaseCaseId)).at(-1)).toEqual(['屋主', 'mandate_ended']);

    // 用法錯誤
    expect(await run('disable', 'everything')).toMatchObject({ code: 2 });
    expect(await run('handover')).toMatchObject({ code: 2 });

    // 這個 repo 與部署紀錄是公開的：只印件數，不印任何編號
    expect(printed.join('\n')).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
  }, 120_000);

  it('全新的資料庫還沒有任何結構：部署前的件數查詢印一句說明，以 0 結束，不擋下第一次部署', async () => {
    const name = `handover_empty_${Math.random().toString(36).slice(2, 10)}`;
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name}`);
    } finally {
      await admin.end();
    }
    try {
      const url = new URL(adminUrl!);
      url.pathname = `/${name}`;
      expect(await cliOn(url.toString(), 'count')).toEqual({ code: 0, out: '資料庫還沒有案件的資料表，沒有案件會換手\n' });
    } finally {
      await dropTestDatabase(adminUrl!, name);
    }
  }, 60_000);
});
