import fs from 'node:fs';
import { afterAll, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { describeConsentSending } from './consent-sending-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'consent-sending-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
vi.mock('@/lib/sublease-consent/pdf', async (importOriginal) =>
  (await import('@/lib/sublease-consent/after-render-hook-test-kit')).withAfterConsentRenderHook(await importOriginal<typeof import('@/lib/sublease-consent/pdf')>()),
);

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// 附件二送簽的途中，契約書或附件二被同事動過，PGlite 版（#1672、#1673）。兩個交易真的重疊的案例在 consent-sending.pg.test.ts。
describeConsentSending('附件二送簽的途中被同事動過（PGlite）', async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});
