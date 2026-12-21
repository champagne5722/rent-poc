import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { actAsContext, setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { loadCaseListNext } from './load';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
vi.mock('../current-request-context', async () => ({
  requestContext: (await import('./../pg/route-test-kit')).stubRequestContext,
}));

// 案件列表的資料載入（#987）：資料只來自資料庫，示範資料開著也不併入示範列。
const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'case-list-load-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }, { upTo: 'cases_downstream' }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function actAsDemo(email: string) {
  const who = await kit.asOwner(async (db) =>
    (await db.query<{ party_id: string; org_id: string; user_id: string }>(
      `SELECT u.party_id, u.id AS user_id, m.org_id FROM control.users u JOIN control.parties p ON p.id = u.party_id JOIN control.org_memberships m ON m.user_id = u.id WHERE p.email = $1 ORDER BY m.id LIMIT 1`,
      [email],
    )).rows[0],
  );
  actAsContext({ kind: 'org', orgId: who.org_id, partyId: who.party_id, userId: who.user_id, role: 'admin', hasPracticeEntity: false, requestId: 'test' });
}

describe('loadCaseListNext：資料只來自資料庫（#987）', () => {
  it('示範資料開著、登入的是示範帳號時，列表只有資料庫的案件，沒有示範列也沒有示範列數', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    try {
      await actAsDemo('a.admin@example.com');
      const result = await loadCaseListNext(NOW);
      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect(Object.keys(result)).toEqual(['kind', 'rows']);
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows.every((r) => !('source' in r))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('不是組織身分時回沒有權限', async () => {
    actAsContext({ kind: 'party', userId: 'u', partyId: 'p', requestId: 'test' });
    expect(await loadCaseListNext(NOW)).toEqual({ kind: 'forbidden' });
  });
});
