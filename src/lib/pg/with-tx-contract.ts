import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TxDriver } from './executor';
import { Unauthenticated } from '../request-context';
import { createWithTx, joiningOrg, ownSession, settledWork, systemWork, unattendedOrg, type LooseDbContext, type MembershipException } from './with-tx';

// withTx 的契約測試：pg 與 PGlite 兩個驅動 adapter 跑同一組（MIL-80）。
// 測試檔提供 harness，這裡只經 withTx 的介面操作與觀察，不看內部表。

export interface ContractHarness {
  /** 連線身分必須是 app_rw（PGlite 用 createTestDb().fresh()，pg 用 app_rw 登入）。 */
  driver: TxDriver;
  /** 以 app_owner 身分執行 DDL 或清表。 */
  asOwner(sql: string): Promise<void>;
  close(): Promise<void>;
}

export const ORG_A = '01JBKQ0000000000000000000A';
export const ORG_B = '01JBKQ0000000000000000000B';
export const PARTY_P = '01JBKQ0000000000000000000P';
export const OPERATOR_X = '01JBKQ0000000000000000000X';
/** 有帳號、不是任何組織的成員。 */
export const PARTY_OUTSIDE = '01JBKQ0000000000000000000Q';

// PARTY_P 是 ORG_A 的管理員，不是 ORG_B 的成員
const PEOPLE = `
  INSERT INTO control.orgs (id, name) VALUES ('${ORG_A}', 'A'), ('${ORG_B}', 'B') ON CONFLICT DO NOTHING;
  INSERT INTO control.parties (id, email, display_name) VALUES ('${PARTY_P}', 'p@example.com', '成員'), ('${PARTY_OUTSIDE}', 'q@example.com', '外人') ON CONFLICT DO NOTHING;
  INSERT INTO control.users (id, party_id) VALUES ('01JBKQ0000000000000000001P', '${PARTY_P}'), ('01JBKQ0000000000000000001Q', '${PARTY_OUTSIDE}') ON CONFLICT DO NOTHING;
  INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ('01JBKQ0000000000000000002P', '${ORG_A}', '01JBKQ0000000000000000001P', 'admin') ON CONFLICT DO NOTHING;
`;

// 一張掛 RLS 的組織表，政策照 ADR-0012 決議 1：current_setting 的缺省值要回傳 0 筆
const PROBE_DDL = `
  CREATE TABLE IF NOT EXISTS org.tx_probe (org_id text NOT NULL, note text NOT NULL);
  ALTER TABLE org.tx_probe ENABLE ROW LEVEL SECURITY;
  ALTER TABLE org.tx_probe FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS org_isolation ON org.tx_probe;
  CREATE POLICY org_isolation ON org.tx_probe
    USING (org_id = current_setting('app.org_id', true))
    WITH CHECK (org_id = current_setting('app.org_id', true));
`;

export function describeWithTxContract(label: string, setup: () => Promise<ContractHarness>) {
  describe(`withTx 契約：${label}`, () => {
    let h: ContractHarness;
    let withTx: ReturnType<typeof createWithTx>;

    beforeAll(async () => {
      h = await setup();
      await h.asOwner(PROBE_DDL);
      await h.asOwner(PEOPLE);
      withTx = createWithTx(h.driver);
    });
    afterAll(() => h.close());
    beforeEach(() => h.asOwner('TRUNCATE org.tx_probe'));

    const orgCtx = (orgId: string): LooseDbContext => ({ kind: 'org', orgId });
    const notes = (ctx: LooseDbContext) =>
      withTx(ctx, async (tx) => (await tx.query<{ note: string }>('SELECT note FROM org.tx_probe ORDER BY note')).rows.map((r) => r.note));
    const insert = (orgId: string, note: string) =>
      withTx({ kind: 'org', orgId }, (tx) => tx.query('INSERT INTO org.tx_probe VALUES ($1, $2)', [orgId, note]));
    const setting = (ctx: LooseDbContext, name: string) =>
      withTx(ctx, async (tx) => (await tx.query<{ v: string | null }>(`SELECT current_setting($1, true) AS v`, [name])).rows[0].v);

    // ADR-0012 Action Item 5：連線身分不是 app_rw 時，RLS 測試會全部假通過
    it('交易內的身分是 app_rw，不是 superuser，也沒有 BYPASSRLS', async () => {
      const who = await withTx({ kind: 'control' }, async (tx) =>
        (
          await tx.query(
            'SELECT current_user AS u, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user',
          )
        ).rows[0],
      );
      expect(who).toEqual({ u: 'app_rw', rolsuper: false, rolbypassrls: false });
    });

    describe('org 脈絡', () => {
      it('只看得到自己組織的列', async () => {
        await insert(ORG_A, 'a1');
        await insert(ORG_B, 'b1');
        expect(await notes(orgCtx(ORG_A))).toEqual(['a1']);
        expect(await notes(orgCtx(ORG_B))).toEqual(['b1']);
      });

      it('寫入別的組織的列被 RLS 擋下', async () => {
        await expect(
          withTx(orgCtx(ORG_A), (tx) => tx.query('INSERT INTO org.tx_probe VALUES ($1, $2)', [ORG_B, 'x'])),
        ).rejects.toThrow(/row-level security/);
      });

      it('帶 partyId 時兩個設定都在', async () => {
        const ctx: LooseDbContext = { kind: 'org', orgId: ORG_A, partyId: PARTY_P };
        expect(await setting(ctx, 'app.org_id')).toBe(ORG_A);
        expect(await setting(ctx, 'app.party_id')).toBe(PARTY_P);
      });

      it('沒帶 partyId 時 app.party_id 是空的', async () => {
        expect(await setting(orgCtx(ORG_A), 'app.party_id')).toBeFalsy();
      });

      it('明寫 system 才是系統工作，下一個交易不留', async () => {
        expect(await setting({ kind: 'org', orgId: ORG_A, system: true }, 'app.system_task')).toBe('1');
        expect(await setting(orgCtx(ORG_A), 'app.system_task')).toBeFalsy();
      });

      it('使用者操作的交易不得是系統工作，也不得指定處理的案件資料', async () => {
        const user = { kind: 'org', orgId: ORG_A, partyId: PARTY_P };
        await expect(withTx({ ...user, system: true } as unknown as LooseDbContext, async () => 1)).rejects.toThrow(/system/);
        await expect(withTx({ ...user, record: { kind: 'case', id: ORG_A } } as unknown as LooseDbContext, async () => 1)).rejects.toThrow(/record/);
      });
    });

    describe('app.home_org_id：這個交易是哪個組織自己開的（議題 #1783）', () => {
      const HOME = 'app.home_org_id';
      const member = { kind: 'org', orgId: ORG_A, partyId: PARTY_P, role: 'admin' } as const;

      it('組織與營運者開的每一種交易都設定成那個組織', async () => {
        const operator = { kind: 'operator', operatorId: OPERATOR_X, orgId: ORG_A, ticketId: 'T-1' } as const;
        const entries: LooseDbContext[] = [
          orgCtx(ORG_A), member, { ...member, membership: 'managing' }, systemWork(ORG_A), systemWork(ORG_A, { kind: 'case', id: ORG_B }), unattendedOrg(ORG_A),
          joiningOrg(ORG_A, PARTY_OUTSIDE), ownSession(ORG_A, PARTY_OUTSIDE), settledWork({ orgId: ORG_A, partyId: PARTY_OUTSIDE }), operator,
        ];
        for (const ctx of entries) expect(await setting(ctx, HOME), JSON.stringify(ctx)).toBe(ORG_A);
      });

      it('個人身分與沒有脈絡的交易不設定；前一個組織的交易結束後不留下來', async () => {
        await setting(orgCtx(ORG_A), HOME);
        expect(await setting({ kind: 'party', partyId: PARTY_P }, HOME)).toBeFalsy();
        expect(await setting({ kind: 'control' }, HOME)).toBeFalsy();
      });

      it('中途把 app.org_id 切到別的組織：app.home_org_id 不變；個人身分開的交易切過去也還是沒有', async () => {
        const afterSwitch = (ctx: LooseDbContext) =>
          withTx(ctx, async (tx) => {
            await tx.query(`SELECT set_config('app.org_id', $1, true)`, [ORG_B]);
            return (await tx.query<{ org: string; home: string | null }>(`SELECT current_setting('app.org_id', true) AS org, current_setting('app.home_org_id', true) AS home`)).rows[0];
          });
        expect(await afterSwitch(member)).toEqual({ org: ORG_B, home: ORG_A });
        const asParty = await afterSwitch({ kind: 'party', partyId: PARTY_P });
        expect(asParty.org).toBe(ORG_B);
        expect(asParty.home).toBeFalsy();
      });

      it('資料庫的函式沒有一個會改它', async () => {
        const settersOf = (name: string) =>
          withTx({ kind: 'control' }, async (tx) => (await tx.query<{ name: string }>(`SELECT proname AS name FROM pg_proc WHERE prosrc LIKE '%set_config(''' || $1 || '''%'`, [name])).rows.map((r) => r.name));
        expect(await settersOf(HOME)).toEqual([]);
        // 對照：同一個查法找得到會換 app.org_id 的函式
        expect((await settersOf('app.org_id')).length).toBeGreaterThan(5);
      });
    });

    describe('組織成員的動作在同一個交易確認成員資格（議題 #1789）', () => {
      const act = (orgId: string, partyId: string, membership?: MembershipException) => {
        let ran = false;
        const done = withTx({ kind: 'org', orgId, partyId, membership }, async () => {
          ran = true;
        });
        return done.then(() => 'ok' as const, (error: unknown) => ({ error, ran }));
      };

      it('是成員：照常執行', async () => {
        expect(await act(ORG_A, PARTY_P)).toBe('ok');
        expect(await act(ORG_A, PARTY_P, 'managing')).toBe('ok');
      });

      it('不是成員、不存在的當事人、別的組織的成員：丟 Unauthenticated（membership_lost），callback 沒有執行', async () => {
        for (const [orgId, partyId] of [[ORG_A, PARTY_OUTSIDE], [ORG_B, PARTY_P], [ORG_B, PARTY_OUTSIDE]]) {
          for (const membership of [undefined, 'managing'] as const) {
            const result = await act(orgId, partyId, membership);
            expect(result).toMatchObject({ ran: false, error: { reason: 'membership_lost' } });
            expect((result as { error: unknown }).error).toBeInstanceOf(Unauthenticated);
          }
        }
        // 被拒絕之後連線照常可用
        expect(await notes(orgCtx(ORG_A))).toEqual([]);
      });

      it('登記的例外才不確認；沒登記的寫法與沒有當事人的例外直接丟錯', async () => {
        for (const membership of ['joining', 'session', 'settling'] as const) expect(await act(ORG_B, PARTY_OUTSIDE, membership)).toBe('ok');
        await expect(withTx({ kind: 'org', orgId: ORG_A, partyId: PARTY_P, membership: 'other' } as unknown as LooseDbContext, async () => 1)).rejects.toThrow(/membership/);
        await expect(withTx({ kind: 'org', orgId: ORG_A, membership: 'settling' } as unknown as LooseDbContext, async () => 1)).rejects.toThrow(/membership/);
      });
    });

    describe('正式的入口：人員身分一定帶當事人與角色，其餘的要走明確的入口（議題 #1789）', () => {
      // 正式程式的 withTx（database.ts）就是這樣開的。上面那些沒帶當事人的寫法只有測試準備資料時能用
      const strict = () => createWithTx(h.driver, { requireActor: true });
      const run = (ctx: unknown) => {
        let ran = false;
        return strict()(ctx as LooseDbContext, async () => {
          ran = true;
        }).then(() => 'ok' as const, (error: unknown) => ({ error, ran }));
      };
      const member = { kind: 'org', orgId: ORG_A, partyId: PARTY_P };

      it('沒帶當事人的組織脈絡、沒帶角色的成員脈絡：直接丟錯，callback 沒有執行', async () => {
        for (const ctx of [{ kind: 'org', orgId: ORG_A }, member, { ...member, role: 'owner' }, { ...member, membership: 'managing' }]) {
          const result = await run(ctx);
          expect(result).toMatchObject({ ran: false });
          expect(String((result as { error: Error }).error.message)).toMatch(/當事人|角色/);
        }
      });

      it('帶當事人與請求當下的角色：角色相同才執行；角色已經不同就丟 Unauthenticated（role_changed），callback 沒有執行', async () => {
        expect(await run({ ...member, role: 'admin' })).toBe('ok');
        expect(await run({ ...member, role: 'admin', membership: 'managing' })).toBe('ok');
        for (const stale of [{ ...member, role: 'staff' }, { ...member, role: 'viewer' }, { ...member, role: 'staff', membership: 'managing' }]) {
          const result = await run(stale);
          expect(result).toMatchObject({ ran: false, error: { reason: 'role_changed' } });
          expect((result as { error: unknown }).error).toBeInstanceOf(Unauthenticated);
        }
        // 不是成員仍然是 membership_lost，和角色不同分得出來
        expect(await run({ kind: 'org', orgId: ORG_B, partyId: PARTY_P, role: 'admin' })).toMatchObject({ ran: false, error: { reason: 'membership_lost' } });
      });

      it('系統工作、沒有人員身分的組織範圍工作、加入、登入紀錄、已成立的工作：由明確的入口開出脈絡，照常執行', async () => {
        for (const ctx of [systemWork(ORG_A), systemWork(ORG_A, { kind: 'case', id: ORG_B }), unattendedOrg(ORG_A), joiningOrg(ORG_B, PARTY_OUTSIDE), ownSession(ORG_B, PARTY_OUTSIDE), settledWork({ orgId: ORG_B, partyId: PARTY_OUTSIDE })]) {
          expect(await strict()(ctx, async () => 'ran')).toBe('ran');
        }
        expect(await strict()(unattendedOrg(ORG_A), async (tx) => (await tx.query<{ v: string | null }>(`SELECT current_setting('app.party_id', true) AS v`)).rows[0].v)).toBeFalsy();
      });
    });

    describe('忘記設定組織脈絡（P0-02 AC2）', () => {
      it('control 脈絡查組織表回傳 0 筆，不丟錯', async () => {
        await insert(ORG_A, 'a1');
        expect(await notes({ kind: 'control' })).toEqual([]);
      });

      it('party 脈絡查組織表也是 0 筆', async () => {
        await insert(ORG_A, 'a1');
        expect(await notes({ kind: 'party', partyId: PARTY_P })).toEqual([]);
      });
    });

    describe('同一連線不留脈絡', () => {
      it('org 交易結束後，下一個 control 交易看不到組織與 party', async () => {
        await insert(ORG_A, 'a1');
        await setting({ kind: 'org', orgId: ORG_A, partyId: PARTY_P }, 'app.org_id');
        expect(await setting({ kind: 'control' }, 'app.org_id')).toBeFalsy();
        expect(await setting({ kind: 'control' }, 'app.party_id')).toBeFalsy();
        expect(await notes({ kind: 'control' })).toEqual([]);
      });

      it('交易失敗回滾後，脈絡也不留', async () => {
        await expect(
          withTx(orgCtx(ORG_A), async () => {
            throw new Error('boom');
          }),
        ).rejects.toThrow('boom');
        expect(await setting({ kind: 'control' }, 'app.org_id')).toBeFalsy();
      });

      it('連續交到不同組織，各自只看到自己的', async () => {
        await insert(ORG_A, 'a1');
        await insert(ORG_B, 'b1');
        for (let i = 0; i < 4; i++) {
          expect(await notes(orgCtx(i % 2 ? ORG_B : ORG_A))).toEqual([i % 2 ? 'b1' : 'a1']);
        }
      });
    });

    describe('回滾', () => {
      it('callback 拋例外時整個交易回滾，原本的錯誤原樣丟出', async () => {
        const boom = new Error('boom');
        await expect(
          withTx(orgCtx(ORG_A), async (tx) => {
            await tx.query('INSERT INTO org.tx_probe VALUES ($1, $2)', [ORG_A, 'half']);
            throw boom;
          }),
        ).rejects.toBe(boom);
        expect(await notes(orgCtx(ORG_A))).toEqual([]);
      });

      it('SQL 錯誤也整個回滾，之後的交易照常運作', async () => {
        await expect(
          withTx(orgCtx(ORG_A), async (tx) => {
            await tx.query('INSERT INTO org.tx_probe VALUES ($1, $2)', [ORG_A, 'half']);
            await tx.query('SELECT * FROM org.no_such_table');
          }),
        ).rejects.toThrow(/no_such_table/);
        await insert(ORG_A, 'after');
        expect(await notes(orgCtx(ORG_A))).toEqual(['after']);
      });

      it('正常結束就提交，回傳 callback 的值', async () => {
        const value = await withTx(orgCtx(ORG_A), async (tx) => {
          await tx.query('INSERT INTO org.tx_probe VALUES ($1, $2)', [ORG_A, 'kept']);
          return 42;
        });
        expect(value).toBe(42);
        expect(await notes(orgCtx(ORG_A))).toEqual(['kept']);
      });
    });

    describe('party 脈絡', () => {
      it('只設定 app.party_id', async () => {
        const ctx: LooseDbContext = { kind: 'party', partyId: PARTY_P };
        expect(await setting(ctx, 'app.party_id')).toBe(PARTY_P);
        expect(await setting(ctx, 'app.org_id')).toBeFalsy();
      });
    });

    describe('operator 脈絡', () => {
      const operator = (ticketId: string): LooseDbContext => ({ kind: 'operator', operatorId: OPERATOR_X, orgId: ORG_A, ticketId });

      it('設定目標組織，讀得到該組織的列、讀不到別的組織', async () => {
        await insert(ORG_A, 'a1');
        await insert(ORG_B, 'b1');
        expect(await notes(operator('CASE-1001'))).toEqual(['a1']);
      });

      it('另外設定營運者與工單號，供稽核紀錄的票讀取', async () => {
        const ctx = operator('CASE-1001');
        expect(await setting(ctx, 'app.org_id')).toBe(ORG_A);
        expect(await setting(ctx, 'app.operator_id')).toBe(OPERATOR_X);
        expect(await setting(ctx, 'app.ticket_id')).toBe('CASE-1001');
      });

      it.each(['', '   '])('工單號 %j 被拒絕', async (ticketId) => {
        await expect(withTx(operator(ticketId), async () => 1)).rejects.toThrow(/工單號/);
      });

      it('工單號含引號等特殊字元被拒絕', async () => {
        await expect(withTx(operator("x'; DROP TABLE org.tx_probe; --"), async () => 1)).rejects.toThrow(/工單號/);
      });
    });

    describe('值的格式檢查', () => {
      it.each([
        ['太短', 'ABC'],
        ['含小寫', '01jbkq0000000000000000000a'],
        ['含 I L O U', '01JBKQ000000000000000000IL'],
        ['注入字串', "x'; DROP TABLE org.tx_probe; --"],
        ['空字串', ''],
      ])('orgId %s 被拒絕，callback 不會執行', async (_name, bad) => {
        let ran = false;
        await expect(
          withTx(orgCtx(bad), async () => {
            ran = true;
          }),
        ).rejects.toThrow(/orgId/);
        expect(ran).toBe(false);
      });

      it('partyId、operatorId 同樣檢查', async () => {
        await expect(withTx({ kind: 'party', partyId: 'nope' }, async () => 1)).rejects.toThrow(/partyId/);
        await expect(
          withTx({ kind: 'org', orgId: ORG_A, partyId: 'nope' }, async () => 1),
        ).rejects.toThrow(/partyId/);
        await expect(
          withTx({ kind: 'operator', operatorId: 'nope', orgId: ORG_A, ticketId: 'T-1' }, async () => 1),
        ).rejects.toThrow(/operatorId/);
      });

      it('不認得的脈絡種類被拒絕', async () => {
        await expect(withTx({ kind: 'root' } as unknown as LooseDbContext, async () => 1)).rejects.toThrow(/脈絡/);
      });
    });

    describe('逾時設定', () => {
      it('交易內的 statement_timeout 與 idle_in_transaction_session_timeout 已設定', async () => {
        const rows = await withTx(orgCtx(ORG_A), async (tx) => ({
          statement: (await tx.query<{ v: string }>("SELECT current_setting('statement_timeout') AS v")).rows[0].v,
          idle: (await tx.query<{ v: string }>("SELECT current_setting('idle_in_transaction_session_timeout') AS v")).rows[0].v,
        }));
        expect(rows).toEqual({ statement: '15s', idle: '10s' });
      });
    });

    describe('護欄', () => {
      it('withTx 不得巢狀呼叫', async () => {
        await expect(withTx(orgCtx(ORG_A), async () => withTx(orgCtx(ORG_A), async () => 1))).rejects.toThrow(/巢狀/);
        // 外層失敗後連線已釋放，之後的交易照常
        expect(await notes(orgCtx(ORG_A))).toEqual([]);
      });

      it('交易結束後再用 tx 會丟錯', async () => {
        const leaked = await withTx(orgCtx(ORG_A), async (tx) => tx);
        await expect(leaked.query('SELECT 1')).rejects.toThrow(/已結束/);
      });
    });

    describe('併發', () => {
      it('同時開多個交易，各自的組織脈絡不互相干擾', async () => {
        await insert(ORG_A, 'a1');
        await insert(ORG_B, 'b1');
        const results = await Promise.all(
          Array.from({ length: 12 }, (_, i) => notes(orgCtx(i % 2 ? ORG_B : ORG_A))),
        );
        results.forEach((r, i) => expect(r).toEqual([i % 2 ? 'b1' : 'a1']));
      });
    });
  });
}
