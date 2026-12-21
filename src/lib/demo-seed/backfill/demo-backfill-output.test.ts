// 補示範資料入口的輸出規則（#1091）：repo 與 Actions 的紀錄是公開的，失敗時只印例外類別與錯誤碼，不印例外訊息。
// 這個測試要 spawn scripts/demo-backfill.mjs，入口經 scripts/ts-hooks.mjs 載入 typescript，所以放在有安裝套件的 vitest，
// 不放在 skill-flow-tests 的 node:test（那個工作不安裝套件）。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/demo-backfill.mjs', import.meta.url));

describe('補示範資料入口的輸出', () => {
  it('連線失敗：只印例外類別與錯誤碼，不印連線字串、主機或密碼', () => {
    const result = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT], {
      env: { ...process.env, DATABASE_URL: 'postgres://demo_user:s3cret-pw@127.0.0.1:1/rentpoc', PG_POOL_MAX: '1' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const text = `${result.stdout}${result.stderr}`;
    expect(result.status).toBe(1);
    expect(text).toMatch(/補示範資料失敗：\w+（錯誤碼 ECONNREFUSED）/);
    expect(text).not.toMatch(/s3cret-pw|127\.0\.0\.1|demo_user|rentpoc/);
  }, 60_000);

  it('開門失敗：同樣只印例外類別與錯誤碼，不印專用身分的登入名稱', () => {
    const env = { ...process.env, BACKFILL_GATE_URL: 'postgres://robot%40some-project.iam@127.0.0.1:1/postgres', BACKFILL_DATABASE: '127.0.0.1:1/rentpoc' };
    const run = (script: string) => spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script], { env, encoding: 'utf8', timeout: 60_000 });
    const open = run(SCRIPT);
    const close = run(fileURLToPath(new URL('../../../../scripts/demo-backfill/seeder-login.mjs', import.meta.url)));
    expect([open.status, close.status]).toEqual([1, 1]);
    expect(open.stderr).toMatch(/補示範資料失敗：\w+（錯誤碼 ECONNREFUSED）/);
    expect(close.stderr).toMatch(/種子的登入收不回（錯誤碼 ECONNREFUSED）/);
    expect(`${open.stdout}${open.stderr}${close.stdout}${close.stderr}`).not.toMatch(/robot|some-project|127\.0\.0\.1/);
  }, 60_000);
});
