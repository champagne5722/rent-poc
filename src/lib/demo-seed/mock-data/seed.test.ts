import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { runMockSeed } from './seed/run';

// 示範資料寫入（#856）：連跑兩次，第二次不新增任何資料。資料庫是 PGlite（app_rw，RLS 生效）。

const NOW = new Date('2026-12-17T10:00:00+08:00');

let kit: RouteDb;
let storeRoot: string;
beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-'));
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('runMockSeed', () => {
  it('第一層與第二層：帳號、組織、執業人員、物件、核對與租賃單位', async () => {
    const store = createLocalFileStore(storeRoot);
    const first = await runMockSeed({ now: NOW, store }, { upTo: 'rental_units' });
    expect(first.some((s) => s.result === 'created')).toBe(true);
    const second = await runMockSeed({ now: new Date(NOW.getTime() + 60_000), store }, { upTo: 'rental_units' });
    expect(second.every((s) => s.result === 'exists')).toBe(true);
    const n = await kit.asOwner(async (db) => {
      const q = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
      return {
        users: await q('SELECT count(*)::int AS n FROM control.users'),
        orgs: await q('SELECT count(*)::int AS n FROM control.orgs WHERE NOT is_platform'),
        licenses: await q("SELECT count(*)::int AS n FROM registry.practice_licenses WHERE state = 'verified'"),
        employments: await q("SELECT count(*)::int AS n FROM registry.practitioner_employments WHERE state = 'verified'"),
        pendingEmployments: await q("SELECT count(*)::int AS n FROM registry.practitioner_employments WHERE state <> 'verified'"),
        establishedAnchors: await q('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL'),
        holdings: await q('SELECT count(*)::int AS n FROM registry.live_holdings'),
      };
    });
    // 規格的 27 個可登入帳號（代辦帳號不建）、11 個組織加測試用的 2 個、6 個業別、8 位任職核對通過加 1 位待核對
    expect(n).toMatchObject({ users: 27, orgs: 13, licenses: 6, employments: 8, pendingEmployments: 1 });
    // 規格有 18 個已成立的物件，代辦帳號的 RE-14 在申請流程建立，這一層是 17 個
    expect(n.establishedAnchors).toBe(17);
    expect(n.holdings).toBeGreaterThanOrEqual(17);
  }, 120_000);
});
