import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import type { SigningDb } from './db';
import { defineCoOwnerConsentSuite } from './co-owner-consent-suite';
import { createMockProvider } from './mock-adapter';
import { createSigningModule } from './module';

// 簽署標的 co_owner_consent 與簽署人角色 co_owner（#536）。真實 PostgreSQL 版，只在有 TEST_DATABASE_URL 時執行。
// PGlite 版是 co-owner-consent.test.ts，兩邊共用 co-owner-consent-suite.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('簽署標的 co_owner_consent（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  let dataDir: string;
  const orgA = newUlid();

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`SET ROLE app_owner; INSERT INTO control.orgs (id, name, kind) VALUES ('${orgA}', 'A', 'owner'); RESET ROLE`);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-owner-consent-pg-'));
  });
  afterAll(async () => {
    await dbh.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  const db: SigningDb = {
    requestOrg: async () => ({ kind: 'org', orgId: orgA }),
    inOrg: (ctx, fn) => withTx(ctx, fn),
    inControl: (fn) => withTx({ kind: 'control' }, fn),
  };

  defineCoOwnerConsentSuite({
    moduleWith: (subscribers) =>
      createSigningModule({ provider: createMockProvider(), subscribers, files: createLocalFileStore(dataDir), db }),
    inOrg: inA,
    // 管理連線（超級使用者）能讀系統目錄與所有 schema，不經 RLS。只給測試觀察
    ownerQuery: async (sql, params) => (await dbh.owner.query(sql, params)).rows as Record<string, unknown>[],
    orgId: orgA,
  });
});
