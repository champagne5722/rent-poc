import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit, verifyChain } from '../audit';
import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { buildCaseEvent } from '../cases';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import type { OrgRole, RequestContext } from '../request-context';
import { handOver, type CaseCustodiesEnv } from './case-custodies-suite';
import { insertCaseEvent, insertCaseMember, listCaseEvents, withCaseHandlerTx, withCaseMemberTx, type CaseHandlerTx } from './index';

// 「今天是誰經手」決定誰能處理案件（#1592）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是 authorize() 與 withCaseHandlerTx 的公開介面：把經手方換掉，看原來的組織與接手的組織各能做什麼，稽核記在誰那裡。
// 應用程式的預設連線（useTxDriver）必須已指到同一個資料庫。

export function describeCaseHandler(label: string, open: () => Promise<CaseCustodiesEnv>): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    const party = newUlid();
    beforeAll(async () => {
      env = await open();
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'handler@example.com', 'x')`, [party]));
    }, 120_000);
    afterAll(() => env?.close());

    const rcOf = (orgId: string, role: OrgRole = 'admin'): Extract<RequestContext, { kind: 'org' }> => ({
      kind: 'org',
      orgId,
      hasPracticeEntity: false,
      userId: newUlid(),
      partyId: party,
      role,
      requestId: 't',
    });

    async function newCase(state = 'active'): Promise<string> {
      const id = newUlid();
      await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '案件')`, [id, env.orgA, state]),
      );
      return id;
    }
    const toB = (caseId: string) => env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to: env.orgB }));

    const outcome = async (p: Promise<unknown>) => {
      try {
        await p;
        return '允許';
      } catch (error) {
        if (error instanceof Forbidden) return error.reason;
        throw error;
      }
    };
    /** 組織直接在自己的脈絡問權限（一般 route 的做法）。 */
    const authorizeAs = (orgId: string, caseId: string) =>
      outcome(
        withTx({ kind: 'org', orgId, partyId: party }, (tx) => {
          bindAccessContext(tx, rcOf(orgId));
          return authorize(tx, 'case_member.manage', { type: 'case', id: caseId });
        }),
      );
    const note = (tx: CaseHandlerTx) =>
      insertCaseEvent(tx, tx.caseId, { event: buildCaseEvent('member_added', new Date(), { note: 'handler' }), actorPartyId: null });
    /** 以現在的經手方（乙）的身分讀甲的案件事件（withCaseHandlerTx 設的三個值）。換手之後甲自己讀不到（#1593）。 */
    const eventsForHandler = (caseId: string) =>
      env.withTx({ kind: 'org', orgId: env.orgB }, async (tx) => {
        await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [env.orgB, caseId, env.orgA]);
        return listCaseEvents(tx, caseId);
      });
    const auditOf = (orgId: string, action: string) =>
      env.withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<{ payload: Record<string, unknown> }>('SELECT payload FROM audit.events WHERE action = $1 ORDER BY seq', [action])).rows.map((r) => r.payload));

    it('判斷的來源是經手紀錄：換手之後，資料所在的組織不能再處理', async () => {
      const caseId = await newCase();
      expect(await authorizeAs(env.orgA, caseId)).toBe('允許');
      await toB(caseId);
      // 前一手連案件都讀不到（#1593），內部的拒絕原因和一件不存在的案件相同
      expect(await authorizeAs(env.orgA, caseId)).toBe('object_not_found');
      expect(await authorizeAs(env.orgA, newUlid())).toBe('object_not_found');
    });

    it('換手之後資料庫的時鐘往回校正：前一手不會又變成經手方', async () => {
      const caseId = await newCase();
      // 迄日比現在晚 30 秒，等於換手之後時鐘往回撥了 30 秒
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query(`UPDATE org.case_custodies SET ended_at = clock_timestamp() + interval '30 seconds' WHERE case_id = $1`, [caseId]);
        await query(
          `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
           SELECT org_id, case_id, $2, 'mandate_ended', $3, ended_at FROM org.case_custodies WHERE case_id = $1`,
          [caseId, env.orgB, newUlid()],
        );
      });
      const ask = (orgId: string) => outcome(withCaseHandlerTx(rcOf(orgId), { caseId, action: 'case_member.manage' }, async () => undefined));
      expect([await ask(env.orgA), await ask(env.orgB)]).toEqual(['object_not_found', '允許']);
    });

    it('同一時間只有一個組織做得到同一個動作', async () => {
      const caseId = await newCase();
      const both = () => Promise.all([env.orgA, env.orgB].map((orgId) => outcome(withCaseHandlerTx(rcOf(orgId), { caseId, action: 'case_member.manage' }, async () => undefined))));
      // PGlite 只有一條連線，Promise.all 會排隊；兩種資料庫的結果相同
      expect(await both()).toEqual(['允許', 'object_not_found']);
      await toB(caseId);
      expect(await both()).toEqual(['object_not_found', '允許']);
    });

    it('接手的組織寫入：資料留在原來的組織，稽核記在接手的組織並帶案件編號，原來的組織看不到', async () => {
      const caseId = await newCase();
      await toB(caseId);
      const seen = await withCaseHandlerTx(rcOf(env.orgB), { caseId, action: 'case_member.manage' }, async (tx) => {
        await note(tx);
        await appendAudit(tx, { action: 'case_member.end', object: { type: 'case_member', id: newUlid() }, payload: { reason: 'test' } });
        return { orgId: tx.orgId, handlerOrgId: tx.handlerOrgId, grant: tx.grant };
      });
      expect(seen).toEqual({ orgId: env.orgA, handlerOrgId: env.orgB, grant: { via: 'host_org', onBehalf: false } });
      expect((await eventsForHandler(caseId)).map((e) => e.payload.note)).toEqual(['handler']);
      expect(await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) => listCaseEvents(tx, caseId))).toEqual([]);
      const stored = await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        return (await query<{ org_id: string }>('SELECT org_id FROM org.case_events WHERE case_id = $1', [caseId])).rows;
      });
      expect(stored).toEqual([{ org_id: env.orgA }]);
      expect(await auditOf(env.orgB, 'case_member.end')).toEqual([{ reason: 'test', caseId }]);
      expect(await auditOf(env.orgA, 'case_member.end')).toEqual([]);
    });

    it('稽核事件自己帶了別的案件編號：整個交易被擋下，不會悄悄改掉', async () => {
      const caseId = await newCase();
      await toB(caseId);
      const other = newUlid();
      const attempt = withCaseHandlerTx(rcOf(env.orgB), { caseId, action: 'case_member.manage' }, async (tx) => {
        await note(tx);
        await appendAudit(tx, { action: 'case_member.add', payload: { caseId: other } });
      });
      await expect(attempt).rejects.toThrow(/案件編號和正在處理的案件不同/);
      expect(await eventsForHandler(caseId)).toEqual([]);
    });

    it('接手的組織寫入之後，兩個組織的稽核鏈都驗得過', async () => {
      const caseId = await newCase();
      await env.withTx({ kind: 'org', orgId: env.orgA, partyId: party }, (tx) => appendAudit(tx, { action: 'case_member.add', payload: { chain: 'a' } }));
      await toB(caseId);
      await withCaseHandlerTx(rcOf(env.orgB), { caseId, action: 'case_member.manage' }, (tx) => appendAudit(tx, { action: 'case_member.end', payload: { chain: 'b' } }));
      for (const orgId of [env.orgA, env.orgB]) {
        const report = await env.withTx({ kind: 'org', orgId }, (tx) => verifyChain(tx));
        expect(report.count).toBeGreaterThan(0);
        expect(report.issues).toEqual([]);
      }
    });

    it('一般的寫入不受影響：稽核仍在自己的鏈，payload 不多欄位，下一個交易不留設定', async () => {
      await env.withTx({ kind: 'org', orgId: env.orgA, partyId: party }, (tx) => appendAudit(tx, { action: 'case.renew', payload: { a: 1 } }));
      expect(await auditOf(env.orgA, 'case.renew')).toEqual([{ a: 1 }]);
    });

    it('角色與案件狀態照舊檢查；沒過就什麼都不寫', async () => {
      const active = await newCase();
      const closed = await newCase('closed');
      await toB(active);
      await toB(closed);
      expect(await outcome(withCaseHandlerTx(rcOf(env.orgB, 'viewer'), { caseId: active, action: 'case_member.manage' }, note))).toBe('viewer_read_only');
      expect(await outcome(withCaseHandlerTx(rcOf(env.orgB), { caseId: closed, action: 'case_member.manage' }, note))).toBe('case_closed_read_only');
      for (const id of [active, closed]) expect(await eventsForHandler(id)).toEqual([]);
    });

    it('不是經手方與案件不存在，是同一個拒絕', async () => {
      const caseId = await newCase();
      const ask = (id: string) => outcome(withCaseHandlerTx(rcOf(env.orgB), { caseId: id, action: 'case_member.manage' }, async () => undefined));
      expect([await ask(caseId), await ask(newUlid())]).toEqual(['object_not_found', 'object_not_found']);
    });

    it('案件成員的交易：資料所在組織的人員仍依經手紀錄判斷，換手之後只剩成員關係', async () => {
      const caseId = await newCase();
      await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) => insertCaseMember(tx, caseId, { partyId: party, relation: 'lessor' }, new Date()));
      await env.asOwner(async (query) => {
        await query(`INSERT INTO control.users (id, party_id) VALUES ($1, $1) ON CONFLICT DO NOTHING`, [party]);
        await query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) SELECT $1, $2, u.id, 'admin' FROM control.users u WHERE u.party_id = $3 ON CONFLICT DO NOTHING`, [newUlid(), env.orgA, party]);
      });
      // case_member.manage 沒有案件成員路徑：通過就代表走的是經手的組織
      const manage = () => outcome(withCaseMemberTx(rcOf(env.orgA), { caseId, action: 'case_member.manage' }, async () => undefined));
      expect(await manage()).toBe('允許');
      await toB(caseId);
      expect(await manage()).toBe('not_granted');
      expect(await outcome(withCaseMemberTx(rcOf(env.orgA), { caseId, action: 'inspection.confirm' }, async () => undefined))).toBe('允許');
    });
  });
}
