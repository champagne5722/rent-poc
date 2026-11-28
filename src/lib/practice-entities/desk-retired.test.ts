import { describe, expect, it } from 'vitest';
import type { OrgTx } from '../pg/with-tx';
import { listQueue, RETIRED_QUEUE_TYPES } from './desk';

// 撞號項目已退場（MIL-221，ADR-0031）：登錄是申請，不再比對。
// 舊資料已由 0089 結案，已結案的舊項目沒有畫面可看，所以佇列不列它們。

function row(id: string, type: string) {
  return { id, type, subject_type: 'x', subject_id: 'y', status: 'resolved', created_at: '2026-11-01T00:00:00.000Z', resolved_at: '2026-11-02T00:00:00.000Z', resolution: null, summary: {} };
}

describe('審核台佇列', () => {
  it('不列已退場的撞號與撞號超限項目，其餘照列', async () => {
    const tx = {
      query: async () => ({ rows: [row('A', 'anchor_collision'), row('B', 'license'), row('C', 'anchor_collision_limit'), row('D', 'leasing_authority')] }),
    } as unknown as OrgTx;
    const items = await listQueue(tx, 'resolved', new Date('2026-11-28T00:00:00.000Z'));
    expect(items.map((i) => i.id)).toEqual(['B', 'D']);
  });

  it('已退場的類型只有這兩種', () => {
    expect([...RETIRED_QUEUE_TYPES]).toEqual(['anchor_collision', 'anchor_collision_limit']);
  });
});
