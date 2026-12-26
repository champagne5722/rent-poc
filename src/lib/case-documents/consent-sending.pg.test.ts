import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import type { Reply } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { ALREADY_SENT, describeConsentSending, SOURCE_CHANGED, useSendingKit } from './consent-sending-suite';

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

// 附件二送簽的途中，契約書或附件二被同事動過，兩個交易真的重疊的版本（#1672、#1673）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeConsentSending('附件二送簽的途中被同事動過（真實 PostgreSQL）', open);

  describe('兩個交易真的重疊', () => {
    let pausable: PausableDriver;
    const s = useSendingKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });
    const someoneWaits = () => vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 20_000 });

    it('兩個人同時按重送：後到的等前一位備好草稿，只成立一份，屋主只收到一份邀請，另一位看到已經有人送出', async () => {
      const d = await s.c.readyToResend();
      const sent = await overlapping(s.db, pausable.pauseAfter(/INSERT INTO org\.documents/), () => s.c.resend(d), () => s.c.resend(d));
      expect(sent.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(sent.find((r) => r.status === 409)).toEqual(ALREADY_SENT);
      expect(createTaskHook.created).toHaveLength(1);
      expect(await s.c.signingConsents(d)).toEqual([await s.c.currentConsent(d)]);
    }, 60_000);

    it.each([
      { name: '開始建立任務之前', at: 'beforeConsent' as const, tasks: 1 },
      { name: '寫回結果之前', at: 'duringConsent' as const, tasks: 2 },
    ])('附件二$name，同事正在撤回契約書：等它提交，附件二不成立並說明', async ({ at, tasks }) => {
      const d = await s.d.build.master_lease();
      let paused: ReturnType<PausableDriver['pauseAfter']> | undefined;
      let withdrawing!: Promise<Reply>;
      let started!: () => void;
      const withdrawStopped = new Promise<void>((resolve) => (started = resolve));
      const sending = s.sendBoth(d, {
        [at]: async () => {
          paused = pausable.pauseAfter(/UPDATE org\.cases SET state/);
          withdrawing = s.d.withdraw(d);
          withdrawing.catch(() => {});
          await paused.reached;
          started();
        },
      });
      sending.catch(() => {});
      try {
        // 送簽先結束代表它沒有走到附件二，停下並印出回應
        expect(await Promise.race([withdrawStopped.then(() => null), sending])).toBeNull();
        await someoneWaits();
      } finally {
        paused?.resume();
      }
      expect(await withdrawing).toMatchObject({ status: 200 });
      expect(await sending).toMatchObject(SOURCE_CHANGED);
      expect(createTaskHook.created).toHaveLength(tasks);
      expect(await s.c.signingConsents(d)).toEqual([]);
    }, 60_000);

    it('附件二正在寫回結果，同事撤回契約書：撤回等它提交，兩邊不互等；附件二的內容和它的契約書相同', async () => {
      const d = await s.d.build.master_lease();
      let paused: ReturnType<PausableDriver['pauseAfter']> | undefined;
      const sending = s.sendBoth(d, { duringConsent: async () => void (paused = pausable.pauseAfter(/UPDATE org\.documents SET status/)) });
      sending.catch(() => {});
      let withdrawing!: Promise<Reply>;
      try {
        await vi.waitFor(() => expect(paused).toBeDefined(), { timeout: 20_000 });
        expect(await Promise.race([paused!.reached.then(() => null), sending])).toBeNull();
        withdrawing = s.d.withdraw(d);
        withdrawing.catch(() => {});
        await someoneWaits();
      } finally {
        paused?.resume();
      }
      expect(await sending).toMatchObject({ status: 200 });
      expect(await withdrawing).toMatchObject({ status: 200 });
      expect(await s.stored(d)).toMatchObject({ source: d.contractId, status: 'signing' });
    }, 60_000);
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
