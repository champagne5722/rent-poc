import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';

// 0440（#1137）：新草稿的簽署方式從「還沒選」開始，migration 之前就存在的草稿維持原本的值。
// 先套到 0440 的前一個檔、寫入舊草稿，再套 0440，和正式環境升級的順序相同。

const FILE = '0440_signing_method_unchosen.sql';
const orgId = newUlid();
const before = { online: newUlid(), paper: newUlid(), completed: newUlid() };
let db: PGlite;
let partial: string;

const insert = (id: string, columns = '', values = '') =>
  db.exec(`INSERT INTO org.contracts (id, org_id, fields${columns}) VALUES ('${id}', '${orgId}', '{}'::jsonb${values})`);
const methodOf = async (id: string) => (await db.query<{ signing_method: string | null }>('SELECT signing_method FROM org.contracts WHERE id = $1', [id])).rows[0].signing_method;

beforeAll(async () => {
  partial = mkdtempSync(path.join(tmpdir(), 'migrations-before-0440-'));
  for (const name of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql') && n < FILE)) cpSync(path.join(MIGRATIONS_DIR, name), path.join(partial, name));
  db = new PGlite();
  await db.waitReady;
  await migrate(db, { dir: partial, runAs: 'app_owner' });
  await db.exec(`INSERT INTO control.orgs (id, name) VALUES ('${orgId}', '甲')`);
  await insert(before.online);
  await insert(before.paper, ', signing_method', `, 'paper'`);
  await insert(before.completed, ', status', `, 'completed'`);
  expect(await migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' })).toContain(FILE);
});
afterAll(async () => {
  await db.close();
  rmSync(partial, { recursive: true, force: true });
});

describe('0440 簽署方式的「還沒選」', () => {
  it('之前就存在的合約維持 online 或 paper', async () => {
    expect(await methodOf(before.online)).toBe('online');
    expect(await methodOf(before.paper)).toBe('paper');
    expect(await methodOf(before.completed)).toBe('online');
  });

  it('之後建立的草稿沒有預設值，是「還沒選」', async () => {
    const id = newUlid();
    await insert(id);
    expect(await methodOf(id)).toBeNull();
  });

  it('有值時仍只收 online 與 paper', async () => {
    await expect(insert(newUlid(), ', signing_method', `, 'fax'`)).rejects.toThrow(/contracts_signing_method_valid/);
  });
});
