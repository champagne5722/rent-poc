import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { describeDisclosureSending, NEW_FILE, OLD_FILE, SEND_REFUSED, SENDING_BLOCKED, uploadedFiles, UPLOADED, useDisclosureKit, type Reply } from './disclosure-sending-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'disclosure-sending-')) };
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

// 換說明書的檔案與送簽的兩個交易真的重疊，真實 PostgreSQL 版（#1641）。只在有 TEST_DATABASE_URL 時執行。
// 兩邊都從使用者的入口（route）走。先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。
const adminUrl = process.env.TEST_DATABASE_URL;
const open = () => setupPgRouteDb(adminUrl!, 4);

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeDisclosureSending('不動產說明書送簽處理中換檔案（真實 PostgreSQL）', open);

  describe('換檔案與送簽同時進行', () => {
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

    it('換檔案先開始：送簽等它提交，不呼叫服務商，說明檔案換過', async () => {
      const lease = await s.d.readyToSend();
      const [uploaded, sent] = await overlap(pausable.pauseAfter(/submit_property_disclosure/), () => s.d.upload(lease, NEW_FILE), () => s.d.send(lease));
      expect(uploaded).toEqual(UPLOADED);
      expect(sent).toEqual({ ...SEND_REFUSED, sentFile: null });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'draft', keptFile: NEW_FILE, outbox: [] });
    });

    it('送簽先開始，正在寫入「送簽處理中」：換檔案等它提交後擋下，送簽成立', async () => {
      const lease = await s.d.readyToSend();
      const before = uploadedFiles();
      let uploading!: Promise<Reply>;
      const [sent, uploaded] = await overlap(
        pausable.pauseAfter(/INSERT INTO org\.outbox/),
        // 服務商等換檔案有了結果才回應，所以換檔案一定落在送簽處理中
        () => s.d.send(lease, { during: async () => void (await uploading) }),
        () => (uploading = s.d.upload(lease, NEW_FILE)),
      );
      expect(uploaded).toEqual(SENDING_BLOCKED);
      expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
      expect(uploadedFiles(), '擋下的檔案不留在儲存區').toBe(before);
    });

    it('送簽先開始，正在寫回結果：換檔案等它提交，說明已在簽署中', async () => {
      const lease = await s.d.readyToSend();
      const [sent, uploaded] = await overlap(pausable.pauseAfter(/UPDATE org\.documents SET status/), () => s.d.send(lease), () => s.d.upload(lease, NEW_FILE));
      expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
      expect(uploaded).toMatchObject({ status: 409, body: { code: 'wrong_state' } });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
    });

    it('中斷的送簽晚回來時正在換檔案：等它提交，送簽不成立，服務商的任務撤回', async () => {
      const lease = await s.d.readyToSend();
      const upload = pausable.pauseAfter(/submit_property_disclosure/);
      let uploading!: Promise<Reply>;
      const sending = s.d.send(lease, {
        during: async () => {
          await s.d.startedAgo(lease, 11);
          uploading = s.d.upload(lease, NEW_FILE);
          await upload.reached;
        },
      });
      try {
        await vi.waitFor(async () => expect(await s.db.lockWaiters!()).toBeGreaterThan(0), { timeout: 5000 });
      } finally {
        upload.resume();
      }
      expect(await sending).toEqual({ ...SEND_REFUSED, sentFile: OLD_FILE });
      expect(await uploading).toEqual(UPLOADED);
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(createTaskHook.voided).toHaveLength(1);
      expect(await s.d.stateOf(lease)).toEqual({ status: 'draft', keptFile: NEW_FILE, outbox: ['failed'] });
    });
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
