import fs from 'node:fs';
import { afterAll, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { describeRenewalLessorLeft } from './renewal-lessor-left-suite';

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

// 續約草稿送簽之前出租人離開組織，PGlite 版（#1783）。兩個交易真的重疊的案例在 renewal-lessor-left.pg.test.ts。
describeRenewalLessorLeft('續約草稿送簽之前出租人離開組織（PGlite）', async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});
