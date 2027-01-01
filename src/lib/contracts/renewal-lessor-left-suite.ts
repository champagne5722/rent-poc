import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as postRenewal } from '@/app/api/cases/[id]/renewal/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { findOrCreateParty, insertCaseMember } from '../case-store';
import { activateCase } from '../case-store/entry-test-kit';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { joinOrg, type RouteDb } from '../pg/route-test-kit';
import { withTx } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import type { SigningMethod } from '../signing-module/provider';
import { getAssignments } from '../practitioner-assignment/repository';
import { SENDS, SENT, useAbandonKit, type AbandonKit, type Draft } from './abandon-sending-suite';

// 自營租賃的草稿建好之後、送簽之前，出租人離開組織（#1783）的測試本體。第一次出租與續約走同一個關口，同一組案例各跑一次。
// 業者的合約（包租、轉租、委託管理、委託租賃）由指派的簽署人簽：送簽的途中他離開組織，也由同一個關口擋下。
// PGlite 版是 renewal-lessor-left.test.ts，真實 PostgreSQL 版是 renewal-lessor-left.pg.test.ts（另有兩個交易真的重疊的案例）。
// 建立合約與續約、備草稿、送簽、撤回與複製都從使用者的入口（route）走，送簽的人是另一位仍在組織裡的同事。
// 使用的測試檔必須照 abandon-sending-suite.ts 的說明自己 vi.mock。

const TENANT = { name: '王小明', email: 'lessee@example.com' };
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
/** 簽名框與線上簽署都備好。 */
const READY = { signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }], signing_method: 'online' };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** 送簽被擋下時，送簽 API 的回應。第一次出租與續約相同。 */
export const LESSOR_LEFT = {
  status: 409,
  body: { error: '出租人已離開組織，重新加入後可沿用這份草稿。若要放棄案件再從物件重建，先確認上一份租約的房子是否已歸還，租約到期未歸還時，換承租人請先完成退租點交，同一組織與原承租人續租免做退租點交。', code: 'lessor_left' },
};
/** 沒有送出的草稿。outbox 是中途停下的送簽留下的紀錄。 */
export const notSent = (outbox: string[] = []) => ({ case: 'draft', contract: 'draft', tasks: 0, outbox });

/** 第一次出租，或續約。 */
export type LeaseSource = 'first' | 'renewal';
export interface RenewalDraft {
  /** 用同事的身分操作的草稿。 */
  draft: Draft;
  /** 出租人：建立案件的人。續約時也是建立來源案件的人。 */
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

  /** 簽名框、線上簽署與交付日都備好、可以送簽的草稿。lessorEmail 是出租人在草稿建好之後換的信箱。 */
  async function prepared(from: LeaseSource, { lessorEmail }: { lessorEmail?: string } = {}): Promise<RenewalDraft> {
    const source = await d.build.self_managed_lease();
    const lessor = source.host;
    // 出租人與同事都是組織的成員
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'colleague@example.com', '同事') ON CONFLICT DO NOTHING`, [colleague.partyId]));
    await rejoin(colleague);
    await rejoin(lessor);
    // 第一次出租：填好、交付過的草稿。換信箱要在交付之前，所以由出租人另開一份還沒交付的
    if (from === 'first' && !lessorEmail) return { draft: { ...source, host: colleague }, lessor };
    const draft = from === 'first' ? { ...(await recreated(source, lessor)), host: colleague } : await renewed(source);
    if (lessorEmail) {
      await kit.asOwner((x) => x.query('UPDATE control.parties SET email = $2 WHERE id = $1', [lessor.partyId, lessorEmail]));
      await d.save(draft, { fields: { landlordEmail: lessorEmail } });
    }
    await d.save(draft, READY);
    await d.deliver(draft);
    return { draft, lessor };
  }

  /** 來源案件生效之後，由出租人建立的續約草稿。 */
  async function renewed(source: Draft): Promise<Draft> {
    const lessor = source.host;
    await withTx({ kind: 'org', orgId: lessor.orgId, partyId: lessor.partyId }, async (tx) => {
      await insertCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, TENANT.email, TENANT.name), relation: 'lessee' }, new Date());
    });
    await activateCase(kit, lessor.orgId, source.caseId);
    const res = await callAs(lessor, () => postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), params(source.caseId)));
    expect(res.status, await res.clone().text()).toBe(201);
    const { data } = (await res.json()) as { data: { case_id: string; contract_id: string } };
    return { caseId: data.case_id, contractId: data.contract_id, host: colleague };
  }

  /** 放棄案件，由 host 從同一個物件建立新的合約。承租人、租期與租金照原本那一份，還沒交付。 */
  async function recreated(draft: Draft, host: Host): Promise<Draft> {
    const [old] = await withTx({ kind: 'org', orgId: colleague.orgId, partyId: colleague.partyId }, async (tx) =>
      (await tx.query<{ property_id: string; fields: Record<string, unknown> }>('SELECT property_id, fields FROM org.contracts WHERE id = $1', [draft.contractId])).rows,
    );
    expect(await d.abandon(draft)).toMatchObject({ status: 200 });
    const next = await d.created(host, { property_id: old.property_id, case_kind: 'lease' });
    const { tenantName, tenantEmail, startDate, endDate, rent } = old.fields;
    await d.save(next, { fields: { tenantName, tenantEmail, startDate, endDate, rent }, ...READY });
    return next;
  }
  /** 出租人離開之後的出路：同事重建，填到可以送簽。 */
  async function rebuilt(draft: Draft): Promise<Draft> {
    const next = await recreated(draft, colleague);
    await d.deliver(next);
    return next;
  }

  /** 業者的合約指派的當事人簽署人（成員資格的編號）。 */
  async function signedBy(draft: Draft): Promise<string> {
    const seats = await withTx({ kind: 'org', orgId: draft.host.orgId, partyId: draft.host.partyId }, (tx) => getAssignments(tx, draft.contractId));
    const signer = seats.find((a) => a.partySignerId)?.partySignerId;
    expect(signer).toBeTruthy();
    return signer!;
  }
  /** 業者的簽署人離開組織。回傳的函式讓他回來，同一個組織的其他案例才能接著用。 */
  async function signerLeaves(membershipId: string): Promise<() => Promise<void>> {
    const row = await kit.asOwner(async (x) => (await x.query('DELETE FROM control.org_memberships WHERE id = $1 RETURNING *', [membershipId])).rows[0] as Record<string, unknown>);
    expect(row).toBeTruthy();
    const columns = Object.keys(row);
    return () => kit.asOwner(async (x) => void (await x.query(`INSERT INTO control.org_memberships (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row))));
  }
  /** 業者組織的另一位管理員，用來送簽。 */
  async function practiceColleague(host: Host): Promise<Host> {
    const partyId = newUlid();
    await kit.asOwner((x) => x.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, '業者的同事']));
    await joinOrg(kit, host.orgId, partyId, 'admin');
    return { ...host, userId: newUlid(), partyId };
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

  return { colleague, leave, rejoin, prepared, rebuilt, signedBy, signerLeaves, practiceColleague, reasons, lessorSigner };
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

    describe.each<{ name: string; from: LeaseSource }>([
      { name: '第一次出租', from: 'first' },
      { name: '續約', from: 'renewal' },
    ])('$name', ({ from }) => leaseCases(s, from));

    describe('業者的合約：指派的簽署人離開組織', () => practiceCases(s));
  });
}

type Suite = ReturnType<typeof useRenewalKit>;

function leaseCases(s: Suite, from: LeaseSource): void {
  let draft: Draft;
  let lessor: RenewalDraft['lessor'];
  beforeEach(async () => {
    ({ draft, lessor } = await s.r.prepared(from));
  }, 60_000);

  describe.each<SigningMethod>(['online', 'paper'])('%s', (method) => {
    it('草稿備好之後出租人離開，同事第一次送簽：檢查與送簽都擋下並說明，不呼叫服務商', async () => {
      await s.r.leave(lessor);
      expect({ reasons: await s.r.reasons(draft), sent: await s.d.send(draft, { method }) }).toEqual({ reasons: ['lessor_left'], sent: LESSOR_LEFT });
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
    const moved = await s.r.prepared(from, { lessorEmail: email });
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

  it('出租人離開之後的出路：放棄案件，由同事從物件建立新的合約，送得出去，簽署人是同事', async () => {
    await s.r.leave(lessor);
    const next = await s.r.rebuilt(draft);
    expect(await s.r.reasons(next)).toEqual([]);
    expect(await s.d.send(next)).toMatchObject({ status: 200 });
    expect(await s.r.lessorSigner(next)).toBe('colleague@example.com');
    expect(await s.d.stateOf(draft)).toMatchObject({ case: 'aborted', tasks: 0 });
  });
}

/** 業者的合約由指派的簽署人簽。送簽前就離開的，送簽前檢查原本就會擋；這裡量的是檢查之後才離開。 */
const PRACTICE_SENDS = SENDS.filter(({ kind }) => kind !== 'self_managed_lease' && kind !== 'managed_lease');

function practiceCases(s: Suite): void {
  it.each(PRACTICE_SENDS)('$name：服務商建立任務的期間簽署人離開，送簽不成立並說明，任務撤回，合約仍是草稿', async ({ kind, method }) => {
    const built = await s.d.build[kind]();
    const draft = { ...built, host: await s.r.practiceColleague(built.host) };
    const signer = await s.r.signedBy(draft);
    let back = async () => {};
    try {
      const sent = await s.d.send(draft, { method, during: async () => void (back = await s.r.signerLeaves(signer)) });
      expect(sent).toEqual({ status: 409, body: { error: expect.stringMatching(/^(包租業|受託人)的當事人簽署人剛離開組織，這次沒有送出。請在草稿重新指派簽署人$/), code: 'party_signer_mismatch' } });
      expect(createTaskHook.created).toHaveLength(1);
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(await s.d.stateOf(draft)).toEqual(notSent(['failed']));
      // 送簽前檢查列出同一個原因碼，畫面連到草稿的執業人員簽章區
      expect(await s.r.reasons(draft)).toContain('party_signer_mismatch');
    } finally {
      await back();
    }
  });

  it('轉租：建立案件的人離開組織，但簽署人還在，照常送出', async () => {
    const built = await s.d.build.sublease();
    const host = await s.r.practiceColleague(built.host);
    const creator = await s.r.practiceColleague(built.host);
    // 案件的出租人成員（建立案件的人）換成另一位，他接著離開組織。簽署人是指派的那一位，沒有變
    await withTx({ kind: 'org', orgId: host.orgId, partyId: host.partyId }, async (tx) => {
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() + interval '1 microsecond', '[)') WHERE case_id = $1 AND relation = 'lessor'`, [built.caseId]);
      await insertCaseMember(tx, built.caseId, { partyId: creator.partyId, relation: 'lessor' }, new Date());
    });
    await s.r.leave(creator);
    expect(await s.d.send({ ...built, host })).toMatchObject({ status: 200 });
  });
}
