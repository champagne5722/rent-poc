import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { ABANDONED, type Draft, type Reply } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { CONSENT_REFUSED } from './consent-abandon-suite';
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
    /** 下一個交易開始之前做事。只執行一次。 */
    let beforeNextTx: (() => Promise<void>) | null = null;
    const s = useSendingKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      const { driver } = pausable;
      installTxDriver({
        close: () => driver.close(),
        async acquire() {
          const run = beforeNextTx;
          beforeNextTx = null;
          await run?.();
          return driver.acquire();
        },
      });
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

    // 後到的一方被簽署模組擋下之後，重讀案件來說明原因。前一位在它讀到一半時寫回結果（#1686）
    describe('後到的一方正在查原因，前一位寫回結果（#1686）', () => {
      type Outcome = 'sent' | 'refused' | 'declined';
      const READS = [
        { when: '剛讀完案件', at: /FROM org\.cases WHERE id/ },
        { when: '查過沒有附件二在簽，還沒查有沒有正在送', at: /document_type = 'sublease_consent' AND status = 'signing'/ },
      ];
      const OUTCOMES: { result: string; outcome: Outcome }[] = [
        { result: '送出成立', outcome: 'sent' },
        { result: '被服務商拒絕', outcome: 'refused' },
        { result: '送出成立，屋主馬上拒簽', outcome: 'declined' },
      ];

      /**
       * 後到的一方產生 PDF 之後，前一位才開始重送，停在服務商建立任務的期間，所以後到的一方一定被簽署模組擋下。
       * 它查原因時停在符合 `at` 的查詢之後，前一位寫回 `outcome`，再放行。回傳後到的一方的回應。
       * `at` 是 'blocked' 時，停在它剛撞到前一位的送簽、還沒離開簽署模組的那一刻。
       * `beforeReading` 在前一位寫回之後、後到的一方開始查原因之前執行，只搭配 'blocked'。
       */
      async function writeBackDuring(d: Draft, at: RegExp | 'blocked', outcome: Outcome, sendLate: (afterRender: () => Promise<void>) => Promise<Reply>, beforeReading?: () => Promise<void>): Promise<Reply> {
        let finish!: () => void;
        const finished = new Promise<void>((resolve) => (finish = resolve));
        let first!: Promise<Reply>;
        let blocked: PausedQuery | undefined;
        let reading: PausedQuery | undefined;
        const late = sendLate(async () => {
          await new Promise<void>((creating, reject) => {
            first = s.c.resend(d, {
              during: async () => {
                creating();
                await finished;
                if (outcome === 'refused') throw new Error('服務商拒絕');
              },
            });
            first.then(() => reject(new Error('前一位沒有停在建立任務的期間')), reject);
          });
          blocked = pausable.pauseAfter(/INSERT INTO org\.outbox/);
        });
        late.catch(() => {});
        // 後到的一方先結束代表它沒有走到那一條查詢，停下並印出回應
        const reached = async (paused: PausedQuery) => expect(await Promise.race([paused.reached.then(() => null), late])).toBeNull();
        try {
          await vi.waitFor(() => expect(blocked).toBeDefined(), { timeout: 20_000 });
          await reached(blocked!);
          if (at !== 'blocked') {
            reading = pausable.pauseAfter(at);
            blocked!.resume();
            await reached(reading);
          }
          finish();
          expect((await first).status === 200).toBe(outcome !== 'refused');
          if (outcome === 'declined') expect(await s.c.end(d, await s.c.currentConsent(d), 'declined')).toMatchObject({ status: 200 });
          // 後到的一方的下一個交易就是查原因
          beforeNextTx = beforeReading ?? null;
        } finally {
          finish();
          blocked?.resume();
          reading?.resume();
        }
        return late;
      }

      const CASES: { when: string; at: RegExp | 'blocked'; result: string; outcome: Outcome }[] = [
        // 這一刻後到的一方握著案件的鎖，前一位只有失敗寫得回來，成立要等它結束
        { when: '剛撞到前一位的送簽', at: 'blocked', result: '被服務商拒絕', outcome: 'refused' },
        ...READS.flatMap((read) => OUTCOMES.map((o) => ({ ...read, ...o }))),
      ];

      it.each(CASES)('兩個人同時重送，$when，前一位$result：後到的看到已經有人送出', async ({ at, outcome }) => {
        const d = await s.c.readyToResend();
        expect(await writeBackDuring(d, at, outcome, (afterRender) => s.c.resend(d, { afterRender }))).toEqual(ALREADY_SENT);
        expect(createTaskHook.created).toHaveLength(outcome === 'refused' ? 0 : 1);
        expect(await s.c.signingConsents(d)).toHaveLength(outcome === 'sent' ? 1 : 0);
        // 重新整理之後照現在的情況：沒有成立或已被拒簽時能重送
        expect((await s.c.resend(d)).status).toBe(outcome === 'sent' ? 409 : 200);
      }, 60_000);

      it.each(CASES)('和契約書一起送簽時同事重送，$when，同事$result：說明已經由其他人送出', async ({ at, outcome }) => {
        const d = await s.d.build.master_lease();
        const sent = await writeBackDuring(d, at, outcome, (beforeConsent) => s.sendBoth(d, { beforeConsent }));
        expect(sent).toMatchObject({ status: 200, body: { data: { consent_failure_code: 'consent_already_sent' } } });
        expect(await s.c.signingConsents(d)).toHaveLength(outcome === 'sent' ? 1 : 0);
      }, 60_000);

      it('被擋下之後、查原因之前，案件被放棄：說明案件已放棄，不說已經有人送出', async () => {
        const d = await s.c.readyToResend();
        let abandoned: Reply | undefined;
        const late = await writeBackDuring(d, 'blocked', 'refused', (afterRender) => s.c.resend(d, { afterRender }), async () => void (abandoned = await s.c.abandon(d)));
        expect(abandoned).toEqual(ABANDONED);
        expect(late).toEqual(CONSENT_REFUSED);
      }, 60_000);

      it('被擋下之後、查原因之前，契約書被撤回：說明契約書已撤回，不說已經有人送出', async () => {
        const d = await s.d.build.master_lease();
        let withdrawn: Reply | undefined;
        const late = await writeBackDuring(d, 'blocked', 'refused', (beforeConsent) => s.sendBoth(d, { beforeConsent }), async () => void (withdrawn = await s.d.withdraw(d)));
        expect(withdrawn).toMatchObject({ status: 200 });
        expect(late).toMatchObject(SOURCE_CHANGED);
      }, 60_000);
    });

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
