import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createContractSubscriber } from '../contract-signing';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import { getContract } from '../contracts';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { ContractFields } from '../types';
import type { SigningDb } from './db';
import { createSigningModule } from './module';
import { defineVerificationSuite } from './verification-suite';
import { unattendedOrg } from '../pg/with-tx';

// 簽署人驗證設定的模組層測試（#533）。PGlite 版。真實 PostgreSQL 版是 module.verification.pg.test.ts，兩邊共用 verification-suite.ts。

let kit: RouteDb;
let dataDir: string;

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-verification-'));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  pageSize: { width: 595.28, height: 841.89 },
} as unknown as ContractFields;

const db: SigningDb = {
  requestOrg: async () => unattendedOrg(kit.orgA),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
};

defineVerificationSuite({
  moduleWith: (provider, options) =>
    createSigningModule({ provider, subscribers: { contract: createContractSubscriber() }, files: createLocalFileStore(dataDir), db, ...options }),
  async newDraft() {
    const id = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`INSERT INTO org.contracts (id, org_id, status, fields) VALUES ($1, current_setting('app.org_id', true), 'draft', $2::jsonb)`, [id, JSON.stringify(FIELDS)]),
    );
    await deliverContractAs(kit.orgA, id);
    return { type: 'contract', id } as const;
  },
  statusOf: async (id) => (await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => getContract(tx, id)))?.status,
  // 擁有者身分（app_owner）看不到 audit 的表，所以換回連線的預設角色（超級使用者）。只給測試觀察
  query: (sql) =>
    kit.asOwner(async (pg) => {
      await pg.exec('RESET ROLE');
      return (await pg.query<Record<string, unknown>>(sql)).rows;
    }),
});
