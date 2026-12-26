import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { ABANDONED, WITHDRAW_FIRST, type Reply } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { CONSENT_BLOCKED, CONSENT_REFUSED, CONSENT_SENT, consentAbandoned, describeConsentAbandon, UNSIGNED, useConsentKit } from './consent-abandon-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'consent-abandon-')) };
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

// 放棄案件和附件二送簽的兩個交易真的重疊，真實 PostgreSQL 版（#1667）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);
const ABANDONING = /UPDATE org\.cases SET state/;
const WRITING_BACK = /UPDATE org\.documents SET status/;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeConsentAbandon('附件二送簽處理中放棄案件（真實 PostgreSQL）', open);

  describe('和重送附件二同時進行', () => {
    let pausable: PausableDriver;
    const s = useConsentKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });
    const someoneWaits = () => vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });

    describe.each(UNSIGNED)('契約書已簽完，$name', ({ how }) => {
      it('放棄先開始：重送等它提交，不成立並說明，不呼叫服務商', async () => {
        const d = await s.c.readyToResend(how);
        const [abandoned, sent] = await overlapping(s.db, pausable.pauseAfter(ABANDONING), () => s.c.abandon(d), () => s.c.resend(d));
        expect(abandoned).toEqual(ABANDONED);
        expect(sent).toEqual(CONSENT_REFUSED);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.c.stateOf(d)).toEqual(consentAbandoned());
      });

      it('放棄在準備好附件二之後才開始：重送在建立任務之前等它提交，不成立並說明，不呼叫服務商', async () => {
        const d = await s.c.readyToResend(how);
        const paused = pausable.pauseAfter(ABANDONING);
        let abandoning!: Promise<Reply>;
        const sending = s.c.resend(d, {
          afterRender: async () => {
            abandoning = s.c.abandon(d);
            abandoning.catch(() => {});
            await paused.reached;
          },
        });
        sending.catch(() => {});
        try {
          await someoneWaits();
        } finally {
          paused.resume();
        }
        expect(await sending).toEqual(CONSENT_REFUSED);
        expect(await abandoning).toEqual(ABANDONED);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.c.stateOf(d)).toEqual(consentAbandoned());
      });

      it('重送先開始，正在寫入「送簽處理中」：放棄等它提交後擋下，送簽成立', async () => {
        const d = await s.c.readyToResend(how);
        let abandoning!: Promise<Reply>;
        const [sent, blocked] = await overlapping(
          s.db,
          pausable.pauseAfter(/INSERT INTO org\.outbox/),
          // 服務商等放棄有了結果才回應，所以放棄一定落在送簽處理中
          () => s.c.resend(d, { during: async () => void (await abandoning) }),
          () => (abandoning = s.c.abandon(d)),
        );
        expect(blocked).toEqual(CONSENT_BLOCKED);
        expect(sent).toMatchObject({ status: 200 });
        expect(await s.c.stateOf(d)).toEqual(CONSENT_SENT);
        expect(createTaskHook.voided).toEqual([]);
      });

      it('重送先開始，正在寫回結果：放棄等它提交後擋下，說明要先撤回，送簽成立', async () => {
        const d = await s.c.readyToResend(how);
        const [sent, blocked] = await overlapping(s.db, pausable.pauseAfter(WRITING_BACK), () => s.c.resend(d), () => s.c.abandon(d));
        expect(sent).toMatchObject({ status: 200 });
        expect(blocked).toEqual(WITHDRAW_FIRST);
        expect(await s.c.stateOf(d)).toEqual(CONSENT_SENT);
      });

      it('中斷的重送晚回來時正在放棄：等它提交，送簽不成立，服務商的任務撤回', async () => {
        const d = await s.c.readyToResend(how);
        const paused = pausable.pauseAfter(ABANDONING);
        let abandoning!: Promise<Reply>;
        const sending = s.c.resend(d, {
          during: async () => {
            await s.c.startedAgo(d, 11);
            abandoning = s.c.abandon(d);
            abandoning.catch(() => {});
            await paused.reached;
          },
        });
        sending.catch(() => {});
        try {
          await someoneWaits();
        } finally {
          paused.resume();
        }
        expect(await sending).toEqual(CONSENT_REFUSED);
        expect(await abandoning).toEqual(ABANDONED);
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.c.stateOf(d)).toEqual(consentAbandoned(['failed']));
      });
    });

    it('中斷的那一次晚回來時，第二次重送正在寫回結果，接著撤回：兩邊不互等，撤回成立，第一次不成立', async () => {
      const d = await s.c.readyToResend();
      let writing!: PausedQuery;
      let second!: Promise<Reply>;
      const first = s.c.resend(d, {
        during: async () => {
          await s.c.startedAgo(d, 11);
          writing = pausable.pauseAfter(WRITING_BACK);
          second = s.c.resend(d);
          second.catch(() => {});
          await writing.reached;
        },
      });
      first.catch(() => {});
      let caseLocked: PausedQuery | undefined;
      let withdrawing: Promise<Reply> | undefined;
      try {
        // 第一次等第二次放開案件
        await someoneWaits();
        caseLocked = pausable.pauseAfter(/FROM org\.cases .*FOR NO KEY UPDATE/);
        writing.resume();
        expect(await second).toMatchObject({ status: 200 });
        // 第一次握著案件停住，撤回握著附件二等案件。第一次接著再等附件二，就會互等
        const stopped = await Promise.race([caseLocked.reached.then(() => true), first.then(() => false)]);
        withdrawing = s.c.end(d, await s.c.currentConsent(d), 'voided');
        withdrawing.catch(() => {});
        if (stopped) await someoneWaits();
      } finally {
        writing?.resume();
        caseLocked?.resume();
      }
      expect(await first).toMatchObject({ status: 409 });
      expect(await withdrawing).toMatchObject({ status: 200 });
      expect(await s.c.stateOf(d)).toMatchObject({ case: 'signing', consent: 'voided' });
    });

    it('兩個人同時重送，留下不是目前那一份的附件二在簽署中：放棄擋下並說明要先撤回；撤回之後能放棄', async () => {
      const d = await s.c.readyToResend();
      const sent = await overlapping(s.db, pausable.pauseAfter(/INSERT INTO org\.documents/), () => s.c.resend(d), () => s.c.resend(d));
      expect(sent.map((r) => r.status)).toEqual([200, 200]);
      const current = await s.c.currentConsent(d);
      const [older] = (await s.c.signingConsents(d)).filter((id) => id !== current);
      expect(older).toBeTruthy();
      expect(await s.c.end(d, current, 'declined')).toMatchObject({ status: 200 });

      expect(await s.c.abandon(d)).toEqual(WITHDRAW_FIRST);
      expect(await s.c.signingConsents(d)).toEqual([older]);
      expect(await s.c.end(d, older, 'voided')).toMatchObject({ status: 200 });
      expect(await s.c.abandon(d)).toEqual(ABANDONED);
      expect(await s.c.signingConsents(d)).toEqual([]);
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
