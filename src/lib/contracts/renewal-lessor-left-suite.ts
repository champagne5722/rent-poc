import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as postRenewal } from '@/app/api/cases/[id]/renewal/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { deliverDraft } from '@/app/api/contracts/review-delivery-test-kit';
import { findOrCreateParty, insertCaseMember } from '../case-store';
import { activateCase } from '../case-store/entry-test-kit';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { joinOrg, type RouteDb } from '../pg/route-test-kit';
import { withTx } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import type { SigningMethod } from '../signing-module/provider';
import { SENT, useAbandonKit, type AbandonKit, type Draft } from './abandon-sending-suite';

// 續約草稿建好之後、送簽之前，出租人離開組織（#1783）的測試本體。
// PGlite 版是 renewal-lessor-left.test.ts，真實 PostgreSQL 版是 renewal-lessor-left.pg.test.ts（另有兩個交易真的重疊的案例）。
// 建立續約、備草稿、送簽、撤回與複製都從使用者的入口（route）走，送簽的人是另一位仍在組織裡的同事。
// 使用的測試檔必須照 abandon-sending-suite.ts 的說明自己 vi.mock。

const TENANT = { name: '王小明', email: 'lessee@example.com' };
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** 送簽被擋下時，送簽 API 的回應。說明和建立續約時相同。 */
export const LESSOR_LEFT = { status: 409, body: { error: '這件案件的出租人已經不是組織成員，不能用他的名義續約', code: 'renewal_lessor_left' } };
/** 沒有送出的續約草稿。outbox 是中途停下的送簽留下的紀錄。 */
export const notSent = (outbox: string[] = []) => ({ case: 'draft', contract: 'draft', tasks: 0, outbox });

export interface RenewalDraft {
  /** 用同事的身分操作的續約草稿。 */
  draft: Draft;
  /** 出租人：建立來源案件與續約的人。 */
  lessor: Draft['host'];
}

export function createRenewalKit(d: AbandonKit, db: ConcurrentRouteDb) {
  const kit = db.kit as RouteDb;
  type Host = Draft['host'];
  const colleague: Host = { kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: newUlid(), role: 'admin', requestId: 't' };

  const leave = (who: Host) =>
    kit.asOwner(async (x) => {
      const { rows } = await x.query('DELETE FROM control.org_memberships m USING control.users u WHERE u.id = m.user_id AND m.org_id = $1 AND u.party_id = $2 RETURNING m.id', [who.orgId, who.partyId]);
      expect(rows).toHaveLength(1);
    });
  const rejoin = (who: Host) => joinOrg(kit, who.orgId, who.partyId, 'admin');

  /** 簽名框、線上簽署與交付日都備好、可以送簽的續約草稿。lessorEmail 是出租人在草稿建好之後換的信箱。 */
  async function prepared({ lessorEmail }: { lessorEmail?: string } = {}): Promise<RenewalDraft> {
    const source = await d.build.self_managed_lease();
    const lessor = source.host;
    // 出租人與同事都是組織的成員
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'colleague@example.com', '同事') ON CONFLICT DO NOTHING`, [colleague.partyId]));
    await rejoin(colleague);
    await rejoin(lessor);
    await withTx({ kind: 'org', orgId: lessor.orgId, partyId: lessor.partyId }, async (tx) => {
      await insertCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, TENANT.email, TENANT.name), relation: 'lessee' }, new Date());
    });
    await activateCase(kit, lessor.orgId, source.caseId);
    const res = await callAs(lessor, () => postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), params(source.caseId)));
    expect(res.status, await res.clone().text()).toBe(201);
    const { data } = (await res.json()) as { data: { case_id: string; contract_id: string } };
    const draft: Draft = { caseId: data.case_id, contractId: data.contract_id, host: colleague };
    if (lessorEmail) {
      await kit.asOwner((x) => x.query('UPDATE control.parties SET email = $2 WHERE id = $1', [lessor.partyId, lessorEmail]));
      await d.save(draft, { fields: { landlordEmail: lessorEmail } });
    }
    await d.save(draft, { signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }], signing_method: 'online' });
    await callAs(colleague, () => deliverDraft(draft.contractId));
    return { draft, lessor };
  }

  /** 送簽前檢查列出的原因碼。 */
  async function reasons(draft: Draft): Promise<string[]> {
    const check = await d.sendCheck(draft);
    expect(check).toMatchObject({ status: 200 });
    return (check.body.data as { reasons: { code: string }[] }).reasons.map((r) => r.code);
  }
  /** 簽署任務上出租人那一位的 Email。 */
  const lessorSigner = (draft: Draft) =>
    withTx({ kind: 'org', orgId: colleague.orgId, partyId: colleague.partyId }, async (tx) => {
      const { rows } = await tx.query<{ email: string }>(`SELECT s.email FROM org.signers s JOIN org.sign_tasks t ON t.org_id = s.org_id AND t.id = s.sign_task_id WHERE t.subject_id = $1 AND s.role = 'party_a'`, [draft.contractId]);
      return rows[0]?.email ?? null;
    });

  return { colleague, leave, rejoin, prepared, reasons, lessorSigner };
}

export type RenewalKit = ReturnType<typeof createRenewalKit>;

export function useRenewalKit(open: () => Promise<ConcurrentRouteDb>): { readonly d: AbandonKit; readonly r: RenewalKit; readonly db: ConcurrentRouteDb } {
  const s = useAbandonKit(open);
  let r: RenewalKit;
  beforeAll(() => {
    r = createRenewalKit(s.d, s.db);
  });
  return {
    get d() {
      return s.d;
    },
    get db() {
      return s.db;
    },
    get r() {
      return r;
    },
  };
}

export function describeRenewalLessorLeft(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useRenewalKit(open);
    let draft: Draft;
    let lessor: RenewalDraft['lessor'];
    beforeEach(async () => {
      ({ draft, lessor } = await s.r.prepared());
    }, 60_000);

    describe.each<SigningMethod>(['online', 'paper'])('%s', (method) => {
      it('草稿備好之後出租人離開，同事第一次送簽：檢查與送簽都擋下並說明，不呼叫服務商', async () => {
        await s.r.leave(lessor);
        expect({ reasons: await s.r.reasons(draft), sent: await s.d.send(draft, { method }) }).toEqual({ reasons: ['renewal_lessor_left'], sent: LESSOR_LEFT });
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(draft)).toEqual(notSent());
      });

      it('檢查通過、PDF 也產生了，建立任務之前出租人離開：擋下，不呼叫服務商', async () => {
        expect(await s.d.send(draft, { method, afterRender: () => s.r.leave(lessor) })).toEqual(LESSOR_LEFT);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(draft)).toEqual(notSent());
      });

      it('服務商建立任務的期間出租人離開：送簽不成立，服務商的任務撤回，合約仍是草稿', async () => {
        expect(await s.d.send(draft, { method, during: () => s.r.leave(lessor) })).toEqual(LESSOR_LEFT);
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.stateOf(draft)).toEqual(notSent(['failed']));
      });

      it('出租人仍在組織，由同事送簽：照常送出', async () => {
        expect(await s.r.reasons(draft)).toEqual([]);
        expect(await s.d.send(draft, { method })).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(draft)).toEqual(SENT);
      });
    });

    it('送出之後出租人離開，撤回再複製重送：走同一個關口，擋下', async () => {
      expect(await s.d.send(draft)).toMatchObject({ status: 200 });
      await s.r.leave(lessor);
      expect(await s.d.withdraw(draft)).toMatchObject({ status: 200 });
      const copy = await s.d.copy(draft);
      createTaskHook.created.length = 0;
      expect(await s.d.send(copy)).toEqual(LESSOR_LEFT);
      expect(createTaskHook.created).toEqual([]);
      expect(await s.d.stateOf(copy)).toEqual(notSent());
    });

    it('出租人換了信箱但仍在組織：照常送出，寄到新的信箱', async () => {
      const email = `${newUlid().toLowerCase()}@example.com`;
      const moved = await s.r.prepared({ lessorEmail: email });
      expect(await s.r.reasons(moved.draft)).toEqual([]);
      expect(await s.d.send(moved.draft)).toMatchObject({ status: 200 });
      expect(await s.r.lessorSigner(moved.draft)).toBe(email);
    });

    it('出租人離開後又回到組織：同一份草稿照常送出', async () => {
      await s.r.leave(lessor);
      expect(await s.d.send(draft)).toEqual(LESSOR_LEFT);
      await s.r.rejoin(lessor);
      expect(await s.d.send(draft)).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(draft)).toEqual(SENT);
    });
  });
}
