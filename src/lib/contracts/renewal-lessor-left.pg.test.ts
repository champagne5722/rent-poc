import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { DATA_DIR } from '@/lib/db';
import { pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { describeRenewalLessorLeft, LESSOR_LEFT, notSent, useRenewalKit, type LeaseSource } from './renewal-lessor-left-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'renewal-lessor-left-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
vi.mock('@/lib/signing-module/paper-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withPaperCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/paper-adapter')>()),
);
vi.mock('@/lib/contract-pdf', async (importOriginal) =>
  (await import('@/lib/contracts/after-render-hook-test-kit')).withAfterRenderHook(await importOriginal<typeof import('@/lib/contract-pdf')>()),
);

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// 送簽之前出租人或業者的簽署人離開組織，真實 PostgreSQL 版（#1783）。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRenewalLessorLeft('送簽之前簽署人離開組織（真實 PostgreSQL）', open);

  describe('移除出租人和送簽同時進行', () => {
    let pausable: PausableDriver;
    const s = useRenewalKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });

    it.each<LeaseSource>(['first', 'renewal'])('%s：送簽已檢查過、第一個交易還沒提交時移除成立：不互等，寫回結果之前再查到，送簽不成立，任務撤回', async (from) => {
      const { draft, lessor } = await s.r.prepared(from);
      const paused = pausable.pauseAfter(/INSERT INTO org\.outbox/);
      const sending = s.d.send(draft);
      sending.catch(() => {});
      try {
        await Promise.race([paused.reached, sending.then(() => Promise.reject(new Error('送簽沒有停在指定的查詢')))]);
        await s.r.leave(lessor);
      } finally {
        paused.resume();
      }
      expect(await sending).toEqual(LESSOR_LEFT);
      expect(createTaskHook.created).toHaveLength(1);
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(await s.d.stateOf(draft)).toEqual(notSent(['failed']));
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
