import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import type { OrgTx, WithTx } from '../pg/with-tx';
import { lockRenewalSource, openRenewalOf } from './renewal';

// 續約關係（org.case_renewals，migration 0480，#1473）的資料庫限制與讀取政策。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 連線是 app_rw，RLS 與觸發器都生效。

export interface CaseRenewalsEnv {
  withTx: WithTx;
  orgA: string;
  orgB: string;
  close(): Promise<void>;
}

/** `concurrentConnections`：每個交易各自一條連線。PGlite 只有一條，兩個交易互等的案例只在真實 PostgreSQL 執行。 */
export function describeCaseRenewals(label: string, open: () => Promise<CaseRenewalsEnv>, options: { concurrentConnections?: boolean } = {}): void {
  describe(label, () => {
    let env: CaseRenewalsEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA }, fn);
    const inB = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgB }, fn);

    async function newCase(tx: OrgTx, caseKind = 'lease', extra: { state?: string; businessType?: string | null } = {}): Promise<string> {
      const id = newUlid();
      const businessType = caseKind === 'lease' ? (extra.businessType === undefined ? 'self_managed' : extra.businessType) : null;
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, '案件')`,
        [id, caseKind, extra.state ?? 'active', businessType],
      );
      return id;
    }
    const link = (tx: OrgTx, caseId: string, sourceCaseId: string) =>
      tx.query(`INSERT INTO org.case_renewals (org_id, case_id, source_case_id) VALUES (current_setting('app.org_id', true), $1, $2)`, [caseId, sourceCaseId]);
    const linkRows = (tx: OrgTx, caseId: string) => tx.query<{ source_case_id: string }>('SELECT source_case_id FROM org.case_renewals WHERE case_id = $1', [caseId]);
    /** 在交易內執行，預期失敗並回傳資料庫的錯誤。用 savepoint，錯誤之後交易還能繼續。 */
    async function failure(tx: OrgTx, fn: () => Promise<unknown>): Promise<{ code?: string; constraint?: string; message: string }> {
      await tx.query('SAVEPOINT attempt');
      try {
        await fn();
      } catch (error) {
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
        const e = error as { code?: string; constraint?: string; message: string };
        return { code: e.code, constraint: e.constraint, message: e.message };
      }
      throw new Error('預期被資料庫擋下，但寫入成功');
    }

    it('租賃自管對租賃自管：寫得進去，一件案件最多續約自一件案件', async () => {
      await inA(async (tx) => {
        const source = await newCase(tx);
        const other = await newCase(tx);
        const renewal = await newCase(tx, 'lease', { state: 'draft' });
        await link(tx, renewal, source);
        expect((await linkRows(tx, renewal)).rows).toEqual([{ source_case_id: source }]);
        expect((await failure(tx, () => link(tx, renewal, other))).code).toBe('23505');
      });
    });

    it('指向自己：擋下', async () => {
      await inA(async (tx) => {
        const id = await newCase(tx);
        expect((await failure(tx, () => link(tx, id, id))).code).toBe('23514');
      });
    });

    it('跨組織：來源案件在別的組織，擋下（外鍵含 org_id），別的組織的案件不會因此被讀到', async () => {
      const foreign = await inB((tx) => newCase(tx));
      await inA(async (tx) => {
        const renewal = await newCase(tx, 'lease', { state: 'draft' });
        // 觸發器先找不到別的組織的案件（23514），外鍵含 org_id 是第二道（23503）
        expect(['23503', '23514']).toContain((await failure(tx, () => link(tx, renewal, foreign))).code);
      });
      // 用別的組織的 org_id 寫：觸發器、外鍵與政策的 WITH CHECK 都擋得下
      await inA(async (tx) => {
        const renewal = await newCase(tx, 'lease', { state: 'draft' });
        const e = await failure(tx, () => tx.query(`INSERT INTO org.case_renewals (org_id, case_id, source_case_id) VALUES ($1, $2, $3)`, [env.orgB, renewal, foreign]));
        expect(['42501', '23514', '23503']).toContain(e.code);
      });
    });

    it.each([
      ['代管的租賃案件', 'lease', { businessType: 'managed' }],
      ['包租案件', 'master_lease', {}],
      ['轉租案件', 'sublease', {}],
      ['委託管理案件', 'management', {}],
      ['委託租賃案件', 'letting_mandate', {}],
    ] as const)('種類不符：%s 當來源，擋下', async (_name, kind, extra) => {
      await inA(async (tx) => {
        const renewal = await newCase(tx, 'lease', { state: 'draft' });
        const source = await newCase(tx, kind, extra);
        expect((await failure(tx, () => link(tx, renewal, source))).constraint).toBe('case_renewals_kind_matches_case');
      });
    });

    it.each([
      ['代管的租賃案件', 'lease', { businessType: 'managed' }],
      ['包租案件', 'master_lease', {}],
      ['轉租案件', 'sublease', {}],
    ] as const)('種類不符：%s 當續約案件，擋下', async (_name, kind, extra) => {
      await inA(async (tx) => {
        const source = await newCase(tx);
        const renewal = await newCase(tx, kind, extra);
        expect((await failure(tx, () => link(tx, renewal, source))).constraint).toBe('case_renewals_kind_matches_case');
      });
    });

    it('同一件來源案件同時最多一件進行中的續約案件；續約案件放棄或結案之後得再開', async () => {
      await inA(async (tx) => {
        const source = await newCase(tx);
        const first = await newCase(tx, 'lease', { state: 'draft' });
        await link(tx, first, source);
        const second = await newCase(tx, 'lease', { state: 'draft' });
        const blocked = await failure(tx, () => link(tx, second, source));
        expect(blocked.constraint).toBe('case_renewals_one_open_per_source');
        await tx.query(`UPDATE org.cases SET state = 'aborted' WHERE id = $1`, [first]);
        await link(tx, second, source);
        expect((await linkRows(tx, second)).rows).toEqual([{ source_case_id: source }]);
        // 已結案的續約案件不得永久擋住來源案件
        await tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [second]);
        const third = await newCase(tx, 'lease', { state: 'draft' });
        await link(tx, third, source);
      });
    });

    it('寫入後不得修改', async () => {
      await inA(async (tx) => {
        const source = await newCase(tx);
        const other = await newCase(tx);
        const renewal = await newCase(tx, 'lease', { state: 'draft' });
        await link(tx, renewal, source);
        const e = await failure(tx, () => tx.query('UPDATE org.case_renewals SET source_case_id = $2 WHERE case_id = $1', [renewal, other]));
        expect(e.code).toBe('42501');
      });
    });

    it('讀取政策：別的組織讀不到；案件的出租人成員讀得到，承租人與路人讀不到', async () => {
      const lessor = newUlid();
      const lessee = newUlid();
      const stranger = newUlid();
      let source = '';
      let renewal = '';
      await inA(async (tx) => {
        for (const [id, email] of [[lessor, 'renewal-lessor@example.com'], [lessee, 'renewal-lessee@example.com'], [stranger, 'renewal-stranger@example.com']]) {
          await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, email]);
        }
        source = await newCase(tx);
        renewal = await newCase(tx, 'lease', { state: 'draft' });
        for (const [caseId, partyId, relation] of [[source, lessor, 'lessor'], [renewal, lessor, 'lessor'], [source, lessee, 'lessee'], [renewal, lessee, 'lessee']]) {
          await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [newUlid(), caseId, partyId, relation]);
        }
        await link(tx, renewal, source);
        // 自管租賃的出租人是主辦組織自己的人：要還是主辦組織的成員，成員列才算數（migration 0610）
        const userId = newUlid();
        await tx.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, lessor]);
        await tx.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, current_setting('app.org_id', true), $2, 'admin')`, [newUlid(), userId]);
      });
      const count = (ctx: Parameters<WithTx>[0]) => env.withTx(ctx, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.case_renewals WHERE case_id = $1', [renewal])).rows[0].n);
      expect(await count({ kind: 'org', orgId: env.orgA })).toBe(1);
      expect(await count({ kind: 'org', orgId: env.orgB })).toBe(0);
      expect(await count({ kind: 'party', partyId: lessor })).toBe(1);
      expect(await count({ kind: 'party', partyId: lessee })).toBe(0);
      expect(await count({ kind: 'party', partyId: stranger })).toBe(0);
    });

    it('案件事件的類型多了「建立續約」與「續約自」', async () => {
      await inA(async (tx) => {
        const id = await newCase(tx);
        for (const type of ['renewal_started', 'renewed_from']) {
          await tx.query(
            `INSERT INTO org.case_events (id, org_id, case_id, type, payload, occurred_at) VALUES ($1, current_setting('app.org_id', true), $2, $3, '{}'::jsonb, now())`,
            [newUlid(), id, type],
          );
        }
        expect((await tx.query('SELECT 1 FROM org.case_events WHERE case_id = $1', [id])).rows.length).toBeGreaterThanOrEqual(2);
      });
    });

    /**
     * 兩個交易各自一條連線。第一個做完 `firstWork` 後停住（還沒結束），第二個開始做 `secondWork`；回傳第二個在第一個結束前有沒有做完。
     * 判斷不靠固定的等待時間：第二個交易開始前先送出自己的連線編號（訊號），再由第三條連線查 pg_locks，
     * 看到第二個交易在等一個沒拿到的鎖（或它已經做完）才放開第一個。上限 10 秒，超過時測試失敗，不放行。
     */
    async function raceTwo<A, B>(firstWork: (tx: OrgTx) => Promise<A>, secondWork: (tx: OrgTx) => Promise<B>): Promise<{ first: A; second: B; secondDoneBeforeFirstEnds: boolean }> {
      let releaseFirst: () => void = () => {};
      const firstHolds = new Promise<void>((resolve) => (releaseFirst = resolve));
      let firstReady: () => void = () => {};
      const ready = new Promise<void>((resolve) => (firstReady = resolve));
      const first = inA(async (tx) => {
        const out = await firstWork(tx);
        firstReady();
        await firstHolds;
        return out;
      });
      await ready;
      let secondDone = false;
      let signal: (pid: number) => void = () => {};
      const secondStarted = new Promise<number>((resolve) => (signal = resolve));
      const second = inA(async (tx) => {
        signal((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        const out = await secondWork(tx);
        secondDone = true;
        return out;
      });
      const pid = await secondStarted;
      const waitingOnLock = () => inA(async (tx) => (await tx.query<{ waiting: boolean }>('SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted) AS waiting', [pid])).rows[0].waiting);
      const deadline = Date.now() + 10_000;
      while (!secondDone && !(await waitingOnLock())) {
        if (Date.now() > deadline) throw new Error('第二個交易 10 秒內沒有等鎖，也沒有做完');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const secondDoneBeforeFirstEnds = secondDone;
      releaseFirst();
      return { first: await first, second: await second, secondDoneBeforeFirstEnds };
    }
    const renewalCount = (sourceCaseId: string) =>
      inA(async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.case_renewals WHERE source_case_id = $1', [sourceCaseId])).rows[0].n);

    it('寫入前鎖住來源案件：第二個交易等第一個結束，之後看得到第一個寫的續約案件', { skip: !options.concurrentConnections }, async () => {
      const source = await inA((tx) => newCase(tx));
      const { first, second, secondDoneBeforeFirstEnds } = await raceTwo(
        async (tx) => {
          expect(await lockRenewalSource(tx, env.orgA, source)).not.toBeNull();
          const renewal = await newCase(tx, 'lease', { state: 'draft' });
          await link(tx, renewal, source);
          return renewal;
        },
        async (tx) => {
          // createRenewalCaseDraft 的順序：先鎖來源案件，再看有沒有進行中的續約案件
          await lockRenewalSource(tx, env.orgA, source);
          return openRenewalOf(tx, source);
        },
      );
      expect(secondDoneBeforeFirstEnds).toBe(false);
      expect(second).toBe(first);
      expect(await renewalCount(source)).toBe(1);
    });

    it('資料庫自己也擋並行：兩個交易都沒有先鎖來源案件，第二個等第一個結束後被擋下', { skip: !options.concurrentConnections }, async () => {
      const source = await inA((tx) => newCase(tx));
      const { second, secondDoneBeforeFirstEnds } = await raceTwo(
        async (tx) => {
          const renewal = await newCase(tx, 'lease', { state: 'draft' });
          await link(tx, renewal, source);
        },
        async (tx) => {
          const renewal = await newCase(tx, 'lease', { state: 'draft' });
          return failure(tx, () => link(tx, renewal, source));
        },
      );
      expect(secondDoneBeforeFirstEnds).toBe(false);
      expect(second.code).toBe('23505');
      expect(second.constraint).toBe('case_renewals_one_open_per_source');
      expect(await renewalCount(source)).toBe(1);
    });
  });
}
