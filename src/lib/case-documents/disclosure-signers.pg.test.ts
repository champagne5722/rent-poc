import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { OLD_FILE, OTHER_BROKER, SENDING_BLOCKED, useDisclosureKit, type Reply } from './disclosure-sending-suite';
import { describeDisclosureSigners, SIGNER_CHANGES, UNCHANGED } from './disclosure-signers-suite';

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

// 換簽署人、放棄案件或刪除租約草稿，和送簽的兩個交易真的重疊，真實 PostgreSQL 版（#1654）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeDisclosureSigners('不動產說明書送簽處理中換簽署人（真實 PostgreSQL）', open);

  describe('和送簽同時進行', () => {
    let pausable: PausableDriver;
    const s = useDisclosureKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });

    const overlap = <A, B>(paused: PausedQuery, first: () => Promise<A>, second: () => Promise<B>) => overlapping(s.db, paused, first, second);

    it('中斷的那一次晚回來時，第二次送簽的任務正在撤回：兩邊不互等，撤回成立，第一次不成立', async () => {
      const lease = await s.d.readyToSend();
      let withdrawing!: Promise<Reply>;
      let voiding!: PausedQuery;
      let entered!: () => void;
      const midVoid = new Promise<void>((resolve) => (entered = resolve));
      const sending = s.d.send(lease, {
        during: async () => {
          await s.d.startedAgo(lease, 11);
          expect(await s.d.send(lease)).toMatchObject({ status: 200 });
          voiding = pausable.pauseAfter(/UPDATE org\.documents SET status/);
          withdrawing = s.d.withdraw(lease);
          await voiding.reached;
          entered();
        },
      });
      sending.catch(() => {});
      try {
        await Promise.race([midVoid, sending]);
        // 第一次不必等撤回就結束。互等的寫法會先卡在鎖上，放行之後資料庫中止其中一邊，下面的斷言就不成立
        await Promise.race([sending, vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 10_000 })]);
      } finally {
        voiding?.resume();
      }
      expect(await withdrawing).toMatchObject({ status: 200 });
      expect(await sending).toMatchObject({ status: 409 });
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'voided' });
    });

    it('送簽正在寫回結果時，兩個改派同時送出：兩個都擋下，經紀人不變', async () => {
      const lease = await s.d.readyToSend();
      const writing = pausable.pauseAfter(/UPDATE org\.documents SET status/);
      const sending = s.d.send(lease);
      sending.catch(() => {});
      const changing: Promise<Reply>[] = [];
      try {
        await Promise.race([writing.reached, sending.then(() => Promise.reject(new Error('送簽沒有停在寫回結果')))]);
        // 第一個改派等送簽，第二個等第一個。第一個被擋下之後，第二個才寫席位，這時不動產說明書已在簽署中
        for (const waiting of [1, 2]) {
          const change = s.d.assignBroker(lease, OTHER_BROKER);
          change.catch(() => {});
          changing.push(change);
          await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBe(waiting), { timeout: 5000 });
        }
      } finally {
        writing.resume();
      }
      expect(await sending).toMatchObject({ status: 200 });
      expect(await Promise.all(changing)).toEqual([SENDING_BLOCKED, SENDING_BLOCKED]);
      expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
    });

    it('中斷的那一次晚回來時，第二次送簽正在寫回結果，接著撤回：第一次不鎖案件就結束，和撤回不互等', async () => {
      const lease = await s.d.readyToSend();
      let writing!: PausedQuery;
      let second!: Promise<Reply>;
      const first = s.d.send(lease, {
        during: async () => {
          await s.d.startedAgo(lease, 11);
          writing = pausable.pauseAfter(/UPDATE org\.documents SET status/);
          second = s.d.send(lease);
          second.catch(() => {});
          await writing.reached;
        },
      });
      first.catch(() => {});
      let caseLocked: PausedQuery | undefined;
      let withdrawing: Promise<Reply> | undefined;
      try {
        // 第一次等第二次放開合約
        await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
        caseLocked = pausable.pauseAfter(/FROM org\.cases .*FOR NO KEY UPDATE/);
        writing.resume();
        expect(await second).toMatchObject({ status: 200 });
        // 互等的寫法會停在這裡：第一次握著案件，接著要等撤回握著的不動產說明書
        const stopped = await Promise.race([caseLocked.reached.then(() => true), first.then(() => false)]);
        withdrawing = s.d.withdraw(lease);
        withdrawing.catch(() => {});
        if (stopped) await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
      } finally {
        writing?.resume();
        caseLocked?.resume();
      }
      expect(await first).toMatchObject({ status: 409, body: { error: '簽署標的或服務商任務編號已有簽署任務' } });
      expect(await withdrawing).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'voided' });
    });

    describe.each(SIGNER_CHANGES)('$name', (change) => {
      it('修改先開始：送簽等它提交，不呼叫服務商，說明是哪一種改變', async () => {
        const lease = await s.d.readyToSend();
        const [changed, sent] = await overlap(pausable.pauseAfter(change.pause), () => change.run(s.d, lease), () => s.d.send(lease));
        expect(changed).toMatchObject({ status: 200 });
        expect(sent).toEqual({ ...change.refused, sentFile: null });
        expect(await s.d.leaseOf(lease)).toMatchObject(change.after);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: [] });
      });

      it('送簽先開始，正在寫入「送簽處理中」：修改等它提交後擋下，送簽成立', async () => {
        const lease = await s.d.readyToSend();
        let changing!: Promise<Reply>;
        const [sent, changed] = await overlap(
          pausable.pauseAfter(/INSERT INTO org\.outbox/),
          // 服務商等修改有了結果才回應，所以修改一定落在送簽處理中
          () => s.d.send(lease, { during: async () => void (await changing) }),
          () => (changing = change.run(s.d, lease)),
        );
        expect(changed).toEqual(SENDING_BLOCKED);
        expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
        expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
      });

      it('送簽先開始，正在寫回結果：修改等它提交後擋下，送簽成立', async () => {
        const lease = await s.d.readyToSend();
        const [sent, changed] = await overlap(pausable.pauseAfter(/UPDATE org\.documents SET status/), () => s.d.send(lease), () => change.run(s.d, lease));
        expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
        expect(changed).toMatchObject({ status: 409, body: { code: change.lateCode } });
        expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done'] });
      });

      it('中斷的送簽晚回來時正在修改：等它提交，送簽不成立，服務商的任務撤回', async () => {
        const lease = await s.d.readyToSend();
        const paused = pausable.pauseAfter(change.pause);
        let changing!: Promise<Reply>;
        const sending = s.d.send(lease, {
          during: async () => {
            await s.d.startedAgo(lease, 11);
            changing = change.run(s.d, lease);
            await paused.reached;
          },
        });
        try {
          await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
        } finally {
          paused.resume();
        }
        expect(await sending).toEqual({ ...change.refused, sentFile: OLD_FILE });
        expect(await changing).toMatchObject({ status: 200 });
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(createTaskHook.voided).toHaveLength(1);
        expect(await s.d.leaseOf(lease)).toMatchObject(change.after);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: ['failed'] });
      });
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
