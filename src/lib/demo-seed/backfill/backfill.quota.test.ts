import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import { runMockSeed } from '../mock-data/seed/run';
import { runDemoBackfill, type BackfillReport } from './run';

// #1445：補示範資料把簽署中的文件改送點點簽沙盒時，遵守自動流程的門檻（AUTOMATION_TASK_THRESHOLD，12）。
// 情境：舊版示範站的簽署中文件掛在模擬服務商；點點簽沙盒往回 24 小時已有 20 個任務（或額度查不到）。
// 補資料不得撤回任何簽署中的任務，也不得改送：記成略過並寫原因，失敗數是 0。資料庫是 PGlite，點點簽用假的服務商。

const NOW = new Date();
const DAY = 86_400_000;

interface DsCall {
  path: string;
  method: string;
}

/** 假的點點簽沙盒。list 是任務清單的回應；null 代表查詢失敗。記下每一次請求。 */
function fakeSandbox(list: { created_at: number }[] | null, { overUsage = false } = {}) {
  const calls: DsCall[] = [];
  const request: DottedSignRequest = async (requestPath, init) => {
    const method = init?.method ?? 'GET';
    calls.push({ path: requestPath, method });
    if (requestPath.startsWith('/v1/sign_tasks/list')) {
      if (!list) throw new Error('點點簽 API /v1/sign_tasks/list 失敗（500）：{}');
      return { data: { total_pages: 1, current_page: 1, tasks: list } };
    }
    if (requestPath === '/v1/sign_tasks' && method === 'POST') {
      if (overUsage) throw new Error('點點簽 API /v1/sign_tasks 失敗（403）：{"error_code":403032,"error_message":"over task usage","error_key":"over_task_usage"}');
      return { data: { task_id: 9000 + calls.length } };
    }
    if (requestPath === '/v1/sign_tasks/void') return { data: {} };
    throw new Error(`假的點點簽不認得：${method} ${requestPath}`);
  };
  return { calls, provider: createDottedSignProvider({ request, clientSecret: 'test-secret', environment: 'sandbox', now: () => NOW }) };
}

const recent = (n: number) => Array.from({ length: n }, (_, i) => ({ created_at: Math.floor(NOW.getTime() / 1000) - (i + 1) * 60 }));

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;

async function mockInProgress(): Promise<number> {
  const orgs = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform')).rows);
  let n = 0;
  for (const org of orgs) {
    n += await withTx({ kind: 'org', orgId: org.id }, async (tx) => Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.sign_tasks WHERE org_id = current_setting('app.org_id', true) AND provider = 'mock' AND status = 'in_progress'`)).rows[0].n));
  }
  return n;
}

const quotaReasons = (report: BackfillReport) => Object.keys(report.skipped).filter((k) => k.includes('點點簽沙盒'));

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-backfill-quota-'));
  store = createLocalFileStore(storeRoot);
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() - DAY), store }, { skipAcceptance: true }));
  } finally {
    spy.mockRestore();
  }
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('補示範資料改送沙盒時遵守自動流程的門檻（#1445）', () => {
  it('沙盒往回 24 小時已有 20 個任務：不撤回、不改送，記成略過並寫原因，失敗數是 0', async () => {
    const before = await mockInProgress();
    expect(before).toBeGreaterThan(0);
    const { calls, provider } = fakeSandbox(recent(20));
    const report = await kit.asSeed(() => runDemoBackfill({ now: NOW, store, signingProvider: provider }));
    expect(calls.filter((c) => c.path === '/v1/sign_tasks/void')).toEqual([]);
    expect(calls.filter((c) => c.path === '/v1/sign_tasks' && c.method === 'POST')).toEqual([]);
    expect(report.failed).toBe(0);
    expect(report.rerouted).toEqual({ contract: 0, sublease_consent: 0 });
    const reasons = quotaReasons(report);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/已用 20 份/);
    expect(reasons[0]).toMatch(/門檻 12 份/);
    expect(reasons[0]).toMatch(/沒有撤回也沒有改送/);
    expect(report.skipped[reasons[0]]).toBeGreaterThan(0);
    expect(await mockInProgress()).toBe(before);
  }, 600_000);

  it('查不到額度時同樣不撤回、不改送，不當成額度足夠', async () => {
    const before = await mockInProgress();
    const { calls, provider } = fakeSandbox(null);
    const report = await kit.asSeed(() => runDemoBackfill({ now: new Date(NOW.getTime() + 60_000), store, signingProvider: provider }));
    expect(calls.filter((c) => c.path === '/v1/sign_tasks/void' || (c.path === '/v1/sign_tasks' && c.method === 'POST'))).toEqual([]);
    expect(report.failed).toBe(0);
    expect(quotaReasons(report)).toEqual(['查不到點點簽沙盒的任務額度，沒有撤回也沒有改送']);
    expect(await mockInProgress()).toBe(before);
  }, 600_000);

  it('查到額度足夠、送簽時才被點點簽以 over_task_usage 擋下：記成略過，失敗數是 0', async () => {
    const { calls, provider } = fakeSandbox([], { overUsage: true });
    const report = await kit.asSeed(() => runDemoBackfill({ now: new Date(NOW.getTime() + 120_000), store, signingProvider: provider }));
    expect(calls.some((c) => c.path === '/v1/sign_tasks' && c.method === 'POST')).toBe(true);
    expect(report.failed).toBe(0);
    expect(report.skipped['點點簽沙盒的任務額度已用完，合約留在草稿，下次補資料再送']).toBeGreaterThan(0);
  }, 600_000);
});
