import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { OLD_FILE, SENDING_BLOCKED, useDisclosureKit, type Reply } from './disclosure-sending-suite';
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

// 換簽的人、放棄案件或刪除租約草稿，和送簽的兩個交易真的重疊，真實 PostgreSQL 版（#1654）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);

/** 修改的一方停在哪一條查詢之後，與送簽已經寫回結果時看到的說明。 */
const PAUSE_AND_LATE: Record<string, { pause: RegExp; code: string }> = {
  改承租人的姓名: { pause: /UPDATE org\.contracts SET fields/, code: 'disclosure_locked' },
  '改承租人的 Email': { pause: /UPDATE org\.contracts SET fields/, code: 'disclosure_locked' },
  '改出租人的 Email': { pause: /UPDATE org\.contracts SET fields/, code: 'disclosure_locked' },
  改派經紀人: { pause: /org\.assign_broker/, code: 'disclosure_sending' },
  放棄案件: { pause: /UPDATE org\.cases SET state/, code: 'document_in_signing' },
  刪除租約草稿: { pause: /DELETE FROM org\.contracts/, code: 'document_in_signing' },
};

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeDisclosureSigners('不動產說明書送簽處理中換簽的人（真實 PostgreSQL）', open);

  describe('和送簽同時進行', () => {
    let pausable: PausableDriver;
    const s = useDisclosureKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });

    /** 先到的停在交易裡，後到的卡在鎖上之後，放行先到的。 */
    async function overlap<A, B>(paused: PausedQuery, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
      const running = first();
      running.catch(() => {}); // 斷言之前就失敗時，不當成沒人處理的例外
      try {
        await Promise.race([paused.reached, running.then(() => Promise.reject(new Error('先到的一方沒有停在指定的查詢')))]);
        const waiting = second();
        waiting.catch(() => {});
        await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
        paused.resume();
        return await Promise.all([running, waiting]);
      } finally {
        paused.resume();
      }
    }

    describe.each(SIGNER_CHANGES)('$name', (change) => {
      const { pause, code } = PAUSE_AND_LATE[change.name];

      it('修改先開始：送簽等它提交，不呼叫服務商，說明是哪一種改變', async () => {
        const lease = await s.d.readyToSend();
        const [changed, sent] = await overlap(pausable.pauseAfter(pause), () => change.run(s.d, lease), () => s.d.send(lease));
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
        expect(changed).toMatchObject({ status: 409, body: { code } });
        expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done'] });
      });

      it('中斷的送簽晚回來時正在修改：等它提交，送簽不成立，服務商的任務撤回', async () => {
        const lease = await s.d.readyToSend();
        const paused = pausable.pauseAfter(pause);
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
