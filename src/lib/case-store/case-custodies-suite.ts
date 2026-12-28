import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import type { OrgTx, WithTx } from '../pg/with-tx';

// 經手紀錄（org.case_custodies，migration 0530，#1592）的資料庫限制與讀取界線。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// withTx 的連線是 app_rw，RLS 與觸發器都生效。換手的規則由 #1594 起的票寫，這裡用擁有者直接寫列，只驗證資料庫擋不擋得下。

export type OwnerQuery = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

export interface CaseCustodiesEnv {
  withTx: WithTx;
  /** 以 app_owner 的身分在一個交易內執行，結束時提交。延後檢查的限制在提交時生效。 */
  asOwner<T>(fn: (query: OwnerQuery) => Promise<T>): Promise<T>;
  orgA: string;
  orgB: string;
  close(): Promise<void>;
}

/** 把一條管理者的連線包成 asOwner。連線的登入身分必須能 SET ROLE app_owner。 */
export function ownerTransactions(query: OwnerQuery): CaseCustodiesEnv['asOwner'] {
  return async (fn) => {
    await query('BEGIN');
    try {
      await query('SET LOCAL ROLE app_owner');
      const result = await fn(query);
      await query('COMMIT');
      return result;
    } catch (error) {
      await query('ROLLBACK');
      throw error;
    }
  };
}

interface CustodyRow {
  handler_org_id: string;
  basis: string;
  basis_id: string;
  open: boolean;
}

/** PGlite 的時鐘只到毫秒：連續兩次換手要隔開，期間才不會是零。 */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** 換手：和正式的換手同一個函式（org.transfer_case，#1594）。給 `gap` 時直接寫經手紀錄，測試資料庫擋不擋空檔與重疊（負的是重疊）。 */
export async function handOver(query: OwnerQuery, input: { orgId: string; caseId: string; to: string; gap?: string }): Promise<void> {
  await tick();
  await query(`SELECT set_config('app.org_id', $1, true)`, [input.orgId]);
  if (input.gap === undefined) {
    await query(`SELECT org.transfer_case($1, $2, 'mandate_ended', $3, clock_timestamp(), clock_timestamp())`, [input.caseId, input.to, newUlid()]);
    return;
  }
  const { rows } = await query<{ at: Date }>(
    `UPDATE org.case_custodies SET ended_at = clock_timestamp() WHERE org_id = $1 AND case_id = $2 AND ended_at IS NULL RETURNING ended_at AS at`,
    [input.orgId, input.caseId],
  );
  await query(
    `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
     SELECT org_id, case_id, $3, 'mandate_ended', $4, ended_at + $5::interval FROM org.case_custodies
      WHERE org_id = $1 AND case_id = $2 AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1`,
    [input.orgId, input.caseId, input.to, newUlid(), input.gap],
  );
  if (rows.length !== 1) throw new Error('測試的換手找不到還沒結束的經手紀錄');
}

/** 最後一次鎖住這件案件經手紀錄的交易。前後不同，就是中間有交易取過鎖。單一連線的測試用它看有沒有取鎖。 */
export async function custodyLockedBy(query: OwnerQuery, orgId: string, caseId: string): Promise<string> {
  await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
  const { rows } = await query<{ by: string }>('SELECT xmax::text AS by FROM org.case_custodies WHERE case_id = $1 AND ended_at IS NULL', [caseId]);
  return rows[0].by;
}

export function describeCaseCustodies(label: string, open: () => Promise<CaseCustodiesEnv>): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId }, fn);

    async function newCase(orgId = env.orgA): Promise<string> {
      const id = newUlid();
      await inOrg(orgId, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [id, orgId]),
      );
      return id;
    }
    const custodies = (caseId: string, orgId = env.orgA) =>
      env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        return (
          await query<CustodyRow>(
            `SELECT handler_org_id, basis, basis_id, ended_at IS NULL AS open FROM org.case_custodies WHERE case_id = $1 ORDER BY started_at`,
            [caseId],
          )
        ).rows;
      });
    const owner = (orgId: string, sql: string, params: unknown[] = []) =>
      env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        return query(sql, params);
      });
    /** 以某個組織的脈絡問：這個組織今天經手這件案件嗎？ */
    const handles = (orgId: string, caseId: string) =>
      inOrg(orgId, async (tx) => (await tx.query<{ at: string | null }>('SELECT org.handled_case_org($1, $2) AS at', [orgId, caseId])).rows[0].at);

    it('建立案件的同時寫入一筆「建立案件」，由主辦組織經手，還沒結束', async () => {
      const caseId = await newCase();
      expect(await custodies(caseId)).toEqual([{ handler_org_id: env.orgA, basis: 'case_created', basis_id: caseId, open: true }]);
      expect(await handles(env.orgA, caseId)).toBe(env.orgA);
      expect(await handles(env.orgB, caseId)).toBeNull();
    });

    it('案件的交易回滾時，經手紀錄不留下來', async () => {
      const id = newUlid();
      await expect(
        inOrg(env.orgA, async (tx) => {
          await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [id, env.orgA]);
          throw new Error('回滾');
        }),
      ).rejects.toThrow('回滾');
      expect(await custodies(id)).toEqual([]);
    });

    it('換手：前一筆填迄日、同一刻起由下一個組織經手；同一時間只有一個組織', async () => {
      const caseId = await newCase();
      await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
      expect((await custodies(caseId)).map((r) => [r.handler_org_id, r.open])).toEqual([
        [env.orgA, false],
        [env.orgB, true],
      ]);
      expect(await handles(env.orgA, caseId)).toBeNull();
      // 經手的組織得到的是資料放在哪個組織，寫入時要切過去
      expect(await handles(env.orgB, caseId)).toBe(env.orgA);
    });

    it.each([
      ['有空檔', '1 second'],
      ['重疊', '-1 microsecond'],
    ])('%s：提交時被資料庫擋下，原來的紀錄不變', async (_name, gap) => {
      const caseId = await newCase();
      await expect(env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB, gap }))).rejects.toMatchObject({
        code: '23514',
        constraint: 'case_custodies_continuous',
      });
      expect((await custodies(caseId)).map((r) => [r.handler_org_id, r.open])).toEqual([[env.orgA, true]]);
    });

    it('只填迄日、沒有下一筆：擋下，案件不得沒有人經手', async () => {
      const caseId = await newCase();
      await expect(owner(env.orgA, `UPDATE org.case_custodies SET ended_at = clock_timestamp() WHERE case_id = $1`, [caseId])).rejects.toMatchObject({
        constraint: 'case_custodies_continuous',
      });
    });

    it('兩筆都還沒結束：擋下', async () => {
      const caseId = await newCase();
      await expect(
        owner(
          env.orgA,
          `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at) VALUES ($1, $2, $3, 'mandate_ended', $4, clock_timestamp())`,
          [env.orgA, caseId, env.orgB, newUlid()],
        ),
      ).rejects.toMatchObject({ code: '23505', constraint: 'case_custodies_one_open' });
    });

    it('「建立案件」只有一筆，而且只能是主辦組織', async () => {
      const caseId = await newCase();
      await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
      const again = (handler: string) =>
        env.asOwner(async (query) => {
          await tick();
          await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
          await query(`UPDATE org.case_custodies SET ended_at = clock_timestamp() WHERE case_id = $1 AND ended_at IS NULL`, [caseId]);
          await query(
            `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at) VALUES ($1, $2, $3, 'case_created', $2, clock_timestamp())`,
            [env.orgA, caseId, handler],
          );
        });
      await expect(again(env.orgA)).rejects.toMatchObject({ constraint: 'case_custodies_one_created' });
      await expect(again(env.orgB)).rejects.toMatchObject({ constraint: 'case_custodies_created_by_host' });
    });

    it('只增不改：填過的迄日、經手的組織、依據都不得修改，紀錄不得刪除或清空。擁有者也一樣', async () => {
      const caseId = await newCase();
      await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));
      for (const sql of [
        `UPDATE org.case_custodies SET ended_at = ended_at + interval '1 day' WHERE case_id = $1 AND ended_at IS NOT NULL`,
        `UPDATE org.case_custodies SET ended_at = NULL WHERE case_id = $1 AND ended_at IS NOT NULL`,
        `UPDATE org.case_custodies SET handler_org_id = org_id WHERE case_id = $1 AND ended_at IS NULL`,
        `UPDATE org.case_custodies SET basis = 'mandate_started' WHERE case_id = $1 AND ended_at IS NULL`,
        `UPDATE org.case_custodies SET ended_at = clock_timestamp(), started_at = started_at - interval '1 day' WHERE case_id = $1 AND ended_at IS NULL`,
        `DELETE FROM org.case_custodies WHERE case_id = $1`,
      ]) {
        await expect(owner(env.orgA, sql, [caseId]), sql).rejects.toThrow(/經手紀錄只增不改/);
      }
      await expect(owner(env.orgA, 'TRUNCATE org.case_custodies')).rejects.toThrow(/經手紀錄只增不改/);
    });

    it('還沒有事件的草稿被刪除時，紀錄跟著刪，刪得掉草稿', async () => {
      const caseId = await newCase();
      await inOrg(env.orgA, (tx) => tx.query('DELETE FROM org.cases WHERE id = $1', [caseId]));
      expect(await owner(env.orgA, 'SELECT 1 FROM org.case_custodies WHERE case_id = $1', [caseId])).toMatchObject({ rows: [] });
    });

    it('應用程式不得直接讀寫，只能問「這個組織今天是不是經手方」', async () => {
      const caseId = await newCase();
      for (const sql of [
        `SELECT 1 FROM org.case_custodies`,
        `UPDATE org.case_custodies SET ended_at = now()`,
        `DELETE FROM org.case_custodies`,
        `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at) VALUES ('${env.orgA}', '${caseId}', '${env.orgB}', 'mandate_ended', '${newUlid()}', now())`,
      ]) {
        await expect(inOrg(env.orgA, (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
      }
    });

    it('替別的組織問：回應和案件不存在時相同，問不出別的組織有沒有經手', async () => {
      const caseId = await newCase();
      const ask = (orgId: string, target: string) =>
        inOrg(env.orgB, async (tx) => (await tx.query<{ at: string | null }>('SELECT org.handled_case_org($1, $2) AS at', [orgId, target])).rows[0].at);
      expect(await ask(env.orgA, caseId)).toBeNull();
      expect(await ask(env.orgA, newUlid())).toBeNull();
      expect(await ask(env.orgB, caseId)).toBeNull();
    });

    it('沒有組織的脈絡：只能替自己是成員的組織問。問完之後脈絡不變', async () => {
      const caseId = await newCase();
      const [member, stranger] = [newUlid(), newUlid()];
      await env.asOwner(async (query) => {
        for (const id of [member, stranger]) {
          await query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, `${id.toLowerCase()}@example.com`]);
          await query(`INSERT INTO control.users (id, party_id) VALUES ($1, $1)`, [id]);
        }
        await query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), env.orgA, member]);
      });
      const ask = (partyId: string) =>
        env.withTx({ kind: 'party', partyId }, async (tx) => {
          const { rows } = await tx.query<{ at: string | null }>('SELECT org.handled_case_org($1, $2) AS at', [env.orgA, caseId]);
          const after = await tx.query<{ org: string | null }>(`SELECT nullif(current_setting('app.org_id', true), '') AS org`);
          return { at: rows[0].at, org: after.rows[0].org };
        });
      expect(await ask(member)).toEqual({ at: env.orgA, org: null });
      expect(await ask(stranger)).toEqual({ at: null, org: null });
    });

    it('連續換手三次：每一刻剛好一個組織，主辦組織接回時再次經手', async () => {
      const caseId = await newCase();
      for (const to of [env.orgB, env.orgA, env.orgB]) await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to }));
      expect((await custodies(caseId)).map((r) => r.open)).toEqual([false, false, false, true]);
      expect(await handles(env.orgB, caseId)).toBe(env.orgA);
      expect(await handles(env.orgA, caseId)).toBeNull();
    });
  });
}
