import { vi } from 'vitest';
import { setupRouteDb } from '../pg/route-test-kit';
import { describeTenantSwitch } from './tenant-switch-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

describeTenantSwitch('換承租人之後重新送簽（PGlite）', async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { orgId: kit.orgA, close: () => kit.close() };
});
