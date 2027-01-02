import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getCaseRoute } from '@/app/api/cases/[id]/route';
import { POST as postAdvance } from '@/app/api/cases/[id]/documents/[documentId]/advance/route';
import { POST as postResend } from '@/app/api/cases/[id]/documents/[documentId]/resend/route';
import { POST as postVoid } from '@/app/api/cases/[id]/documents/[documentId]/void/route';
import { POST as postSend } from '@/app/api/cases/[id]/documents/property-disclosure/send/route';
import { createTaskHook, downloadFileHook, vendorCallHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { DELETE as removeMemberRoute } from '@/app/api/org/members/[userId]/route';
import { PLATFORM_ORG_ID } from '@/lib/auth/config';
import { DATA_DIR } from '@/lib/db';
import { callAs, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver, type PausedQuery } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/test-tx';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { resolveEntityClaim } from '@/lib/practice-entities/desk';
import type { RequestContext } from '@/lib/request-context';
import { OTHER_BROKER, useDisclosureKit, type Lease } from './disclosure-sending-suite';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'identity-entry-multistage-')) };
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

// 分成好幾個交易的動作，以第一次提交為成立點（議題 #1789 第二次退回後的定案）：
// 成立之後的服務商回報與結果寫回照樣做完，不因為經手人被移出組織而中斷；經手人的下一個新動作才被拒絕。還沒成立就被移除的，整個動作不成立。
// 另外是經紀人席位：指派之前先鎖住執業主體並核對歸屬，對不上就拒絕，原本的席位不動。
// 只在真實 PostgreSQL 執行。送簽、撤回、指派與移除成員一律是正式的 route；改歸屬是審核台的正式動作。
const adminUrl = process.env.TEST_DATABASE_URL;
type OrgRc = Extract<RequestContext, { kind: 'org' }>;
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

describe.skipIf(!adminUrl)('分成好幾個交易的動作與經紀人席位', () => {
  let pausable: PausableDriver;
  const s = useDisclosureKit(async (): Promise<ConcurrentRouteDb> => {
    const db = await setupPgRouteDb(adminUrl!, 8);
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
    return db;
  });
  const pauses: PausedQuery[] = [];
  const pauseAfter = (sql: RegExp): PausedQuery => {
    const paused = pausable.pauseAfter(sql);
    pauses.push(paused);
    return paused;
  };
  afterEach(() => {
    createTaskHook.during = null;
    downloadFileHook.run = null;
    Object.assign(vendorCallHook, { during: null, canResend: false, resent: [] });
    for (const paused of pauses.splice(0)) paused.resume();
  });

  const owner = <T>(sql: string, values: unknown[] = []) => s.db.kit.asOwner(async (x) => (await x.query<T>(sql, values)).rows);
  /** 有自己帳號的成員：成員資格照這裡寫的，被移除就是被移除。 */
  async function member(orgId: string, role: 'admin' | 'staff'): Promise<OrgRc> {
    const [userId, partyId] = [newUlid(), newUlid()];
    await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, '經手人']);
    await owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await owner('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), orgId, userId, role]);
    return { kind: 'org', orgId, hasPracticeEntity: false, userId, partyId, role, requestId: 't' };
  }
  const status = async (run: Promise<Response>) => (await run).status;
  const send = (as: OrgRc, lease: Lease) => callAs(as, () => status(postSend(req('POST'), params({ id: lease.caseId }))));
  const remove = (as: OrgRc, target: OrgRc) => callAs(as, () => status(removeMemberRoute(req('DELETE'), params({ userId: target.userId }))));
  const read = (as: OrgRc, lease: Lease) => callAs(as, () => status(getCaseRoute(req('GET'), params({ id: lease.caseId }))));
  const documentOf = async (lease: Lease) =>
    (await s.d.inHost<{ id: string }>(`SELECT id FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure' ORDER BY id DESC LIMIT 1`, [lease.caseId]))[0].id;
  async function onDocument(route: typeof postVoid, as: OrgRc, lease: Lease, payload?: unknown): Promise<number> {
    const documentId = await documentOf(lease);
    return callAs(as, () => status(route(req('POST', payload), params({ id: lease.caseId, documentId }))));
  }
  const withdraw = (as: OrgRc, lease: Lease) => onDocument(postVoid, as, lease);
  const resend = (as: OrgRc, lease: Lease) => onDocument(postResend, as, lease);
  const sign = (as: OrgRc, lease: Lease) => onDocument(postAdvance, as, lease, { event: 'signed' });
  /** 說明書已送簽，有一位經手人和一位能移除他的管理員。 */
  async function sent() {
    const lease = await s.d.readyToSend();
    expect(await s.d.send(lease)).toMatchObject({ status: 200 });
    return { lease, actor: await member(s.db.kit.orgB, 'admin'), manager: await member(s.db.kit.orgB, 'admin') };
  }
  async function stillWaiting(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    return !settled;
  }

  describe('送簽', () => {
    it('服務商建立任務的期間，送簽的人被移出組織：這次送簽成立並記下，任務沒有被撤回；他的下一個動作被拒絕', async () => {
      const lease = await s.d.readyToSend();
      const [sender, manager] = [await member(s.db.kit.orgB, 'admin'), await member(s.db.kit.orgB, 'admin')];
      createTaskHook.during = async () => expect(await remove(manager, sender)).toBe(200);
      expect(await send(sender, lease)).toBe(200);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done'] });
      expect(createTaskHook.created).toHaveLength(1);
      expect(createTaskHook.voided).toEqual([]);
      expect(await read(sender, lease)).toBe(401);
    });

    it('送簽之前就被移出組織：不成立，沒有建立任務', async () => {
      const lease = await s.d.readyToSend();
      const [sender, manager] = [await member(s.db.kit.orgB, 'admin'), await member(s.db.kit.orgB, 'admin')];
      expect(await remove(manager, sender)).toBe(200);
      expect(await send(sender, lease)).toBe(401);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: [] });
      expect(createTaskHook.created).toEqual([]);
    });
  });

  describe('撤回', () => {
    it('撤回已經排進待辦之後被移出組織：移除等那個交易結束，撤回照樣做完；他的下一個動作被拒絕', async () => {
      const lease = await s.d.readyToSend();
      expect(await s.d.send(lease)).toMatchObject({ status: 200 });
      const [actor, manager] = [await member(s.db.kit.orgB, 'admin'), await member(s.db.kit.orgB, 'admin')];
      const paused = pauseAfter(/INSERT INTO org\.outbox/);
      const withdrawing = withdraw(actor, lease);
      await paused.reached;
      const removing = remove(manager, actor);
      expect(await stillWaiting(removing)).toBe(true);
      paused.resume();
      expect(await withdrawing).toBe(200);
      expect(await removing).toBe(200);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'voided' });
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(await read(actor, lease)).toBe(401);
    });

    it('服務商處理撤回的期間被移出組織：撤回照樣寫回；他的下一個動作被拒絕', async () => {
      const { lease, actor, manager } = await sent();
      vendorCallHook.during = async () => expect(await remove(manager, actor)).toBe(200);
      expect(await withdraw(actor, lease)).toBe(200);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'voided', outbox: ['done', 'done'] });
      expect(await read(actor, lease)).toBe(401);
    });

    it('撤回之前就被移出組織：不成立，文件仍在簽署中，沒有向服務商撤回', async () => {
      const lease = await s.d.readyToSend();
      expect(await s.d.send(lease)).toMatchObject({ status: 200 });
      const [actor, manager] = [await member(s.db.kit.orgB, 'admin'), await member(s.db.kit.orgB, 'admin')];
      expect(await remove(manager, actor)).toBe(200);
      expect(await withdraw(actor, lease)).toBe(401);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing' });
      expect(createTaskHook.voided).toEqual([]);
    });
  });

  describe('重寄', () => {
    it('服務商寄信的期間被移出組織：重寄成立並記下是誰重寄的；他的下一個動作被拒絕', async () => {
      const { lease, actor, manager } = await sent();
      vendorCallHook.canResend = true;
      vendorCallHook.during = async () => expect(await remove(manager, actor)).toBe(200);
      expect(await resend(actor, lease)).toBe(200);
      expect(vendorCallHook.resent).toHaveLength(1);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done', 'done'] });
      const audits = await s.d.inHost(`SELECT actor_id AS actor FROM audit.events WHERE action = 'signing.resend' AND object_id = $1`, [await documentOf(lease)]);
      expect(audits).toEqual([{ actor: actor.partyId }]);
      expect(await resend(actor, lease)).toBe(401);
    });

    it('重寄之前就被移出組織：不成立，沒有寄信', async () => {
      const { lease, actor, manager } = await sent();
      vendorCallHook.canResend = true;
      expect(await remove(manager, actor)).toBe(200);
      expect(await resend(actor, lease)).toBe(401);
      expect(vendorCallHook.resent).toEqual([]);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done'] });
    });
  });

  describe('模擬簽署', () => {
    it('最後一位簽完、保存已簽文件的期間被移出組織：完成成立，文件存好；他的下一個動作被拒絕', async () => {
      const { lease, actor, manager } = await sent();
      const signers = await s.d.signersOf(lease);
      for (let i = 1; i < signers.length; i++) expect(await sign(manager, lease)).toBe(200);
      let removed: number | null = null;
      downloadFileHook.run = async () => {
        removed ??= await remove(manager, actor);
        return new TextEncoder().encode('已簽文件');
      };
      expect(await sign(actor, lease)).toBe(200);
      expect(removed).toBe(200);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'completed', outbox: ['done', 'done'] });
      const files = await s.d.inHost('SELECT f.kind, f.status FROM org.sign_task_files f JOIN org.sign_tasks t ON t.id = f.sign_task_id WHERE t.subject_id = $1', [await documentOf(lease)]);
      expect(files).toEqual([{ kind: 'signed_pdf', status: 'saved' }]);
      expect(await sign(actor, lease)).toBe(401);
    });
  });

  describe('經紀人席位', () => {
    /** 現在的經紀人席位：誰、哪個組織派的。 */
    async function seatOf(lease: Lease): Promise<{ partyId: string; assignedBy: string | null }> {
      const [seat] = await s.d.inHost<{ id: string; party_id: string }>(`SELECT id, party_id FROM org.case_members WHERE case_id = $1 AND slot = 'lease.broker' AND upper_inf(valid_period)`, [lease.caseId]);
      const [basis] = await owner<{ assigned_by_org_id: string | null }>('SELECT assigned_by_org_id FROM registry.case_seat_basis WHERE member_id = $1', [seat.id]);
      return { partyId: seat.party_id, assignedBy: basis?.assigned_by_org_id ?? null };
    }

    it('指派讀過候選人之後，執業主體被改判給別的組織：指派被拒絕並說明，原本的席位不動', async () => {
      const lease = await s.d.readyToSend();
      const before = await seatOf(lease);
      expect(before).toEqual({ partyId: s.d.broker.partyId, assignedBy: s.db.kit.orgA });

      // 審核台的正式動作：先讓業別失效（有已驗證的業別時不能改判），再把統編改判給認領方
      const [claimantOrg, claimId, operatorId] = [newUlid(), newUlid(), newUlid()];
      const [{ id: entityId, tax_id: taxId }] = await owner<{ id: string; tax_id: string }>('SELECT id, tax_id FROM registry.practice_entities WHERE org_id = $1', [s.db.kit.orgA]);
      await owner(`INSERT INTO control.orgs (id, name) VALUES ($1, '認領方')`, [claimantOrg]);
      const operatorParty = newUlid();
      await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [operatorParty, `${operatorParty.toLowerCase()}@example.com`, '營運者']);
      await owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [operatorId, operatorParty]);
      await owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
      await owner(
        `INSERT INTO registry.review_items (id, type, subject_type, subject_id, status, payload, created_at) VALUES ($1, 'entity_claim', 'practice_entity', $2, 'open', $3, now())`,
        [claimId, entityId, JSON.stringify({ claimant_org_id: claimantOrg, tax_id: taxId, name: '被認領的公司', entity_type: 'company', kinds: ['brokerage'], submissions: {} })],
      );
      const reassign = async () => {
        await owner(`UPDATE registry.practice_licenses SET state = 'pending' WHERE entity_id = $1`, [entityId]);
        return withTx({ kind: 'operator', operatorId, orgId: PLATFORM_ORG_ID, ticketId: 'claim:test' }, (tx) => resolveEntityClaim(tx as OrgTx, claimId, { decision: 'to_claimant', note: '認領方提供登記證明', applicantNote: null }));
      };

      const paused = pauseAfter(/registry\.org_employments\(\)/);
      const assigning = s.d.assignBroker(lease, OTHER_BROKER);
      await paused.reached;
      expect(await reassign()).toMatchObject({ status: 'resolved' });
      paused.resume();
      expect(await assigning).toMatchObject({ status: 409, body: { code: 'broker_not_signable' } });
      expect(await seatOf(lease)).toEqual(before);
    });
  });
});
