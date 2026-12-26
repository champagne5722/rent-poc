import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { DATA_DIR } from '@/lib/db';
import { overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { ABANDONED, SENDS, SENT, useAbandonKit, type Draft, type Reply } from './abandon-sending-suite';
import { COPY_WHILE_SENDING, COPY_WHILE_SIGNING, describeCurrentContractSending, NOT_SENT, notCurrent, OTHER_COMPLETED, otherOpen, SEND_CURRENT_INSTEAD, WITHDRAW_OTHER_FIRST } from './current-contract-sending-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'current-contract-sending-')) };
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

// 同一件案件只能送簽目前的那一份合約，真實 PostgreSQL 版（#1276）。只在有 TEST_DATABASE_URL 時執行。
// 複製、刪除、簽署結果和送簽的兩個交易真的重疊。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
// 兩邊互等時，資料庫會中止其中一個交易，route 回系統錯誤，下面的斷言就不成立。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);
/** 複製的最後一步：新草稿成為案件目前的那一份，還沒提交。 */
const REPOINTING = /INSERT INTO org\.case_documents/;
const STATUS_WRITTEN = /UPDATE org\.contracts\s+SET status/;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCurrentContractSending('只能送簽案件目前的那一份合約（真實 PostgreSQL）', open);

  describe('和送簽同時進行', () => {
    let pausable: PausableDriver;
    const s = useAbandonKit(async (): Promise<ConcurrentRouteDb> => {
      const db = await open();
      pausable = pausableDriver(db.driver);
      installTxDriver(pausable.driver);
      return db;
    });
    /** 複製成功的回應換成新草稿。 */
    const copiedDraft = (from: Draft, copied: Reply): Draft => {
      expect(copied).toMatchObject({ status: 201 });
      return { ...from, contractId: (copied.body.data as { id: string }).id };
    };
    /** 複製停在交易裡時執行 `sending`，等它卡在鎖上才讓複製提交。 */
    async function whileCopying(source: Draft, sending: (copyReached: () => Promise<void>) => Promise<Reply>): Promise<[Reply, Reply]> {
      let paused: PausedQuery | undefined;
      let copying!: Promise<Reply>;
      let reached!: () => void;
      const copyStopped = new Promise<void>((resolve) => (reached = resolve));
      const sent = sending(async () => {
        // 複製開始時才設停止點：包租的送簽備好附件二時也會寫案件的文件項目，太早設會停在送簽自己身上
        paused = pausable.pauseAfter(REPOINTING);
        copying = s.d.pressCopy(source);
        // 複製沒有停在指定的查詢就結束：停下並印出回應
        await Promise.race([paused.reached, copying.then((r) => Promise.reject(new Error(`複製先結束了：${JSON.stringify(r)}`)))]);
        reached();
      });
      sent.catch(() => {});
      try {
        // 送簽先結束代表它沒有走到複製，停下並印出回應
        expect(await Promise.race([copyStopped.then(() => null), sent])).toBeNull();
        // 複製停住之後，紙本的包租還要產生附件二的 PDF 才會等鎖
        await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 20_000 });
      } finally {
        paused?.resume();
      }
      return [await copying, await sent];
    }

    describe.each(SENDS)('$name', ({ kind, method }) => {
      it('複製先開始：按下送簽的那一份等它提交，不成立並說明，不呼叫服務商', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        const [copied, sent] = await overlapping(s.db, pausable.pauseAfter(REPOINTING), () => s.d.pressCopy(source), () => s.d.send(sending, { method }));
        expect(sent).toEqual(notCurrent(copiedDraft(source, copied), SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(sending)).toEqual(NOT_SENT);
      });

      it('產生 PDF 之後複製先開始：送簽在建立任務之前等它提交，不成立並說明，不呼叫服務商', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        const [copied, sent] = await whileCopying(source, (copyReached) => s.d.send(sending, { method, afterRender: copyReached }));
        expect(sent).toEqual(notCurrent(copiedDraft(source, copied), SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(sending)).toEqual(NOT_SENT);
      }, 60_000);

      it('送簽先開始，正在寫入「送簽處理中」：複製等它提交後擋下，送簽成立', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        let copying!: Promise<Reply>;
        const [sent, blocked] = await overlapping(
          s.db,
          pausable.pauseAfter(/INSERT INTO org\.outbox/),
          // 服務商等複製有了結果才回應，所以複製一定落在送簽處理中
          () => s.d.send(sending, { method, during: async () => void (await copying) }),
          () => (copying = s.d.pressCopy(source)),
        );
        expect(blocked).toEqual(COPY_WHILE_SENDING);
        expect(sent).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(sending)).toEqual(SENT);
        expect(await s.d.currentOf(sending)).toBe(sending.contractId);
      });

      it('送簽先開始，正在寫回結果：複製等它提交後擋下，說明要先撤回，送簽成立', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        const [sent, blocked] = await overlapping(s.db, pausable.pauseAfter(STATUS_WRITTEN), () => s.d.send(sending, { method }), () => s.d.pressCopy(source));
        expect(sent).toMatchObject({ status: 200 });
        expect(blocked).toEqual(COPY_WHILE_SIGNING);
        expect(await s.d.stateOf(sending)).toEqual(SENT);
        expect(await s.d.currentOf(sending)).toBe(sending.contractId);
      });

      it('中斷的送簽晚回來時正在複製：等它提交，送簽不成立，服務商的任務撤回', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        const [copied, sent] = await whileCopying(source, (copyReached) =>
          s.d.send(sending, {
            method,
            during: async () => {
              await s.d.startedAgo(sending, 11);
              await copyReached();
            },
          }),
        );
        expect(sent).toEqual(notCurrent(copiedDraft(source, copied), SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.stateOf(sending)).toEqual({ ...NOT_SENT, outbox: ['failed'] });
      }, 60_000);
    });

    it('正在刪除目前的草稿：較早的草稿送簽時等它提交，接替成目前的那一份，送簽成立', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      const older = await s.d.copy(source);
      const newest = await s.d.copy(source);
      const [discarded, sent] = await overlapping(s.db, pausable.pauseAfter(/DELETE FROM org\.contracts/), () => s.d.discard(newest), () => s.d.send(older));
      expect(discarded).toMatchObject({ status: 200 });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(older)).toEqual(SENT);
    });

    it('同時刪除兩份草稿：依序進行，兩份都刪掉，案件保留，能再複製並送簽', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      const older = await s.d.copy(source);
      const newest = await s.d.copy(source);
      const both = await overlapping(s.db, pausable.pauseAfter(/DELETE FROM org\.contracts/), () => s.d.discard(newest), () => s.d.discard(older));
      for (const result of both) expect(result).toMatchObject({ status: 200 });
      expect(await s.d.currentOf(source)).toBeNull();
      expect(await s.d.send(await s.d.copy(source))).toMatchObject({ status: 200 });
    });

    describe.each([
      { name: '還有較早的草稿', withOlder: true },
      { name: '只剩已撤回的合約', withOlder: false },
    ])('刪除目前的草稿和放棄案件同時發生，$name', ({ withOlder }) => {
      const drafts = async () => {
        const source = await s.d.withdrawn('self_managed_lease', 'online');
        if (withOlder) await s.d.copy(source);
        return { source, newest: await s.d.copy(source) };
      };

      it('刪除先開始：放棄等它提交，兩個都成立', async () => {
        const { source, newest } = await drafts();
        const [discarded, abandoned] = await overlapping(s.db, pausable.pauseAfter(/DELETE FROM org\.contracts/), () => s.d.discard(newest), () => s.d.abandon(newest));
        expect(discarded).toMatchObject({ status: 200 });
        expect(abandoned).toEqual(ABANDONED);
        expect((await s.d.stateOf(source)).case).toBe('aborted');
      });

      it('放棄先開始：刪除等它提交，不成立，草稿留著', async () => {
        const { newest } = await drafts();
        const [abandoned, discarded] = await overlapping(s.db, pausable.pauseAfter(/UPDATE org\.cases SET state/), () => s.d.abandon(newest), () => s.d.discard(newest));
        expect(abandoned).toEqual(ABANDONED);
        expect(discarded).toMatchObject({ status: 404 });
        expect(await s.d.stateOf(newest)).toMatchObject({ case: 'aborted', contract: 'draft' });
      });
    });

    // 既有資料才會有「一份在簽署中，另一份是草稿」。簽署結果鎖住簽署中的那一份再寫案件，送簽鎖住草稿再鎖案件，兩邊不等對方手上的列
    describe.each([
      { event: 'completed' as const, name: '完成' },
      { event: 'declined' as const, name: '拒簽' },
    ])('簽署結果「$name」和同一件案件的另一份送簽同時發生', ({ event }) => {
      it('結果先寫入、還沒提交：送簽不等它，照提交前的狀態擋下；結果照常寫入', async () => {
        const { sent, current } = await s.d.sentWithoutBeingCurrent('self_managed_lease', 'online');
        const paused = pausable.pauseAfter(STATUS_WRITTEN);
        const advancing = s.d.advance(sent, event);
        advancing.catch(() => {});
        try {
          await paused.reached;
          expect(await s.d.send(current)).toEqual(otherOpen(sent, WITHDRAW_OTHER_FIRST));
        } finally {
          paused.resume();
        }
        expect(await advancing).toMatchObject({ status: 200, body: { data: { status: event } } });
        expect(await s.d.stateOf(current)).toEqual(NOT_SENT);
      });

      it('送簽先鎖住草稿：結果不等它，先寫入；送簽照結果判斷', async () => {
        const { sent, current } = await s.d.sentWithoutBeingCurrent('self_managed_lease', 'online');
        const paused = pausable.pauseAfter(/FROM org\.contracts WHERE id = \$1[^;]*FOR UPDATE/);
        const sending = s.d.send(current);
        sending.catch(() => {});
        try {
          await paused.reached;
          expect(await s.d.advance(sent, event)).toMatchObject({ status: 200, body: { data: { status: event } } });
        } finally {
          paused.resume();
        }
        if (event === 'completed') {
          expect(await sending).toEqual(otherOpen(sent, OTHER_COMPLETED));
          expect(await s.d.stateOf(current)).toEqual(NOT_SENT);
        } else {
          expect(await sending).toMatchObject({ status: 200 });
          expect(await s.d.stateOf(current)).toEqual(SENT);
        }
      });
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
