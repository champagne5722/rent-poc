import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, findOrCreateParty, insertCaseMember, listCaseMembers } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { addDays, RENEWAL_ASSUMPTIONS } from '@/lib/contracts/renewal-draft';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getContract, PUT as putContract } from '../contracts/[id]/route';
import { POST as copyContract } from '../contracts/[id]/copy/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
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
  const MAX = RENEWAL_ASSUMPTIONS.lateStartMaxDaysAfterSend;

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

  it('同一個人在兩邊各更正成不同的 Email（來源 A 改 B、續約 A 改 C）：續約案件自己的更正優先，寄到 C，不寄到已被更正掉的 A', async () => {
    const source = await activeLease(SOURCE);
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'after@example.com');
    await correct(caseId, 'lessee', TENANT.tenantEmail, 'renewal.fixed@example.com');
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe('renewal.fixed@example.com');
    await sendOk(copy);
    expect((await recipientOf(copy)).email).toBe('renewal.fixed@example.com');
  });

  it('續約案件把承租人更正成 C 之後，來源案件又把 C 更正成 D：寄到 D，不寄到來源案件已更正掉的 C', async () => {
    const source = await activeLease(SOURCE);
    const { caseId, contractId } = await renew(source.caseId);
    await prepare(contractId);
    await sendOk(contractId);
    await correct(source.caseId, 'lessee', TENANT.tenantEmail, 'c@example.com');
    await correct(caseId, 'lessee', TENANT.tenantEmail, 'c@example.com');
    await correct(source.caseId, 'lessee', 'c@example.com', 'd@example.com');
    const copy = await voidAndCopy(contractId);
    expect((await fieldsOf(copy)).tenantEmail).toBe('d@example.com');
    await sendOk(copy);
  });

  it('建立續約時帶入來源案件現在的共同承租人：不必手動加人就能送簽', async () => {
    const source = await activeLease(SOURCE);
    const coLessee = await addCoLessee(source.caseId, 'co@example.com');
    const { caseId, contractId } = await renew(source.caseId);
    const members = await inA((tx) => listCaseMembers(tx, caseId));
    expect(members.filter((m) => m.relation === 'co_lessee' && m.validUntil === null).map((m) => m.partyId)).toEqual([coLessee]);
    await prepare(contractId);
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual([]);
    expect(check.sendable, JSON.stringify(check.reasons)).toBe(true);
  });

  it('只更正共同承租人的 Email：在來源案件或在續約案件更正都不擋', async () => {
    for (const where of ['source', 'renewal'] as const) {
      const source = await activeLease(SOURCE);
      await addCoLessee(source.caseId, 'co@example.com');
      const { caseId, contractId } = await renew(source.caseId);
      await correct(where === 'source' ? source.caseId : caseId, 'co_lessee', 'co@example.com', 'co.fixed@example.com');
      await prepare(contractId);
      expect(renewalCodesOf(await checkSend(contractId, 'online')), where).toEqual([]);
    }
  });

  it('共同承租人人數不同或換了人：擋下', async () => {
    // 續約建好之後，來源案件才加入共同承租人：人數不同
    const late = await activeLease(SOURCE);
    const lateRenewal = await renew(late.caseId);
    await addCoLessee(late.caseId, 'co@example.com');
    await prepare(lateRenewal.contractId);
    expect(renewalCodesOf(await checkSend(lateRenewal.contractId, 'online'))).toEqual(['renewal_lessee_changed']);
    // 人數相同但換了人：續約案件結束原本那位，加入另一位
    const source = await activeLease(SOURCE);
    await addCoLessee(source.caseId, 'co@example.com');
    const { caseId, contractId } = await renew(source.caseId);
    await inA(async (tx) => {
      const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'co_lessee')!;
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE id = $1`, [member.id]);
    });
    await addCoLessee(caseId, 'other.co@example.com');
    await prepare(contractId);
    expect(renewalCodesOf(await checkSend(contractId, 'online'))).toEqual(['renewal_lessee_changed']);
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
