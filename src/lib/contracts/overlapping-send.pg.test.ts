import { describe, expect, it, vi } from 'vitest';
import { lockWaiters } from '@/lib/pg/driver-test-kit';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { createWithTx } from '@/lib/pg/with-tx';
import type { SigningDb } from '@/lib/signing-module/db';
import { describeOverlappingSend, NEXT, NOUN, overlapMessage, PAIRS, SENT, signal, useSendKit, YEAR, type Draft, type LeaseKind, type OverlappingSendDatabase, type Sending } from './overlapping-send-suite';

// 期間重疊的契約幾乎同時送簽，真實 PostgreSQL 版（#1639）。只在有 TEST_DATABASE_URL 時執行。
// PGlite 只有一條連線，兩個交易不會真的重疊。這裡讓先到的第一個交易還沒提交時，後到的就開始送簽。

const adminUrl = process.env.TEST_DATABASE_URL;

async function open(): Promise<OverlappingSendDatabase> {
  const dbh = await createPgTestDatabase(adminUrl!, 8);
  return {
    withTx: createWithTx(pgDriver(dbh.pool)),
    owner: async <T>(sql: string, params: unknown[] = []) => (await dbh.owner.query(sql, params)).rows as T[],
    close: () => dbh.close(),
  };
}

if (!adminUrl) {
  describe.skip('期間重疊的契約幾乎同時送簽：真實 PostgreSQL', () => {});
} else {
  describeOverlappingSend('期間重疊的契約幾乎同時送簽（真實 PostgreSQL）', open);
}

describe.skipIf(!adminUrl)('兩件送簽的交易真的重疊（真實 PostgreSQL）', () => {
  const s = useSendKit(open);

  const waitForLockWaiter = (count = 1) => vi.waitFor(async () => expect(await lockWaiters(s.db.owner)).toBeGreaterThanOrEqual(count), { timeout: 5000 });

  /** 送簽的一個交易做完全部的事，提交之前停住：預設是第一個交易，給 ready 時是 ready 成立之後的下一個。written 在停住時打開，commit 打開後才提交。 */
  function pausedBeforeCommit(ready: () => boolean = () => true) {
    const [written, commit] = [signal(), signal()];
    let paused = false;
    const inOrg: SigningDb['inOrg'] = (ctx, fn) =>
      s.db.withTx(ctx, async (tx) => {
        const value = await fn(tx);
        if (!paused && ready()) {
          paused = true;
          written.open();
          await commit.opened;
        }
        return value;
      });
    return { inOrg, written, commit };
  }

  describe.each<LeaseKind>(['lease', 'sublease'])('%s：先到的第一個交易還沒提交', (kind) => {
    it.each(PAIRS)('先到 %s、後到 %s：後到的等先到的提交，然後擋下，不寄出邀請', async (firstUnit, secondUnit, who) => {
      const { kit, org, otherOrg } = s;
      const units = await kit.newProperty([org, otherOrg]);
      const first = await kit.newDraft(otherOrg, kind, units[firstUnit], YEAR);
      const second = await kit.newDraft(org, kind, units[secondUnit], NEXT);
      const pause = pausedBeforeCommit();
      const early = kit.send(first, { inOrg: pause.inOrg });
      await pause.written.opened;
      const late = kit.send(second);
      await waitForLockWaiter();
      pause.commit.open();
      expect(await kit.refusedMessage(late)).toBe(overlapMessage(who, NOUN[kind], '2027-07-01', '2027-12-31'));
      await kit.expectNotStarted(second, late);
      await early.result;
      expect(early.voided).toEqual([]);
      expect(await kit.stateOf(first)).toEqual(SENT);
    });

    it('兩個分租單位：後到的等先到的提交，兩件都成功', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const [first, second] = [await kit.newDraft(org, kind, units.roomA, YEAR), await kit.newDraft(org, kind, units.roomB, YEAR)];
      const pause = pausedBeforeCommit();
      const early = kit.send(first, { inOrg: pause.inOrg });
      await pause.written.opened;
      const late = kit.send(second);
      await waitForLockWaiter();
      pause.commit.open();
      await Promise.all([early.result, late.result]);
      for (const draft of [first, second]) expect(await kit.stateOf(draft)).toEqual(SENT);
    });
  });

  it('先到的第一個交易最後回滾：後到的不受影響，送簽成功', async () => {
    const { kit, org } = s;
    const units = await kit.newProperty([org]);
    const [first, second] = [await kit.newDraft(org, 'lease', units.whole, YEAR), await kit.newDraft(org, 'lease', units.whole, NEXT)];
    const [written, fail] = [signal(), signal()];
    const early = kit.send(first, {
      inOrg: (ctx, fn) =>
        s.db.withTx(ctx, async (tx) => {
          await fn(tx);
          written.open();
          await fail.opened;
          throw new Error('連線中斷');
        }),
    });
    await written.opened;
    const late = kit.send(second);
    await waitForLockWaiter();
    fail.open();
    await expect(early.result).rejects.toThrow('連線中斷');
    await late.result;
    expect(await kit.stateOf(second)).toEqual(SENT);
    expect(await kit.stateOf(first)).toEqual({ contract: 'draft', case: 'draft', outbox: [] });
  });

  it('四件期間重疊的契約同時送簽：只有一件建立任務並成立，其餘都在建立任務之前擋下', async () => {
    const { kit, org, otherOrg } = s;
    const units = await kit.newProperty([org, otherOrg]);
    const drafts: Draft[] = [];
    for (const [orgId, unit] of [[org, units.whole], [otherOrg, units.whole], [org, units.whole], [otherOrg, units.whole]]) drafts.push(await kit.newDraft(orgId, 'lease', unit, YEAR));
    const sends = drafts.map((draft) => kit.send(draft));
    const results = await Promise.allSettled(sends.map((x) => x.result));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected', 'rejected', 'rejected']);
    expect(sends.reduce((sum, x) => sum + x.created(), 0)).toBe(1);
    for (const [i, result] of results.entries()) {
      if (result.status === 'fulfilled') expect(await kit.stateOf(drafts[i])).toEqual(SENT);
      else {
        await kit.refusedMessage(sends[i]);
        await kit.expectNotStarted(drafts[i], sends[i]);
      }
    }
  });

  it('兩件都過了時限、都已建立任務，寫回結果的交易同時進行：先到的成立，另一件由資料庫擋下並撤回任務', async () => {
    const { kit, org, otherOrg } = s;
    const units = await kit.newProperty([org, otherOrg]);
    const first = await kit.newDraft(org, 'lease', units.whole, YEAR);
    const second = await kit.newDraft(otherOrg, 'lease', units.whole, NEXT);
    await kit.withShortTimeLimit(async () => {
      const [bothCreated, writeSecond] = [signal(), signal()];
      let late!: Sending;
      const pause = pausedBeforeCommit(() => early.created() > 0);
      const early: Sending = kit.send(first, {
        inOrg: pause.inOrg,
        during: async () => {
          await kit.waitUntilFree(second, NEXT);
          late = kit.send(second, {
            during: async () => {
              await kit.waitUntilFree(first, YEAR);
              bothCreated.open();
              await writeSecond.opened;
            },
          });
          await bothCreated.opened;
        },
      });
      await pause.written.opened;
      writeSecond.open();
      await waitForLockWaiter();
      pause.commit.open();
      await early.result;
      expect(await kit.refusedMessage(late)).toBe(overlapMessage('整戶', '租約', '2027-07-01', '2027-12-31'));
      expect([early.created(), late.created()]).toEqual([1, 1]);
      expect(early.voided).toEqual([]);
      expect(late.voided).toEqual([late.taskRef]);
    });
    expect(await kit.stateOf(first)).toEqual(SENT);
    expect(await kit.stateOf(second)).toEqual({ contract: 'draft', case: 'draft', outbox: ['failed'] });
  }, 30_000);

  it('兩件委託管理各有相同的多個物件、順序相反，同時送簽：不互等，兩件都成功', async () => {
    const { kit, org, otherOrg } = s;
    const properties: string[] = [];
    for (let i = 0; i < 4; i += 1) properties.push((await kit.newProperty([org, otherOrg])).whole);
    const first = await kit.newDraft(org, 'management', properties, YEAR);
    const second = await kit.newDraft(otherOrg, 'management', [...properties].reverse(), { start: '2028-01-01', end: '2028-12-31' });
    // 先佔住中間兩個物件的鎖：各自照自己的順序取鎖時，一件會停在前半、另一件停在後半，放開之後互等
    await s.db.owner('BEGIN');
    let sends: Sending[];
    try {
      for (const unitId of properties.slice(1, 3)) await s.db.owner('SELECT registry.lock_case_properties(NULL, $1)', [unitId]);
      sends = [kit.send(first), kit.send(second)];
      await waitForLockWaiter(2);
    } finally {
      await s.db.owner('COMMIT');
    }
    await Promise.all(sends.map((x) => x.result));
    for (const draft of [first, second]) expect(await kit.stateOf(draft)).toEqual(SENT);
  });
});
