import { newUlid } from '@/lib/pg/ulid';
import { setMemberDisplayName } from '@/lib/case-store/repository';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, findOrCreateParty, insertCaseMember, listCaseMembers } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { addDays, RENEWAL_START_RULES } from '@/lib/contracts/renewal-draft';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { listTenantCases, loadTenantCaseDetail } from '@/lib/tenant/service';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getContract, PUT as putContract } from '../contracts/[id]/route';
import { POST as copyContract } from '../contracts/[id]/copy/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { POST as mockAdvance } from '../mock/advance/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { checkSend, checkThenSend } from '../contracts/send-check-test-kit';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { POST as postRenewal } from './[id]/renewal/route';

// 續約的送簽前檢查（#1475，規格 #1471）。接縫是 GET /api/contracts/[id]/send-check 與 POST /api/contracts/[id]/send（checkThenSend 斷言兩者一致）。
// 起日規則的邊界與設定值在純函式的測試（src/lib/contracts/renewal-draft.test.ts 的 renewalStartIssue）。
// 「送簽當天」是資料庫的現在換成台灣日期：假時鐘只假造 Date，PGlite 的 now() 讀同一個時鐘，所以資料庫的現在跟著撥。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-renewal-send-check-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});
afterEach(() => vi.useRealTimers());

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Fields = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const fieldsOf = async (contractId: string): Promise<Fields> => ((await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [contractId]))[0] as { fields: Fields }).fields;
const atDay = (day: string) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${day}T12:00:00+08:00`));
};

const TENANT = { tenantName: '王租客', tenantEmail: 'tenant@example.com' };
const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 已核對物件上的生效中租賃自管案件，承租人是 TENANT。 */
async function activeLease(term: { startDate: string; endDate: string }): Promise<{ caseId: string; contractId: string }> {
  const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [data.id, JSON.stringify({ ...TENANT, rent: 20000, deposit: 40000, ...term })]);
  await inA(async (tx) => {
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

/**
 * 續約草稿備到送簽前：存檔（簽名框、線上簽署），再把租期與其他欄位直接寫成指定的值（不經存檔的起日鎖，才做得出到期前的空檔），最後記交付日。
 */
async function prepare(contractId: string, patch: Fields = {}): Promise<void> {
  const saved = await putContract(
    new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: await fieldsOf(contractId), signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }),
    ids(contractId),
  );
  expect(saved.status, await saved.clone().text()).toBe(200);
  if (Object.keys(patch).length > 0) await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify(patch)]);
  await deliverDraft(contractId);
}

const codesOf = (check: { reasons: { code: string }[] }) => check.reasons.map((r) => r.code);
const RENEWAL_CODES = ['renewal_term_overlaps', 'renewal_term_gap', 'renewal_start_too_late', 'renewal_lessee_changed', 'renewal_source_lessee_unclear'];
const renewalCodesOf = (check: { reasons: { code: string }[] }) => codesOf(check).filter((c) => RENEWAL_CODES.includes(c));

describe('起日和上一份的租期（renewal_term_overlaps、renewal_term_gap）', () => {
  const SOURCE = { startDate: '2026-01-01', endDate: '2026-12-31' };

  it('到期前送簽：起日等於迄日的次日，可以送簽', async () => {
    atDay('2026-12-10');
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    await prepare(contractId);
    expect((await fieldsOf(contractId)).startDate).toBe('2027-01-01');
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check, JSON.stringify(check.reasons)).toMatchObject({ sendable: true, reasons: [] });
    expect(res.status).toBe(200);
  });

  it('起日早於或等於來源案件的迄日：擋下 renewal_term_overlaps，送簽也被擋', async () => {
    atDay('2026-12-10');
    // 交付之後不能再改內容（交付日不得早於改動日），所以每個起日各建一件來源案件
    for (const startDate of ['2026-12-01', '2026-12-31']) {
      const { contractId } = await renew((await activeLease(SOURCE)).caseId);
      await prepare(contractId, { startDate, endDate: '2027-12-31' });
      const { res, check } = await checkThenSend(contractId, 'online');
      expect(renewalCodesOf(check), startDate).toEqual(['renewal_term_overlaps']);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('renewal_term_overlaps');
    }
  });

  it('到期前送簽：起日晚於迄日的次日，擋下 renewal_term_gap', async () => {
    atDay('2026-12-10');
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    await prepare(contractId, { startDate: '2027-01-02', endDate: '2027-12-31' });
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_term_gap']);
    expect(check.reasons.find((r) => r.code === 'renewal_term_gap')?.message).toContain('2027-01-01');
  });

  it('迄日當天（台灣日期）送簽算到期前：起日晚於次日仍擋下 renewal_term_gap', async () => {
    atDay('2026-12-31');
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    await prepare(contractId, { startDate: '2027-01-05', endDate: '2027-12-31' });
    expect(renewalCodesOf(await checkSend(contractId, 'online'))).toEqual(['renewal_term_gap']);
  });
});

describe('到期後補簽的起日上限（renewal_start_too_late）', () => {
  const SOURCE = { startDate: '2026-01-01', endDate: '2026-12-31' };
  const SEND_DAY = '2027-01-10';
  /** 上限只讀設定，測試不另寫一次。 */
  const MAX = RENEWAL_START_RULES.lateStartMaxDaysAfterSend;

  it(`起日在迄日的次日到送簽後 ${MAX} 日之間：不擋`, async () => {
    atDay(SEND_DAY);
    for (const startDate of ['2027-01-01', addDays(SEND_DAY, Math.floor(MAX / 2)), addDays(SEND_DAY, MAX)]) {
      const { contractId } = await renew((await activeLease(SOURCE)).caseId);
      await prepare(contractId, { startDate, endDate: addDays(startDate, 364) });
      const check = await checkSend(contractId, 'online');
      expect(renewalCodesOf(check), startDate).toEqual([]);
      expect(check.sendable, `${startDate}：${JSON.stringify(check.reasons)}`).toBe(true);
    }
  });

  it(`起日晚於送簽後 ${MAX} 日：擋下 renewal_start_too_late，訊息寫出最晚的起日`, async () => {
    atDay(SEND_DAY);
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    const startDate = addDays(SEND_DAY, MAX + 1);
    await prepare(contractId, { startDate, endDate: addDays(startDate, 364) });
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_start_too_late']);
    expect(check.reasons.find((r) => r.code === 'renewal_start_too_late')?.message).toContain(addDays(SEND_DAY, MAX));
    expect(res.status).toBe(409);
  });
});

describe('迄日早於起日（PR 1532 審查第 1 項）', () => {
  it('存檔時起日被改回上一份迄日的次日，送出的迄日因此早於起日：送簽前檢查擋下', async () => {
    atDay('2026-12-10');
    const { contractId } = await renew((await activeLease({ startDate: '2026-01-01', endDate: '2026-12-31' })).caseId);
    const draft = await fieldsOf(contractId);
    // 屋主送出 2026-12-15 到 2026-12-20；起日被改回 2027-01-01，迄日照存，迄日早於起日
    const saved = await putContract(
      new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: { ...draft, startDate: '2026-12-15', endDate: '2026-12-20' }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }),
      ids(contractId),
    );
    expect(saved.status).toBe(200);
    expect(await fieldsOf(contractId)).toMatchObject({ startDate: '2027-01-01', endDate: '2026-12-20' });
    await deliverDraft(contractId);
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check.reasons).toContainEqual(expect.objectContaining({ code: 'fields_missing', field: '租期迄日（不得早於起日）' }));
    expect(res.status).toBe(400);
  });
});

describe('承租人和上一份相同（renewal_lessee_changed）', () => {
  const SOURCE = { startDate: '2098-01-01', endDate: '2099-12-31' };
  const ctxOf = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });

  /** 正式的「更正承租人 Email」操作：PATCH /api/cases/[id]/members/[memberId]。relation 是承租人或共同承租人，email 是更正前的 Email。 */
  async function correct(caseId: string, relation: 'lessee' | 'co_lessee', from: string, to: string): Promise<void> {
    const member = (await inA((tx) => listCaseMembers(tx, caseId))).find((m) => m.relation === relation && m.validUntil === null && m.email === from);
    expect(member, `${caseId} 找不到 ${relation} ${from}`).toBeDefined();
    const res = await patchMember(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ email: to }) }), ctxOf(caseId, member!.id));
    expect(res.status, await res.clone().text()).toBe(200);
  }
  const addCoLessee = (caseId: string, email: string) =>
    inA(async (tx) => {
      const partyId = await findOrCreateParty(tx, email, '共同承租人');
      await addCaseMember(tx, caseId, { partyId, relation: 'co_lessee' });
      return partyId;
    });
  /** 送簽後，輪到乙方簽時的收件人 Email（簽署邀請寄到這裡）。 */
  const recipientOf = async (contractId: string) => {
    const body = await json(await getContract(new NextRequest('http://localhost/x'), ids(contractId)));
    return (body.signing_progress as { currentSigner: { role: string; email: string } }).currentSigner;
  };
  /** 送出續約契約；檢查與送簽一致，送簽成功。 */
  async function sendOk(contractId: string): Promise<void> {
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check.sendable, JSON.stringify(check.reasons)).toBe(true);
    expect(res.status).toBe(200);
  }
  /** 撤回簽署中的契約，複製成新草稿並備到送簽前。回傳新草稿的編號。 */
  async function voidAndCopy(contractId: string): Promise<string> {
    expect((await voidContract(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ reason: '承租人的 Email 寫錯' }) }), ids(contractId))).status).toBe(200);
    const copied = await copyContract(new NextRequest('http://localhost/x', { method: 'POST' }), ids(contractId));
    expect(copied.status, await copied.clone().text()).toBe(201);
    const id = (await json(copied)).data.id as string;
    await prepare(id);
    return id;
  }

  it('承租人換成別人：擋下，訊息寫出兩條路（同一位換了 Email 時先在上一件案件更正；換了承租人時另建新案件）', async () => {
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    await prepare(contractId, { tenantName: '別人', tenantEmail: 'someone.else@example.com' });
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_lessee_changed']);
    const message = check.reasons.find((r) => r.code === 'renewal_lessee_changed')!.message;
    expect(message).toContain('先在上一件案件更正');
    expect(message).toContain('另建新案件');
    expect(res.status).toBe(409);
  });

  it('來源案件在續約草稿建好之後更正承租人的 Email（A 改 B）：存檔與送簽都用 B，簽署邀請寄到 B，不擋', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    expect((await fieldsOf(contractId)).tenantEmail).toBe(TENANT.tenantEmail);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    await prepare(contractId);
    expect((await fieldsOf(contractId)).tenantEmail).toBe('after@example.com');
    await sendOk(contractId);
    expect(await recipientOf(contractId)).toMatchObject({ role: 'party_b', email: 'after@example.com' });
  });

  it('續約案件送簽後在續約案件更正承租人的 Email（A 改 C），撤回再複製：新草稿用 C，不擋', async () => {
    const source = await activeLease(SOURCE);
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await correct(caseId, 'lessee', TENANT.tenantEmail, 'renewal.fixed@example.com');
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe('renewal.fixed@example.com');
    await sendOk(copy);
    expect((await recipientOf(copy)).email).toBe('renewal.fixed@example.com');
  });

  it('續約案件簽署中時，來源案件更正承租人的 Email（A 改 B），撤回再複製：新草稿用 B，不擋', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe('after@example.com');
    await sendOk(copy);
    expect((await recipientOf(copy)).email).toBe('after@example.com');
  });

  it('來源 A 改 B 之後，屋主在續約案件把 B 改回 A（來源案件沒有改回）：寄到 A，續約案件之後的更正為準', async () => {
    const source = await activeLease(SOURCE);
    const { caseId, contractId } = await renew(source.caseId);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    await prepare(contractId);
    await sendOk(contractId);
    expect((await recipientOf(contractId)).email).toBe('after@example.com');
    await correct(caseId, 'lessee', 'after@example.com', TENANT.tenantEmail);
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe(TENANT.tenantEmail);
    await sendOk(copy);
    expect((await recipientOf(copy)).email).toBe(TENANT.tenantEmail);
  });

  it('續約案件簽署中時，來源案件把 A 改 C、再把 C 改 D：續約案件的成員跟著改，撤回再複製後寄到 D', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'c@example.com');
    await correct(source.caseId, 'lessee', 'c@example.com', 'd@example.com');
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe('d@example.com');
    await sendOk(copy);
    expect((await recipientOf(copy)).email).toBe('d@example.com');
  });

  it('共同承租人在送簽時才帶入續約案件：草稿時不在續約案件，屋主不用手動加人也能送簽；送簽後是續約案件的成員', async () => {
    const source = await activeLease(SOURCE);
    const coLessee = await addCoLessee(source.caseId, 'co@example.com');
    const { caseId, contractId } = await renew(source.caseId);
    const activeCo = async () => (await inA((tx) => listCaseMembers(tx, caseId))).filter((m) => m.relation === 'co_lessee' && m.validUntil === null).map((m) => m.partyId);
    expect(await activeCo()).toEqual([]);
    await prepare(contractId);
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual([]);
    expect(check.sendable, JSON.stringify(check.reasons)).toBe(true);
    await sendOk(contractId);
    expect(await activeCo()).toEqual([coLessee]);
  });

  it('帶入共同承租人時，姓名只抄來源案件現在有效的那一列：他以前結束過的一段填的姓名不帶進來（#1783）', async () => {
    const source = await activeLease(SOURCE);
    const coLessee = await addCoLessee(source.caseId, 'co@example.com');
    await inA(async (tx) => {
      // 現在有效的那一列沒有填姓名；同一個人以前結束過一段共同承租，那一段填過姓名
      await tx.query(`DELETE FROM org.case_member_names WHERE case_id = $1 AND id IN (SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'co_lessee')`, [source.caseId]);
      const former = newUlid();
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'co_lessee', '[2025-01-01T00:00:00Z,2025-06-01T00:00:00Z)')`,
        [former, kit.orgA, source.caseId, coLessee],
      );
      await setMemberDisplayName(tx, source.caseId, former, '以前那一段填的姓名');
    });
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    const carried = (await inA((tx) => listCaseMembers(tx, caseId))).filter((m) => m.relation === 'co_lessee' && m.validUntil === null);
    expect(carried.map((m) => [m.partyId, m.displayName])).toEqual([[coLessee, '']]);
  });

  it('只更正共同承租人的 Email：在來源案件更正（送簽前或送簽後），或在續約案件更正，都不擋', async () => {
    // 送簽前在來源案件更正：送簽時帶入的是更正後的人
    const before = await activeLease(SOURCE);
    await addCoLessee(before.caseId, 'co@example.com');
    const beforeRenewal = await renew(before.caseId);
    await correct(before.caseId, 'co_lessee', 'co@example.com', 'co.fixed@example.com');
    await prepare(beforeRenewal.contractId);
    expect(renewalCodesOf(await checkSend(beforeRenewal.contractId, 'online'))).toEqual([]);
    // 送簽後在來源案件或續約案件更正，撤回再複製
    for (const where of ['source', 'renewal'] as const) {
      const source = await activeLease(SOURCE);
      await addCoLessee(source.caseId, 'co@example.com');
      const { caseId, contractId } = await renew(source.caseId);
      await prepare(contractId);
      await sendOk(contractId);
      await correct(where === 'source' ? source.caseId : caseId, 'co_lessee', 'co@example.com', 'co.fixed@example.com');
      const copy = await voidAndCopy(contractId);
      expect(renewalCodesOf(await checkSend(copy, 'online')), where).toEqual([]);
    }
  });

  it('屋主手動加減共同承租人：多加一位、或拿掉帶入的那位換成別人，都擋下', async () => {
    // 多加一位：來源案件沒有共同承租人
    const extra = await activeLease(SOURCE);
    const extraRenewal = await renew(extra.caseId);
    await addCoLessee(extraRenewal.caseId, 'other.co@example.com');
    await prepare(extraRenewal.contractId);
    expect(renewalCodesOf(await checkSend(extraRenewal.contractId, 'online'))).toEqual(['renewal_lessee_changed']);
    // 人數相同但換了人：送簽後在續約案件結束帶入的那位、加入另一位，撤回再複製
    const source = await activeLease(SOURCE);
    await addCoLessee(source.caseId, 'co@example.com');
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await inA(async (tx) => {
      const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'co_lessee' && m.validUntil === null)!;
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE id = $1`, [member.id]);
    });
    await addCoLessee(caseId, 'other.co@example.com');
    const copy = await voidAndCopy(contractId);
    expect(renewalCodesOf(await checkSend(copy, 'online'))).toEqual(['renewal_lessee_changed']);
  });

  it('來源案件的有效承租人不是剛好一位（#1268 之前換過人的舊資料）：擋下 renewal_source_lessee_unclear，訊息說明實際原因', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    await inA(async (tx) => {
      await insertCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, 'second@example.com', '第二位'), relation: 'lessee' }, new Date());
    });
    await prepare(contractId);
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_source_lessee_unclear']);
    const message = check.reasons.find((r) => r.code === 'renewal_source_lessee_unclear')!.message;
    expect(message).toContain('2 位');
    expect(message).not.toContain('另建新案件');
  });

  it('來源案件的有效承租人是 0 位：擋下 renewal_source_lessee_unclear', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    await inA(async (tx) => {
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE case_id = $1 AND relation = 'lessee'`, [source.caseId]);
    });
    await prepare(contractId);
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_source_lessee_unclear']);
    expect(check.reasons.find((r) => r.code === 'renewal_source_lessee_unclear')!.message).toContain('0 位');
  });
});

describe('承租人端：被更正掉的地址讀不到續約案件（來源案件的更正帶到續約案件）', () => {
  const SOURCE = { startDate: '2098-01-01', endDate: '2099-12-31' };
  const ctxOf = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
  async function correct(caseId: string, relation: 'lessee' | 'co_lessee', from: string, to: string): Promise<void> {
    const member = (await inA((tx) => listCaseMembers(tx, caseId))).find((m) => m.relation === relation && m.validUntil === null && m.email === from);
    expect(member, `${caseId} 找不到 ${relation} ${from}`).toBeDefined();
    const res = await patchMember(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ email: to }) }), ctxOf(caseId, member!.id));
    expect(res.status, await res.clone().text()).toBe(200);
  }
  const partyOf = (email: string) => inA((tx) => findOrCreateParty(tx, email, email));
  const asTenant = async (email: string) => {
    const partyId = await partyOf(email);
    return { kind: 'party' as const, userId: partyId, partyId, requestId: 't' };
  };
  /** 這個 Email 的人在承租人端列得到續約案件，也讀得到詳情。 */
  async function seesRenewal(email: string, renewalCaseId: string): Promise<{ listed: boolean; detail: boolean }> {
    const rc = await asTenant(email);
    const listed = (await listTenantCases(rc)).some((c) => c.id === renewalCaseId);
    const detail = await loadTenantCaseDetail(rc, renewalCaseId).then(
      () => true,
      () => false,
    );
    return { listed, detail };
  }
  async function signingRenewal(): Promise<{ sourceCaseId: string; caseId: string; contractId: string }> {
    const source = await activeLease(SOURCE);
    await inA(async (tx) => {
      await addCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, 'co@example.com', '共同承租人'), relation: 'co_lessee' });
    });
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check.sendable, JSON.stringify(check.reasons)).toBe(true);
    expect(res.status).toBe(200);
    return { sourceCaseId: source.caseId, caseId, contractId };
  }

  it('建立續約草稿後，共同承租人在承租人端列不到續約案件；送簽後列得到', async () => {
    const source = await activeLease(SOURCE);
    await inA(async (tx) => {
      await addCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, 'co@example.com', '共同承租人'), relation: 'co_lessee' });
    });
    const { caseId, contractId } = await renew(source.caseId);
    expect(await seesRenewal('co@example.com', caseId)).toEqual({ listed: false, detail: false });
    await prepare(contractId);
    const { res } = await checkThenSend(contractId, 'online');
    expect(res.status).toBe(200);
    expect(await seesRenewal('co@example.com', caseId)).toEqual({ listed: true, detail: true });
  });

  it('續約簽署中時在來源案件更正承租人（A 改 B）與共同承租人的 Email：舊地址列不到也讀不到續約案件，新地址讀得到', async () => {
    const { sourceCaseId, caseId } = await signingRenewal();
    expect(await seesRenewal(TENANT.tenantEmail, caseId)).toEqual({ listed: true, detail: true });
    await correct(sourceCaseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    await correct(sourceCaseId, 'co_lessee', 'co@example.com', 'co.fixed@example.com');
    expect(await seesRenewal(TENANT.tenantEmail, caseId)).toEqual({ listed: false, detail: false });
    expect(await seesRenewal('co@example.com', caseId)).toEqual({ listed: false, detail: false });
    expect(await seesRenewal('after@example.com', caseId)).toEqual({ listed: true, detail: true });
    expect(await seesRenewal('co.fixed@example.com', caseId)).toEqual({ listed: true, detail: true });
  });

  it('續約已生效（等起租）時在來源案件更正：舊地址列不到也讀不到續約案件，新地址讀得到', async () => {
    const { sourceCaseId, caseId, contractId } = await signingRenewal();
    const advance = (event: string) => mockAdvance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event }) }));
    expect((await advance('signed')).status).toBe(200);
    expect((await advance('completed')).status).toBe(200);
    expect(((await ownerSql('SELECT state FROM org.cases WHERE id = $1', [caseId]))[0] as { state: string }).state).toBe('active');
    await correct(sourceCaseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    await correct(sourceCaseId, 'co_lessee', 'co@example.com', 'co.fixed@example.com');
    expect(await seesRenewal(TENANT.tenantEmail, caseId)).toEqual({ listed: false, detail: false });
    expect(await seesRenewal('co@example.com', caseId)).toEqual({ listed: false, detail: false });
    expect(await seesRenewal('after@example.com', caseId)).toEqual({ listed: true, detail: true });
    expect(await seesRenewal('co.fixed@example.com', caseId)).toEqual({ listed: true, detail: true });
  });

  it('反方向不帶：在續約案件更正，來源案件的成員不變（舊約的成員由屋主在舊約那一件自己更正）', async () => {
    const { sourceCaseId, caseId } = await signingRenewal();
    await correct(caseId, 'lessee', TENANT.tenantEmail, 'renewal.fixed@example.com');
    const sourceLessees = (await inA((tx) => listCaseMembers(tx, sourceCaseId))).filter((m) => m.relation === 'lessee' && m.validUntil === null).map((m) => m.email);
    expect(sourceLessees).toEqual([TENANT.tenantEmail]);
  });
});

describe('不是續約的租賃契約', () => {
  it('沒有續約的檢查：起日、承租人都不比對', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
    const id = ((await json(res)).data as { id: string }).id;
    await prepare(id, { ...TENANT, rent: 20000, deposit: 40000, startDate: '2030-01-01', endDate: '2030-12-31' });
    expect(renewalCodesOf(await checkSend(id, 'online'))).toEqual([]);
  });
});
