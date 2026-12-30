import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type ControlTx, type WithTx } from './with-tx';

// MIL-86：control.inbox_messages 與 control.timer_fires。約束都從外部（app_rw）觀察。
// 權限與例外清單的一致性由 rls-penetration.test.ts 的「control 表的例外清單」檢查。

describe('inbox 與計時器冪等紀錄的表', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
  });

  const inControl = <T,>(fn: (tx: ControlTx) => Promise<T>) => withTx({ kind: 'control' }, fn);
  const SHA = 'a'.repeat(64);

  const insertInbox = (tx: ControlTx, over: Record<string, unknown> = {}) => {
    // 寫入只經 control.inbox_insert（#856）：app_rw 沒有這張表的 INSERT
    const v = { id: newUlid(), provider: 'dottedsign', sha: SHA, ref: 'task-1', type: 'signed', ...over };
    return tx.query(`SELECT * FROM control.inbox_insert($1, $2, $3, $4, $5, NULL, NULL, NULL)`, [v.id, v.provider, v.sha, v.ref, v.type]);
  };

  describe('control.inbox_messages', () => {
    it('認領走定義者函式：app_rw 不能自己鎖列（FOR UPDATE 被拒），認領函式本文用 FOR UPDATE SKIP LOCKED（#856）', async () => {
      // 正式程式的認領只經 control.inbox_transition。app_rw 對這張表只有 SELECT，所以直接鎖列的寫法在正式環境本來就不可能
      await expect(inControl((tx) => tx.query('SELECT id FROM control.inbox_messages FOR UPDATE'))).rejects.toThrow(/permission denied/);
      const { rows } = await testDb.base.query<{ src: string; definer: boolean }>(
        `SELECT p.prosrc AS src, p.prosecdef AS definer FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'control' AND p.proname = 'inbox_transition'`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].definer).toBe(true);
      expect(rows[0].src).toMatch(/FOR UPDATE OF c SKIP LOCKED/);
    });

    it('沒有存原始 body 的欄位：欄位只有標準化事件、雜湊與處理狀態', async () => {
      const { rows } = await testDb.base.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'control' AND table_name = 'inbox_messages' ORDER BY ordinal_position`,
      );
      expect(rows.map((r) => r.column_name)).toEqual([
        'id',
        'provider',
        'body_sha256',
        'provider_task_ref',
        'event_type',
        'event_email',
        'event_reason',
        'occurred_at',
        'status',
        'attempts',
        'last_error',
        'received_at',
        'updated_at',
        'processed_at',
        // 正規化前的寫法（0622）
        'event_email_original',
      ]);
    });

    it('相同服務商與 body 雜湊只能有一列（去重鍵）：第二次寫入回零列；不同服務商或不同雜湊可以並存', async () => {
      expect((await inControl((tx) => insertInbox(tx))).rows).toHaveLength(1);
      expect((await inControl((tx) => insertInbox(tx))).rows).toHaveLength(0);
      await inControl((tx) => insertInbox(tx, { provider: 'mock' }));
      await inControl((tx) => insertInbox(tx, { sha: 'b'.repeat(64) }));
    });

    it('欄位檢查：雜湊必須是 64 碼小寫十六進位，事件、狀態、服務商只能是已知的值', async () => {
      for (const over of [
        { sha: 'A'.repeat(64) },
        { sha: 'abc' },
        { type: 'viewed' },
        { provider: 'docusign' },
        { id: 'not-a-ulid' },
      ]) {
        await expect(inControl((tx) => insertInbox(tx, over))).rejects.toThrow(/check constraint/);
      }
    });

    it('狀態只能是已知的值（資料庫的 CHECK）', async () => {
      await expect(
        testDb.base.query(`INSERT INTO control.inbox_messages (id, provider, body_sha256, provider_task_ref, event_type, status) VALUES ($1, 'mock', $2, 'r', 'signed', 'weird')`, [newUlid(), SHA]),
      ).rejects.toThrow(/check constraint/);
    });

    it('app_rw 不能直接寫這張表（INSERT、UPDATE、DELETE、TRUNCATE 都被擋），寫入與狀態轉移只經資料庫函式（#856）', async () => {
      await inControl((tx) => insertInbox(tx));
      await expect(
        inControl((tx) => tx.query(`INSERT INTO control.inbox_messages (id, provider, body_sha256, provider_task_ref, event_type, occurred_at) VALUES ($1, 'mock', $2, 'r', 'signed', '2020-01-01')`, [newUlid(), 'c'.repeat(64)])),
      ).rejects.toThrow(/permission denied/);
      await expect(inControl((tx) => tx.query(`UPDATE control.inbox_messages SET status = 'done', occurred_at = '2020-01-01'`))).rejects.toThrow(/permission denied/);
      await expect(inControl((tx) => tx.query('DELETE FROM control.inbox_messages'))).rejects.toThrow(/permission denied/);
      await expect(inControl((tx) => tx.query('TRUNCATE control.inbox_messages'))).rejects.toThrow(/permission denied/);
    });

    it('control.inbox_insert：occurred_at 存服務商原值，received_at 是資料庫的現在，呼叫端不能指定', async () => {
      const id = newUlid();
      await inControl((tx) => tx.query(`SELECT * FROM control.inbox_insert($1, 'mock', $2, 'r', 'signed', 'a@example.com', NULL, '2020-01-01T00:00:00Z')`, [id, SHA]));
      const { rows } = await inControl((tx) => tx.query<{ occurred_at: Date; drift: number }>(`SELECT occurred_at, abs(extract(epoch FROM (received_at - now())))::float AS drift FROM control.inbox_messages WHERE id = $1`, [id]));
      expect(rows[0].occurred_at.toISOString()).toBe('2020-01-01T00:00:00.000Z');
      expect(rows[0].drift).toBeLessThan(5);
    });

    it('control.inbox_transition：pending 認領成 processing，之後只有 processing 能轉完成、略過與失敗；不認得的目標丟 22023', async () => {
      const id = newUlid();
      await inControl((tx) => insertInbox(tx, { id }));
      const to = (target: string, note: string | null = null) => inControl((tx) => tx.query<{ status: string; attempts: number }>('SELECT * FROM control.inbox_transition($1, $2, $3)', [id, target, note]));
      expect((await to('done')).rows).toHaveLength(0); // pending 不能直接完成
      expect((await to('processing')).rows[0]).toMatchObject({ status: 'processing', attempts: 1 });
      expect((await to('processing')).rows).toHaveLength(0); // 不能重複認領
      expect((await to('failed', 'x')).rows[0]).toMatchObject({ status: 'pending' });
      await to('processing');
      expect((await to('done')).rows[0]).toMatchObject({ status: 'done' });
      expect((await to('failed')).rows).toHaveLength(0);
      await expect(to('dead')).rejects.toThrow(/不認得/);
    });
  });

  describe('control.timer_fires', () => {
    const insertFire = (tx: ControlTx, key: string, over: Record<string, unknown> = {}) =>
      tx.query(
        `INSERT INTO control.timer_fires (idempotency_key, timer, subject_id, event, fire_date, org_id)
         VALUES ($1, 'probe', 'S1', 'probe_due', $2, $3)`,
        [key, over.date ?? '2026-11-09', over.orgId ?? null],
      );

    it('冪等鍵是主鍵：同一把鍵寫第二次被擋下', async () => {
      await inControl((tx) => insertFire(tx, 'S1:probe_due:2026-11-09'));
      await expect(inControl((tx) => insertFire(tx, 'S1:probe_due:2026-11-09'))).rejects.toThrow(/duplicate key/);
    });

    it('日期是 YYYY-MM-DD 或 YYYY-MM', async () => {
      await inControl((tx) => insertFire(tx, 'k1', { date: '2026-11' }));
      await expect(inControl((tx) => insertFire(tx, 'k2', { date: '11/09' }))).rejects.toThrow(/check constraint/);
    });

    it('org_id 必須是存在的組織，或空值（全域計時器）', async () => {
      await expect(inControl((tx) => insertFire(tx, 'k3', { orgId: newUlid() }))).rejects.toThrow(/foreign key/);
    });

    it('寫入後不變：app_rw 不能更新也不能刪除', async () => {
      await inControl((tx) => insertFire(tx, 'k4'));
      await expect(inControl((tx) => tx.query(`UPDATE control.timer_fires SET fire_date = '2026-12-01'`))).rejects.toThrow(/permission denied/);
      await expect(inControl((tx) => tx.query('DELETE FROM control.timer_fires'))).rejects.toThrow(/permission denied/);
    });
  });
});
