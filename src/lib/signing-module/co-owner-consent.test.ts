import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { SigningDb } from './db';
import { defineCoOwnerConsentSuite } from './co-owner-consent-suite';
import { createMockProvider } from './mock-adapter';
import { createSigningModule } from './module';
import { unattendedOrg } from '../pg/with-tx';

// 簽署標的 co_owner_consent 與簽署人角色 co_owner（#536）。PGlite 版。
// 真實 PostgreSQL 版是 co-owner-consent.pg.test.ts，兩邊共用 co-owner-consent-suite.ts。

let kit: RouteDb;
let dataDir: string;

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-owner-consent-'));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const db = (): SigningDb => ({
  requestOrg: async () => unattendedOrg(kit.orgA),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
});

defineCoOwnerConsentSuite({
  moduleWith: (subscribers) =>
    createSigningModule({ provider: createMockProvider(), subscribers, files: createLocalFileStore(dataDir), db: db() }),
  inOrg: (fn) => withTx({ kind: 'org', orgId: kit.orgA }, fn),
  ownerQuery: (sql, params) =>
    kit.asOwner(async (owner) => (await owner.query(sql, params)).rows as Record<string, unknown>[]),
  get orgId() {
    return kit.orgA;
  },
});
