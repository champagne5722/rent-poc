import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as tenantCase } from '@/app/api/tenant/cases/[id]/route';
import { GET as tenantSignedPdf } from '@/app/api/tenant/cases/[id]/signed-pdf/route';
import { GET as tenantCases } from '@/app/api/tenant/cases/route';
import { copyContractAsDraft, createContract, getContract } from '../contracts';
import { withTx } from '../pg/database';
import { actAsContext } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { applySigningResult } from '../transitions';
import type { ContractFields } from '../types';
import { addCaseMember, attachContract, findOrCreateParty, insertCaseMember, listCaseEvents, listCaseMembers, replaceTenantMemberEmail } from './index';
import { onContractOutcomeForCase, onContractSentForCase } from './contract-subscription';
import { listActiveTenants } from './current-lessee';

// 換承租人之後重新送簽的成員與讀取（#1268）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是送簽的訂閱（onContractSentForCase）、更正 email，與承租人端的讀取 route。讀取拒絕靠成員有效期、authorize() 與資料庫的讀取政策。
// 從 route 送簽、撤回、複製的整段流程在 src/app/api/cases/case-tenant-switch.route.test.ts。
// 使用的測試檔必須自己 vi.mock('@/lib/current-request-context')，讓承租人端 route 讀到 actAsContext 的身分。

export interface TenantSwitchEnv {
  /** 已存在的組織。withTx 的全域連線已指到測試資料庫，身分是 app_rw。 */
  orgId: string;
  close(): Promise<void>;
}

/** `concurrentConnections`：每個交易各自一條連線。PGlite 只有一條，兩個交易互等的案例只在真實 PostgreSQL 執行。 */
export function describeTenantSwitch(label: string, open: () => Promise<TenantSwitchEnv>, options: { concurrentConnections?: boolean } = {}): void {
  describe(label, () => {
    let env: TenantSwitchEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const inOrg = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: env.orgId }, fn);
    const freshEmail = (name: string) => `${name}-${newUlid().toLowerCase()}@example.com`;

    /** 在案件掛一份新草稿，成為目前的合約。 */
    const draft = (caseId: string, tenantEmail: string) =>
      inOrg(async (tx) => {
        const fields = { landlordName: '王出租', landlordEmail: 'landlord@example.com', tenantName: '承租人', tenantEmail, propertyName: '', propertyAddress: '', rent: 20000, deposit: 40000, startDate: '2027-01-01', endDate: '2027-12-31', payDay: 5, extra: '' };
        const id = await createContract(tx, { property_id: null, contract_type: 'lease', fields: fields as unknown as ContractFields, case_id: caseId });
        await attachContract(tx, caseId, id);
        return id;
      });
    const newCase = async () => {
      const caseId = newUlid();
      await inOrg((tx) => tx.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, 'draft', 'self_managed', 'lease', '測試案件')`, [caseId, env.orgId]));
      return caseId;
    };
    /** 和簽署模組同一個順序：合約先轉移，再通知案件，同一個交易。 */
    const send = (contractId: string) =>
      inOrg(async (tx) => {
        await applySigningResult(tx, contractId, { type: 'sent', first: { role: 'party_b', name: '承租人', email: 'x@example.com' } });
        await onContractSentForCase(tx, (await getContract(tx, contractId))!);
      });
    const settle = (contractId: string, type: 'declined' | 'voided') =>
      inOrg(async (tx) => {
        await tx.query('UPDATE org.contracts SET status = $2 WHERE id = $1', [contractId, type]);
        await onContractOutcomeForCase(tx, contractId, type === 'declined' ? { type, signerIndex: 0, reason: null } as never : ({ type } as never));
      });
    /** 送簽給 A，再拒簽或撤回。 */
    async function declinedByA(how: 'declined' | 'voided' = 'declined') {
      const caseId = await newCase();
      const a = freshEmail('a');
      const contractId = await draft(caseId, a);
      await send(contractId);
      await settle(contractId, how);
      return { caseId, contractId, a };
    }

    const activeLessees = async (caseId: string) => (await inOrg((tx) => listCaseMembers(tx, caseId))).filter((m) => m.relation === 'lessee' && m.validUntil === null).map((m) => m.email);
    const memberEvents = async (caseId: string) => (await inOrg((tx) => listCaseEvents(tx, caseId))).map((e) => e.type).filter((t) => t.startsWith('member_'));
    const correct = (caseId: string, from: string, to: string) =>
      inOrg(async (tx) => {
        const member = (await listCaseMembers(tx, caseId)).find((m) => m.email === from)!;
        return replaceTenantMemberEmail(tx, caseId, member.id, { email: to });
      });

    const partyIdOf = (email: string) => inOrg(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email])).rows[0].id);
    const actAsTenant = async (email: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId: await partyIdOf(email), requestId: 't' });
    const read = async (route: typeof tenantCase, caseId: string) => {
      const res = await route(new NextRequest('http://localhost/api/x'), { params: Promise.resolve({ id: caseId }) });
      return { status: res.status, body: await res.text(), headers: [...res.headers.entries()] };
    };
    /** 案件、合約與已簽檔案的回應都和案件不存在時完全相同；清單沒有這件案件；資料庫的讀取政策也看不到列。 */
    async function expectShutOut(email: string, caseId: string) {
      await actAsTenant(email);
      for (const route of [tenantCase, tenantSignedPdf]) {
        const answer = await read(route, caseId);
        expect(answer.status).toBe(404);
        expect(answer).toEqual(await read(route, newUlid()));
      }
      expect(await (await tenantCases()).json()).toEqual({ data: [] });
      const partyId = await partyIdOf(email);
      const visible = await withTx({ kind: 'party', partyId }, async (tx) => [
        (await tx.query('SELECT 1 FROM org.cases WHERE id = $1', [caseId])).rows.length,
        (await tx.query('SELECT 1 FROM org.contracts WHERE case_id = $1', [caseId])).rows.length,
      ]);
      expect(visible).toEqual([0, 0]);
    }
    const expectReads = async (email: string, caseId: string) => {
      await actAsTenant(email);
      expect((await read(tenantCase, caseId)).status).toBe(200);
    };

    it.each(['declined', 'voided'] as const)('合約 %s 後換人：前一位讀不到，新的承租人讀得到', async (how) => {
      const { caseId, a } = await declinedByA(how);
      await expectReads(a, caseId);
      const c = freshEmail('c');
      const next = await draft(caseId, c);
      await send(next);
      expect(await activeLessees(caseId)).toEqual([c]);
      await expectShutOut(a, caseId);
      await expectReads(c, caseId);
    });

    it('換人後簽完：前一位下載已簽檔案的回應和案件不存在相同', async () => {
      const { caseId, a } = await declinedByA();
      const c = freshEmail('c');
      const next = await draft(caseId, c);
      await send(next);
      await inOrg(async (tx) => {
        await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [next]);
        await onContractOutcomeForCase(tx, next, { type: 'completed' } as never);
      });
      await expectShutOut(a, caseId);
      // 沒有存檔案，所以新的承租人得到「暫時無法下載」，不是「案件不存在」
      await actAsTenant(c);
      expect((await read(tenantSignedPdf, caseId)).body).toContain('已簽合約暫時無法下載');
    });

    it.each(['', '沒有填 email'])('合約上承租人的 email 是「%s」，找不到新承租人：前一位也失去讀取權', async (bad) => {
      const { caseId, a } = await declinedByA();
      await send(await draft(caseId, bad));
      expect(await activeLessees(caseId)).toEqual([]);
      expect(await memberEvents(caseId)).toEqual(['member_added', 'member_ended']);
      await expectShutOut(a, caseId);
    });

    it('更正過 email 的同一位承租人不是換人，合約上仍是更正前的 email 也一樣', async () => {
      const { caseId, a } = await declinedByA();
      const next = await draft(caseId, a);
      const [b, d] = [freshEmail('b'), freshEmail('d')];
      expect(await correct(caseId, a, b)).toMatchObject({ ok: true });
      expect(await correct(caseId, b, d)).toMatchObject({ ok: true });
      await send(next);
      expect(await activeLessees(caseId)).toEqual([d]);
      expect(await memberEvents(caseId)).toEqual(['member_added', 'member_replaced', 'member_replaced']);
      for (const email of [a, b]) await expectShutOut(email, caseId);
    });

    it('既有的案件有兩位有效的承租人：下一次送簽只留合約上的那一位', async () => {
      const { caseId, a } = await declinedByA();
      const c = freshEmail('c');
      await inOrg(async (tx) => insertCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, c, 'C'), relation: 'lessee' }, new Date()));
      expect(await activeLessees(caseId)).toEqual([a, c]);
      await send(await draft(caseId, c));
      expect(await activeLessees(caseId)).toEqual([c]);
      await expectShutOut(a, caseId);
    });

    it('既有的案件裡更正前與更正後的 email 都有效：留更正後的，更正前的讀不到', async () => {
      const { caseId, a } = await declinedByA();
      const b = freshEmail('b');
      expect(await correct(caseId, a, b)).toMatchObject({ ok: true });
      // #1268 之前，照舊的 email 再送簽會把更正前的人加回來
      await inOrg(async (tx) => insertCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, a, 'A'), relation: 'lessee' }, new Date()));
      expect(await activeLessees(caseId)).toEqual([b, a]);
      await send(await draft(caseId, a));
      expect(await activeLessees(caseId)).toEqual([b]);
      await expectShutOut(a, caseId);
    });

    it('前一位承租人同時是共同承租人：只結束承租人的關係，共同承租人不動', async () => {
      const { caseId, a } = await declinedByA();
      await inOrg(async (tx) => addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, a, 'A'), relation: 'co_lessee' }));
      await send(await draft(caseId, freshEmail('c')));
      expect((await inOrg((tx) => listCaseMembers(tx, caseId))).filter((m) => m.email === a).map((m) => [m.relation, m.validUntil === null])).toEqual([['co_lessee', true], ['lessee', false]]);
    });

    it('依關係列出有效的承租人與共同承租人，已結束的不列', async () => {
      const { caseId, a } = await declinedByA();
      const [c, d] = [freshEmail('c'), freshEmail('d')];
      await inOrg(async (tx) => addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, d, '共同承租人'), relation: 'co_lessee' }));
      await send(await draft(caseId, c));
      const emails = (relation: 'lessee' | 'co_lessee') => inOrg(async (tx) => (await listActiveTenants(tx, caseId, relation)).map((m) => m.email));
      expect(await emails('lessee')).toEqual([c]);
      expect(await emails('co_lessee')).toEqual([d]);
      expect(await activeLessees(caseId)).not.toContain(a);
    });

    it('案件目前的合約還是草稿，送出的是另一份：照樣換人，前一位讀不到', async () => {
      const { caseId, a } = await declinedByA();
      const c = freshEmail('c');
      const other = await draft(caseId, c);
      await draft(caseId, a);
      await send(other);
      expect(await activeLessees(caseId)).toEqual([c]);
      await expectShutOut(a, caseId);
    });

    it('案件目前的合約在簽署中，又送出另一份：成員不變，另一份的承租人讀不到案件', async () => {
      const { caseId, a } = await declinedByA();
      const c = freshEmail('c');
      const stale = await draft(caseId, c);
      await send(await draft(caseId, a));
      await send(stale);
      expect(await activeLessees(caseId)).toEqual([a]);
      await expectReads(a, caseId);
    });

    it.runIf(options.concurrentConnections)('換人送簽和更正 email 同時進行：不互等，最後只有合約上的那一位', async () => {
      for (let i = 0; i < 5; i += 1) {
        const { caseId, a } = await declinedByA();
        const c = freshEmail('c');
        const next = await draft(caseId, c);
        await Promise.all([send(next), correct(caseId, a, freshEmail('b'))]);
        expect(await activeLessees(caseId)).toEqual([c]);
        await expectShutOut(a, caseId);
      }
    });

    /** 開一個交易，做完 `before` 之後停住，叫 release 才做 `after` 並提交。 */
    function holdTx<T>(before: (tx: OrgTx) => Promise<void>, after: (tx: OrgTx) => Promise<T>) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let ready!: () => void;
      const held = new Promise<void>((resolve) => (ready = resolve));
      const done = inOrg(async (tx) => {
        await before(tx);
        ready();
        await gate;
        return after(tx);
      });
      // before 失敗時不要停在 held
      return { held: Promise.race([held, done.then(() => undefined)]), release, done };
    }
    async function untilSomeoneWaits(): Promise<void> {
      for (let i = 0; i < 200; i += 1) {
        const { rows } = await inOrg((tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted'));
        if (rows[0].n > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('等了 5 秒，沒有連線在等鎖');
    }

    it.runIf(options.concurrentConnections)('同一件案件的兩份合約同時送簽：不互等，兩份都送出，承租人是目前合約上的那一位', async () => {
      const { caseId, a } = await declinedByA();
      const [c, d] = [freshEmail('c'), freshEmail('d')];
      const older = await draft(caseId, c);
      const current = await draft(caseId, d);
      const sending = (contractId: string) =>
        holdTx(
          async (tx) => {
            await applySigningResult(tx, contractId, { type: 'sent', first: { role: 'party_b', name: '承租人', email: 'x@example.com' } });
          },
          async (tx) => onContractSentForCase(tx, (await getContract(tx, contractId))!),
        );
      // 兩個交易各自鎖住自己的合約，再通知案件。先走的是較早的那一份：它要等目前的合約，這時不得已經握有案件
      const [first, second] = [sending(older), sending(current)];
      await Promise.all([first.held, second.held]);
      first.release();
      await untilSomeoneWaits();
      second.release();
      await Promise.all([first.done, second.done]);

      const statuses = await inOrg(async (tx) => [(await getContract(tx, older))!.status, (await getContract(tx, current))!.status]);
      expect(statuses).toEqual(['awaiting_tenant', 'awaiting_tenant']);
      expect(await activeLessees(caseId)).toEqual([d]);
      await expectShutOut(a, caseId);
    });

    it.runIf(options.concurrentConnections)('更正 email 還沒提交時複製：複製等它完成，新草稿帶更正後的 email', async () => {
      const { caseId, contractId, a } = await declinedByA();
      const b = freshEmail('b');
      const correcting = holdTx(
        async (tx) => {
          const member = (await listCaseMembers(tx, caseId)).find((m) => m.email === a)!;
          expect(await replaceTenantMemberEmail(tx, caseId, member.id, { email: b })).toMatchObject({ ok: true });
        },
        async () => undefined,
      );
      await correcting.held;
      const copying = inOrg((tx) => copyContractAsDraft(tx, contractId));
      await untilSomeoneWaits();
      correcting.release();
      const [, copyId] = await Promise.all([correcting.done, copying]);
      const copied = (await inOrg((tx) => getContract(tx, copyId!)))!;
      expect(copied.fields).toMatchObject({ tenantName: '承租人', tenantEmail: b });
    });
  });
}
