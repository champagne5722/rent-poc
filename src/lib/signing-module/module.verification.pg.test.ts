import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, vi } from 'vitest';
import { createContractSubscriber } from '../contract-signing';
import { getContract, setReviewDelivery } from '../contracts';
import { createLocalFileStore } from '../file-store/local-file-store';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import type { ContractFields } from '../types';
import type { SigningDb } from './db';
import { createSigningModule } from './module';
import { defineVerificationSuite } from './verification-suite';

// 簽署人驗證設定的模組層測試（#533）。真實 PostgreSQL 版，只在有 TEST_DATABASE_URL 時執行。
// PGlite 版是 module.verification.test.ts，兩邊共用 verification-suite.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('簽署人驗證設定（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  let dataDir: string;
  const orgA = newUlid();
  const partyA = newUlid();

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 6);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`SET ROLE app_owner; INSERT INTO control.orgs (id, name, kind) VALUES ('${orgA}', 'A', 'owner'); RESET ROLE`);
    // 審閱期（MIL-242）：交付日的填寫人要是真實的 party
    await dbh.owner.query(
      `SET ROLE app_owner; INSERT INTO control.parties (id, email, display_name) VALUES ('${partyA}', 'signing-verification-pg@example.com', '測試'); RESET ROLE`,
    );
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-verification-pg-'));
  });
  afterAll(async () => {
    await dbh.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  const db: SigningDb = {
    requestOrg: async () => ({ kind: 'org', orgId: orgA }),
    inOrg: (ctx, fn) => withTx(ctx, fn),
    inControl: (fn) => withTx({ kind: 'control' }, fn),
  };
  const FIELDS = { landlordName: '林房東', landlordEmail: 'l@example.com', tenantName: '王租客', tenantEmail: 't@example.com' } as ContractFields;

  defineVerificationSuite({
    moduleWith: (provider, options) =>
      createSigningModule({ provider, subscribers: { contract: createContractSubscriber() }, files: createLocalFileStore(dataDir), db, ...options }),
    async newDraft() {
      const id = newUlid();
      await inA((tx) =>
        tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), $2::jsonb)`, [id, JSON.stringify(FIELDS)]),
      );
      // 審閱期（MIL-242）：線上送簽要有交付日並滿三個曆日
      await withTx({ kind: 'org', orgId: orgA, partyId: partyA }, (tx) => setReviewDelivery(tx, id, '2026-01-01'));
      return { type: 'contract', id } as const;
    },
    statusOf: async (id) => (await inA((tx) => getContract(tx, id)))?.status,
    // 管理連線（超級使用者）能讀所有 schema，不經 RLS。只給測試觀察
    query: async (sql) => (await dbh.owner.query(sql)).rows as Record<string, unknown>[],
  });
});
