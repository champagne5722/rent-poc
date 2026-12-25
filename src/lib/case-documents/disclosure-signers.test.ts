import fs from 'node:fs';
import { afterAll, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { describeDisclosureSigners } from './disclosure-signers-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'disclosure-signers-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
vi.mock('@/lib/case-documents/disclosure-pdf', async (importOriginal) =>
  (await import('@/lib/case-documents/after-read-hook-test-kit')).withAfterReadHook(await importOriginal<typeof import('@/lib/case-documents/disclosure-pdf')>()),
);

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// 送簽處理中換簽署人、放棄案件或刪除租約草稿，PGlite 版（#1654）。兩個交易真的重疊的案例在 disclosure-signers.pg.test.ts。
describeDisclosureSigners('不動產說明書送簽處理中換簽署人（PGlite）', async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});
