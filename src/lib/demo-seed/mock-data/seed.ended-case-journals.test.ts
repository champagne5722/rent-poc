import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { MIGRATIONS_DIR } from '../../pg/test-harness';
import type { SeedStepResult } from './seed/ctx';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// #1781：示範種子和「已結束的案件不再有新的帳」相容：入帳沒有因此少寫，盤點的 SQL 對這份資料數得出來。
// 這裡數的是種子剛寫的資料，資料庫已經有 0625 的規則。它不能證明示範站現有的資料有幾筆不符，不得當成部署放行的依據；
// 那個數字要看部署時 0626 印出的筆數。

let kit: RouteDb;
let storeRoot: string;
let steps: SeedStepResult[];

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-ended-case-'));
  steps = await kit.asSeed(() => runMockSeedWith(createSeedCtx({ now: new Date(), store: createLocalFileStore(storeRoot) })));
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('示範種子與已結束案件的規則（#1781）', () => {
  it('沒有任何一步因為案件已結束而少寫帳', () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter((s) => /case_ended|ledger_journals_case_not_ended|這筆錢沒有記進去/.test(s.reason ?? ''))).toEqual([]);
  });

  it('盤點數得到種子的已結束案件，結案之後才寫入的是 0 筆', async () => {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0626_ended_case_journal_inventory.sql'), 'utf8');
    const notices: string[] = [];
    await kit.asOwner((db) => db.exec(`BEGIN;\n${sql}\nCOMMIT;`, { onNotice: (n) => void notices.push(n.message ?? '') }));
    const [total, before, after, unknown] = notices.map((n) => Number(/ (\d+) 筆/.exec(n)?.[1]));
    // 控制組：種子真的有已結束而且有帳的案件，0 筆不是因為沒有資料
    expect(total).toBeGreaterThan(0);
    expect(after).toBe(0);
    expect(before + unknown).toBe(total);
  });
});
