import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import { actAs, actAsContext, joinOrg, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as send } from '../contracts/[id]/send/route';
import { POST as mockAdvance } from '../mock/advance/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { POST as postRenewal } from './[id]/renewal/route';

// 案件詳情讀得到續約的狀態與來源（#1475，規格 #1471）。接縫是 loadCaseDetailNext（案件詳情頁的讀取）回的 renewal 與 nextStep。
// now 由呼叫端帶入，案件詳情的「今天」是它的台灣日期。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-renewal-detail-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});
afterEach(() => vi.useRealTimers());

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const noon = (day: string) => new Date(`${day}T12:00:00+08:00`);
const TENANT = { tenantName: '王租客', tenantEmail: 'tenant@example.com' };
const SOURCE = { startDate: '2026-01-01', endDate: '2026-12-31' };

async function activeLease(term = SOURCE): Promise<{ caseId: string; contractId: string }> {
  const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [data.id, JSON.stringify({ ...TENANT, rent: 20000, deposit: 40000, ...term })]);
  await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    await insertCaseMember(tx, data.case_id, { partyId: await findOrCreateParty(tx, TENANT.tenantEmail, TENANT.tenantName), relation: 'lessee' }, new Date());
  });
  await activateCase(kit, kit.orgA, data.case_id, term);
  return { caseId: data.case_id, contractId: data.id };
}

async function renew(caseId: string): Promise<{ caseId: string; contractId: string }> {
  const res = await postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), ids(caseId));
  expect(res.status, await res.clone().text()).toBe(201);
  const data = (await json(res)).data as { case_id: string; contract_id: string };
  return { caseId: data.case_id, contractId: data.contract_id };
}

async function detail(caseId: string, day = '2026-12-10'): Promise<CaseDetailView> {
  const loaded = await loadCaseDetailNext(caseId, noon(day));
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return loaded.detail;
}

describe('來源案件：能不能續約、快到期', () => {
  it('生效中的租賃自管案件：能續約；迄日前 60 日內或已屆滿時快到期是 true，其餘是 false', async () => {
    const { caseId } = await activeLease();
    for (const [day, soon] of [
      ['2026-10-31', false],
      ['2026-11-01', true],
      ['2026-12-31', true],
      ['2027-01-05', true],
    ] as const) {
      expect((await detail(caseId, day)).renewal, day).toMatchObject({ canRenew: true, blockCode: null, expiringSoon: soon, renewalCase: null, renewedFrom: null });
    }
  });

  it('不是生效中：不能續約，原因碼 case_not_in_force', async () => {
    const { caseId } = await activeLease();
    await ownerSql(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
    // 迄日已過，但不是生效中：快到期是 false
    expect((await detail(caseId, '2027-01-05')).renewal).toMatchObject({ canRenew: false, blockCode: 'case_not_in_force', expiringSoon: false });
  });

  it('不是租賃自管的案件：不能續約，原因碼 not_self_managed_lease', async () => {
    const { caseId } = await activeLease();
    await ownerSql(`UPDATE org.cases SET business_type = 'managed' WHERE id = $1`, [caseId]);
    expect((await detail(caseId)).renewal).toMatchObject({ canRenew: false, blockCode: 'not_self_managed_lease', expiringSoon: false });
  });
});

describe('來源案件已有續約案件', () => {
  it('讀取回續約案件的編號與狀態、不能續約（renewal_exists）；下一步說明續約進行到哪裡並指向續約案件', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    const view = await detail(source.caseId);
    expect(view.renewal).toMatchObject({ canRenew: false, blockCode: 'renewal_exists', renewalCase: { caseId: renewal.caseId, state: 'draft' } });
    expect(view.nextStep).toMatchObject({ headline: expect.stringContaining('續約'), linkCaseId: renewal.caseId });
    await ownerSql(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [renewal.caseId]);
    expect((await detail(source.caseId)).nextStep.headline).toContain('簽署中');
    // 續約案件簽完：起租日之前寫「從哪一天起算」，之後寫「新租期已開始」，和續約案件的 phase 同一個界線
    await ownerSql(`UPDATE org.cases SET state = 'active', term_start = '2027-01-01', term_end = '2027-12-31' WHERE id = $1`, [renewal.caseId]);
    expect((await detail(source.caseId, '2026-12-31')).nextStep).toMatchObject({ headline: '續約已簽約，新租期從 2027-01-01 起算', linkCaseId: renewal.caseId });
    expect((await detail(source.caseId, '2027-01-01')).nextStep.headline).toBe('續約已簽約，新租期已開始');
  });

  it('續約案件被放棄後：回到能續約，下一步不再指向它', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    await ownerSql(`UPDATE org.cases SET state = 'aborted' WHERE id = $1`, [renewal.caseId]);
    const view = await detail(source.caseId);
    expect(view.renewal).toMatchObject({ canRenew: true, blockCode: null, renewalCase: null });
    expect(view.nextStep.linkCaseId ?? null).toBeNull();
  });
});

describe('續約案件：續約自哪一件、等起租或新租期中、舊約延續到哪一天', () => {
  it('讀取回來源案件的編號、標題、租期迄日；不是續約的案件這一項是 null', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    const [row] = (await ownerSql('SELECT title FROM org.cases WHERE id = $1', [source.caseId])) as { title: string }[];
    expect((await detail(renewal.caseId)).renewal?.renewedFrom).toEqual({ caseId: source.caseId, title: row.title, termEnd: '2026-12-31' });
    expect((await detail(source.caseId)).renewal?.renewedFrom).toBeNull();
  });

  it('來源案件那一側也讀得到續約的起租日與舊約延續到哪一天：續約還是草稿時取契約草稿的起日', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    expect((await detail(source.caseId)).renewal).toMatchObject({ renewalCase: { caseId: renewal.caseId, startDate: '2027-01-01' }, sourceContinuesUntil: '2026-12-31' });
    await ownerSql(`UPDATE org.contracts SET fields = fields || '{"startDate":"2027-02-15","endDate":"2028-02-14"}'::jsonb WHERE id = $1`, [renewal.contractId]);
    expect((await detail(source.caseId, '2027-01-20')).renewal).toMatchObject({ renewalCase: { startDate: '2027-02-15' }, sourceContinuesUntil: '2027-02-14' });
    // 和續約案件那一側取同一個起日
    expect((await detail(renewal.caseId, '2027-01-20')).renewal?.startDate).toBe('2027-02-15');
  });

  it('來源契約照舊條件延續到新契約起日的前一日', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    expect((await detail(renewal.caseId)).renewal?.sourceContinuesUntil).toBe('2026-12-31');
    await ownerSql(`UPDATE org.contracts SET fields = fields || '{"startDate":"2027-02-15","endDate":"2028-02-14"}'::jsonb WHERE id = $1`, [renewal.contractId]);
    expect((await detail(renewal.caseId, '2027-01-20')).renewal?.sourceContinuesUntil).toBe('2027-02-14');
  });

  it('簽完而起租日還沒到：已簽約，等起租（awaiting_start）；起租日到了：新租期中（in_term）；還沒簽完是 null', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    expect((await detail(renewal.caseId)).renewal?.phase).toBeNull();
    await ownerSql(`UPDATE org.cases SET state = 'active', term_start = '2027-01-01', term_end = '2027-12-31' WHERE id = $1`, [renewal.caseId]);
    expect((await detail(renewal.caseId, '2026-12-31')).renewal?.phase).toBe('awaiting_start');
    expect((await detail(renewal.caseId, '2027-01-01')).renewal?.phase).toBe('in_term');
  });
});

describe('簽署中而起租日已過：只提醒，不擋簽署，不自動撤回', () => {
  const SIGNATURE_FIELDS = [
    { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
    { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
  ];
  const at = (day: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(noon(day));
  };

  it('到期前送簽、到期後還沒簽完：讀取與下一步提醒兩件事；之後雙方照常簽完，契約從原訂的起租日起算', async () => {
    at('2026-12-20');
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    const draft = ((await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [renewal.contractId]))[0] as { fields: Record<string, unknown> }).fields;
    const saved = await putContract(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ fields: draft, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }), ids(renewal.contractId));
    expect(saved.status).toBe(200);
    await deliverDraft(renewal.contractId);
    const sent = await send(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ method: 'online' }) }), ids(renewal.contractId));
    expect(sent.status, await sent.clone().text()).toBe(200);

    // 起租日 2027-01-01 當天還不提醒
    expect((await detail(renewal.caseId, '2027-01-01')).renewal?.startPassedWhileSigning).toBe(false);
    const late = await detail(renewal.caseId, '2027-01-05');
    expect(late.state).toBe('signing');
    expect(late.renewal?.startPassedWhileSigning).toBe(true);
    expect(late.nextStep).toMatchObject({ tone: 'warning' });
    expect(late.nextStep.headline).toContain('2027-01-01');
    expect(late.nextStep.headline).toContain('撤回');

    // 系統沒有自動撤回：照常簽完
    at('2027-01-05');
    const advance = (event: string) => mockAdvance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: renewal.contractId, event }) }));
    expect((await advance('signed')).status).toBe(200);
    expect((await json(await advance('completed'))).data.status).toBe('completed');
    const signed = (await ownerSql(`SELECT state, to_char(term_start, 'YYYY-MM-DD') AS term_start FROM org.cases WHERE id = $1`, [renewal.caseId]))[0] as { state: string; term_start: string };
    expect(signed).toEqual({ state: 'active', term_start: '2027-01-01' });
    const done = await detail(renewal.caseId, '2027-01-05');
    expect(done.renewal).toMatchObject({ startPassedWhileSigning: false, phase: 'in_term' });
  });
});

describe('讀得到案件的人才讀得到', () => {
  it('別的組織讀不到來源案件與續約案件；承租人（個人身分）讀不到案件詳情', async () => {
    const source = await activeLease();
    const renewal = await renew(source.caseId);
    // 別的組織的使用者（不是案件成員）
    const stranger = newUlid();
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: stranger, partyId: stranger, role: 'admin', requestId: 't' });
    expect((await loadCaseDetailNext(source.caseId, noon('2026-12-10'))).kind).toBe('not_found');
    expect((await loadCaseDetailNext(renewal.caseId, noon('2026-12-10'))).kind).toBe('not_found');
    // 從別的組織讀的案件成員（同一位出租人）只看到成員的概況，沒有續約資料。
    // 自管租賃的出租人要仍是 A 組織的成員，成員列才算數（migration 0610）
    await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
    actAs(kit.orgB);
    for (const caseId of [source.caseId, renewal.caseId]) {
      const loaded = await loadCaseDetailNext(caseId, noon('2026-12-10'));
      expect(loaded.kind).toBe('ok');
      if (loaded.kind === 'ok') expect({ scope: loaded.detail.scope, renewal: loaded.detail.renewal }).toEqual({ scope: 'member', renewal: undefined });
    }
    const tenant = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => findOrCreateParty(tx, TENANT.tenantEmail, TENANT.tenantName));
    actAsContext({ kind: 'party', userId: tenant, partyId: tenant, requestId: 't' });
    expect((await loadCaseDetailNext(source.caseId, noon('2026-12-10'))).kind).toBe('forbidden');
  });
});
