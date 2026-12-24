import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCaseMember, findOrCreateParty, insertCaseMember, listCaseMembers, replaceTenantMemberEmail } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { PUT as putContract } from '../contracts/[id]/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { checkSend, checkThenSend } from '../contracts/send-check-test-kit';
import { POST as postRenewal } from './[id]/renewal/route';

// 續約的送簽前檢查（#1475，規格 #1471）。接縫是 GET /api/contracts/[id]/send-check 與 POST /api/contracts/[id]/send（checkThenSend 斷言兩者一致）。
// 起日規則的邊界與設定值在純函式的測試（src/lib/contracts/renewal-draft.test.ts 的 renewalStartIssue）。
// 「送簽當天」是資料庫的現在換成台灣日期：假時鐘只假造 Date，PGlite 的 now() 讀同一個時鐘，所以資料庫的現在跟著撥。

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
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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
const RENEWAL_CODES = ['renewal_term_overlaps', 'renewal_term_gap', 'renewal_start_too_late', 'renewal_lessee_changed'];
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

  it('起日在迄日的次日到送簽後 31 日之間：不擋', async () => {
    atDay(SEND_DAY);
    for (const startDate of ['2027-01-01', '2027-01-20', addDays(SEND_DAY, 31)]) {
      const { contractId } = await renew((await activeLease(SOURCE)).caseId);
      await prepare(contractId, { startDate, endDate: addDays(startDate, 364) });
      const check = await checkSend(contractId, 'online');
      expect(renewalCodesOf(check), startDate).toEqual([]);
      expect(check.sendable, `${startDate}：${JSON.stringify(check.reasons)}`).toBe(true);
    }
  });

  it('起日晚於送簽後 31 日：擋下 renewal_start_too_late，訊息寫出最晚的起日', async () => {
    atDay(SEND_DAY);
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    const startDate = addDays(SEND_DAY, 32);
    await prepare(contractId, { startDate, endDate: addDays(startDate, 364) });
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_start_too_late']);
    expect(check.reasons.find((r) => r.code === 'renewal_start_too_late')?.message).toContain(addDays(SEND_DAY, 31));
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

  it('承租人換成別人：擋下', async () => {
    const { contractId } = await renew((await activeLease(SOURCE)).caseId);
    await prepare(contractId, { tenantName: '別人', tenantEmail: 'someone.else@example.com' });
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual(['renewal_lessee_changed']);
    expect(res.status).toBe(409);
  });

  it('只更正承租人的 Email（來源案件的更正紀錄對得到同一個人）：不擋', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    // 續約草稿建好之後，才在來源案件更正承租人的 Email；草稿上仍是更正前的 Email
    await inA(async (tx) => {
      const member = (await listCaseMembers(tx, source.caseId)).find((m) => m.relation === 'lessee')!;
      expect(await replaceTenantMemberEmail(tx, source.caseId, member.id, { email: 'after@example.com' })).toMatchObject({ ok: true });
    });
    await prepare(contractId);
    expect((await fieldsOf(contractId)).tenantEmail).toBe(TENANT.tenantEmail);
    const check = await checkSend(contractId, 'online');
    expect(renewalCodesOf(check)).toEqual([]);
    expect(check.sendable, JSON.stringify(check.reasons)).toBe(true);
  });

  it('人數不同：來源案件有共同承租人、續約案件沒有時擋下；續約案件也加入同一位時不擋', async () => {
    const source = await activeLease(SOURCE);
    const { caseId, contractId } = await renew(source.caseId);
    const coLessee = await inA(async (tx) => {
      const partyId = await findOrCreateParty(tx, 'co@example.com', '共同承租人');
      await addCaseMember(tx, source.caseId, { partyId, relation: 'co_lessee' });
      return partyId;
    });
    await prepare(contractId);
    expect(renewalCodesOf(await checkSend(contractId, 'online'))).toEqual(['renewal_lessee_changed']);
    await inA((tx) => addCaseMember(tx, caseId, { partyId: coLessee, relation: 'co_lessee' }));
    expect(renewalCodesOf(await checkSend(contractId, 'online'))).toEqual([]);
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
