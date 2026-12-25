import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { DATA_DIR } from '@/lib/db';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { ABANDON_BLOCKED, ABANDONED, abandonedState, describeAbandonSending, expectWithdrawFirst, SEND_REFUSED, SENDS, SENT, useAbandonKit, WITHDRAW_FIRST, type Reply } from './abandon-sending-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'abandon-sending-')) };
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

// 放棄案件和合約送簽的兩個交易真的重疊，真實 PostgreSQL 版（#1664）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);
const ABANDONING = /UPDATE org\.cases SET state/;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeAbandonSending('合約送簽處理中放棄案件（真實 PostgreSQL）', open);

  describe('和送簽同時進行', () => {
    let pausable: PausableDriver;
    const s = useAbandonKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });

    describe.each(SENDS)('$name', ({ kind, method }) => {
      it('放棄先開始：送簽等它提交，不成立並說明，不呼叫服務商', async () => {
        const draft = await s.d.build[kind]();
        const [abandoned, sent] = await overlapping(s.db, pausable.pauseAfter(ABANDONING), () => s.d.abandon(draft), () => s.d.send(draft, { method }));
        expect(abandoned).toEqual(ABANDONED);
        expect(sent).toEqual(SEND_REFUSED);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(draft)).toEqual(abandonedState());
      });

      it('送簽先開始，正在寫入「送簽處理中」：放棄等它提交後擋下，送簽成立', async () => {
        const draft = await s.d.build[kind]();
        let abandoning!: Promise<Reply>;
        const [sent, blocked] = await overlapping(
          s.db,
          pausable.pauseAfter(/INSERT INTO org\.outbox/),
          // 服務商等放棄有了結果才回應，所以放棄一定落在送簽處理中
          () => s.d.send(draft, { method, during: async () => void (await abandoning) }),
          () => (abandoning = s.d.abandon(draft)),
        );
        expect(blocked).toEqual(ABANDON_BLOCKED);
        expect(sent).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(draft)).toEqual(SENT);
        expect(createTaskHook.voided).toEqual([]);
      });

      it('送簽先開始，正在寫回結果：放棄等它提交後擋下，說明要先撤回，送簽成立', async () => {
        const draft = await s.d.build[kind]();
        const [sent, blocked] = await overlapping(s.db, pausable.pauseAfter(/UPDATE org\.contracts\s+SET status/), () => s.d.send(draft, { method }), () => s.d.abandon(draft));
        expect(sent).toMatchObject({ status: 200 });
        expect(blocked).toMatchObject({ status: 409, body: { code: 'document_in_signing' } });
        expect(await s.d.stateOf(draft)).toEqual(SENT);
      });

      it('送出的不是案件目前的那一份，正在寫回結果：放棄等它提交後擋下，說明要先撤回，送簽成立；撤回之後能放棄', async () => {
        const source = await s.d.withdrawn(kind, method);
        const older = await s.d.copy(source);
        await s.d.copy(source);
        const [sent, blocked] = await overlapping(s.db, pausable.pauseAfter(/UPDATE org\.contracts\s+SET status/), () => s.d.send(older, { method }), () => s.d.abandon(older));
        expect(sent).toMatchObject({ status: 200 });
        expect(blocked).toEqual(WITHDRAW_FIRST);
        await s.d.withdrawAnnex(older);
        await expectWithdrawFirst(s.d, older);
      });

      it('中斷的送簽晚回來時正在放棄：等它提交，送簽不成立，服務商的任務撤回', async () => {
        const draft = await s.d.build[kind]();
        const paused = pausable.pauseAfter(ABANDONING);
        let abandoning!: Promise<Reply>;
        const sending = s.d.send(draft, {
          method,
          during: async () => {
            await s.d.startedAgo(draft, 11);
            abandoning = s.d.abandon(draft);
            abandoning.catch(() => {});
            await paused.reached;
          },
        });
        sending.catch(() => {});
        try {
          await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
        } finally {
          paused.resume();
        }
        expect(await sending).toEqual(SEND_REFUSED);
        expect(await abandoning).toEqual(ABANDONED);
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.stateOf(draft)).toEqual(abandonedState(['failed']));
      });
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
