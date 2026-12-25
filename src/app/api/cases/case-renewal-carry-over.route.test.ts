import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember, listCaseMembers, replaceTenantMemberEmail } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { placeMovable } from '@/lib/movables/test-kit';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { PUT as putContract } from '../contracts/[id]/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { checkSend } from '../contracts/send-check-test-kit';
import { PUT as putPremises } from '../properties/[id]/premises/route';
import { POST as postRenewal } from './[id]/renewal/route';
import { RENEWAL_KEY_SOURCE } from '@/lib/contracts/renewal-draft';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FAKE_ACCOUNT, FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { newUlid } from '@/lib/pg/ulid';

// 續約草稿帶入上一份契約（#1474，規格 #1471）。接縫是 POST /api/cases/[id]/renewal 建出來的草稿，與 PUT /api/contracts/[id] 存檔。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。純函式（租期預設、帶入規則）在 src/lib/contracts/renewal-draft.test.ts。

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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rowsOf = <T>(sql: string, params: unknown[] = []) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

type Fields = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fieldsOf = async (contractId: string): Promise<Fields> => (await rowsOf<{ fields: Fields }>('SELECT fields FROM org.contracts WHERE id = $1', [contractId]))[0].fields;

/** 上一份契約的內容：每一類都填成和新草稿的預設值不同的值，另外放幾個「平台會重新帶入」的舊值。 */
const PREVIOUS = {
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  partyB: { phone: '0912345678', mailingAddress: '台北市中山區某路 2 號' },
  rent: 31234,
  deposit: 62468,
  payDay: 17,
  extra: '特約：不得飼養寵物',
  // 租賃合約沒有這個鍵：驗「不認得的鍵照樣帶入」，不逐欄列舉
  someKeyTheTemplateDoesNotKnow: { a: 1, b: ['x', 'y'] },
  // 平台重新帶入的欄位：上一份的舊值
  landlordName: '舊的出租人名稱',
  propertyName: '舊物件名',
  propertyAddress: '舊地址',
  propertyType: '舊類型',
  propertySize: 999,
  rightsScope: { kind: 'share', num: 1, den: 3 },
  equipmentAnnex: [{ movableId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', provider: 'host', name: 'STALE舊設備', quantity: 1, repair: 'landlord', note: '' }],
  reviewDeliveredOn: '2020-01-01',
  review_delivered_on: '2020-01-01',
};

/** 組織 A 的已核對物件上，建租賃自管案件，填上一份的內容，加承租人成員，推到生效中（合約已簽完）。 */
async function activeLease(opts: { startDate?: string; endDate?: string; patch?: Fields; omit?: string[]; payeeAccount?: string } = {}): Promise<{ caseId: string; contractId: string; propertyId: string; verifiedLandlordName: string }> {
  const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  // 平台建立草稿時帶入的出租人姓名，就是現在核對過的姓名；下面會先蓋上舊名稱
  const verifiedLandlordName = ((await fieldsOf(data.id)).landlordName ?? '') as string;
  const startDate = opts.startDate ?? '2098-01-01';
  const endDate = opts.endDate ?? '2099-12-31';
  const patch = { ...PREVIOUS, startDate, endDate, ...opts.patch };
  await ownerSql(`UPDATE org.contracts SET fields = (fields || $2::jsonb) ${(opts.omit ?? []).map((k) => `- '${k}'`).join(' ')} WHERE id = $1`, [data.id, JSON.stringify(patch)]);
  // 收款帳號（#1336）在草稿時才能寫，所以在推到生效之前存
  if (opts.payeeAccount) await ownerSql(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, data.id, opts.payeeAccount]);
  await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    await insertCaseMember(tx, data.case_id, { partyId: await findOrCreateParty(tx, patch.tenantEmail, '帳號的顯示名稱'), relation: 'lessee' }, new Date());
  });
  await activateCase(kit, kit.orgA, data.case_id, { startDate, endDate });
  return { caseId: data.case_id, contractId: data.id, propertyId, verifiedLandlordName };
}

async function renew(caseId: string): Promise<{ caseId: string; contractId: string }> {
  const res = await postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), ids(caseId));
  expect(res.status, await res.clone().text()).toBe(201);
  const data = (await json(res)).data as { case_id: string; contract_id: string };
  return { caseId: data.case_id, contractId: data.contract_id };
}

const putFields = (contractId: string, fields: Fields) =>
  putContract(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields }) }), ids(contractId));

describe('帶入上一份契約的值', () => {
  it('當事人與條件逐類帶入：承租人姓名、Email、聯絡資料；租金、押金、繳款日、特約', async () => {
    const source = await activeLease();
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft).toMatchObject({
      tenantName: '王租客',
      tenantEmail: 'tenant@example.com',
      partyB: PREVIOUS.partyB,
      rent: 31234,
      deposit: 62468,
      payDay: 17,
      extra: '特約：不得飼養寵物',
    });
  });

  it('不認得的鍵照樣帶入：上一份有、範本不認得的鍵，草稿照帶（用「不帶入的清單」，不逐欄列舉）', async () => {
    const source = await activeLease();
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft.someKeyTheTemplateDoesNotKnow).toEqual(PREVIOUS.someKeyTheTemplateDoesNotKnow);
  });

  it('上一份的租金與押金和物件的預設值不同時，草稿用上一份的值', async () => {
    const source = await activeLease();
    // 物件的預設租金設成和上一份不同的數字，新草稿的底是這個值；草稿必須用上一份的值蓋過去
    await ownerSql('UPDATE org.properties SET default_rent = 18888 WHERE id = $1', [source.propertyId]);
    const [property] = await rowsOf<{ default_rent: number | null }>('SELECT default_rent FROM org.properties WHERE id = $1', [source.propertyId]);
    expect(property.default_rent).toBe(18888);
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect([draft.rent, draft.deposit]).toEqual([31234, 62468]);
  });

  it('承租人的 Email 在來源案件更正過時，草稿用更正後的 Email', async () => {
    const source = await activeLease();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const member = (await listCaseMembers(tx, source.caseId)).find((m) => m.relation === 'lessee')!;
      expect(await replaceTenantMemberEmail(tx, source.caseId, member.id, { email: 'after@example.com' })).toMatchObject({ ok: true });
    });
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft.tenantEmail).toBe('after@example.com');
    expect(draft.tenantName).toBe('王租客');
    // 更正 Email 不算換人（#1277、#1337）：承租人的聯絡資料保留
    expect(draft.partyB).toEqual(PREVIOUS.partyB);
    // 續約草稿不帶 partyBEmail 這個存檔暫存記錄
    expect(draft).not.toHaveProperty('partyBEmail');
  });

  it('帶入的規則沿用複製草稿：來源契約的乙方不是案件現在的承租人時，姓名與 Email 換成現在的，前一位的聯絡資料不帶', async () => {
    const source = await activeLease({ patch: { tenantEmail: 'previous@example.com', tenantName: '前一位' } });
    // 案件現在的承租人是另一個人，案件的另一份合約上有他的姓名
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const old = (await listCaseMembers(tx, source.caseId)).find((m) => m.relation === 'lessee')!;
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE id = $1`, [old.id]);
      await insertCaseMember(tx, source.caseId, { partyId: await findOrCreateParty(tx, 'current@example.com', 'current'), relation: 'lessee' }, new Date());
    });
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft.tenantEmail).toBe('current@example.com');
    expect(draft.partyB).toBeUndefined();
    expect(draft.rent).toBe(31234);
  });
});

describe('平台重新帶入的欄位不取上一份的值', () => {
  it('出租人是現在核對過的姓名與 Email；房子的標示、權利範圍、設備附件是新草稿的內容，不是上一份契約的舊值', async () => {
    const source = await activeLease();
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    const [property] = await rowsOf<{ name: string; address: string; type: string; size: number | null }>('SELECT name, address, type, size FROM org.properties WHERE id = $1', [source.propertyId]);
    expect(draft).toMatchObject({ propertyName: property.name, propertyAddress: property.address, propertyType: property.type, propertySize: property.size });
    expect(source.verifiedLandlordName).not.toBe('');
    expect(source.verifiedLandlordName).not.toBe('舊的出租人名稱');
    expect(draft.landlordName).toBe(source.verifiedLandlordName);
    expect(draft.landlordEmail).toBe((await rowsOf<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [TEST_PARTY_ID]))[0].email);
    expect(draft.rightsScope).not.toEqual(PREVIOUS.rightsScope);
    expect(JSON.stringify(draft.equipmentAnnex ?? [])).not.toContain('STALE');
  });

  it('登記標示是物件現在的那一份，不是上一份契約欄位裡的舊標示（#1474、#1481）', async () => {
    const oldMark = { landSection: '舊段', landLotNos: '1', mainUse: '住家用' };
    const newMark = { landSection: '新段', landLotNos: '2', mainUse: '集合住宅' };
    const source = await activeLease({ patch: { premises: oldMark } });
    expect((await fieldsOf(source.contractId)).premises).toEqual(oldMark);
    const res = await putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ mark: newMark }) }), ids(source.propertyId));
    expect(res.status, await res.clone().text()).toBe(200);
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft.premises).toEqual(newMark);
  });

  it('上一份契約有登記標示、物件現在沒有時，續約草稿沒有這個鍵（不帶上一份的舊標示）', async () => {
    const source = await activeLease({ patch: { premises: { landSection: '舊段', landLotNos: '1', mainUse: '住家用' } } });
    // 物件沒有登記過標示（activeLease 不寫 registry.premises_marks），上一份契約的欄位裡有舊標示
    expect((await fieldsOf(source.contractId)).premises).toBeDefined();
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect('premises' in draft).toBe(false);
  });

  it('新草稿的每一個鍵都分類過：續約時取新草稿的值，或取上一份的值（RENEWAL_KEY_SOURCE）', async () => {
    // 正式的建立路徑：POST /api/contracts 走 createCaseDraftFromProperty。物件的資料填齊：預設租金、使用中的動產、登記標示
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    await ownerSql('UPDATE org.properties SET default_rent = 20000 WHERE id = $1', [propertyId]);
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => placeMovable(tx, propertyId, '冷氣'));
    const mark = { landSection: '新段', landLotNos: '2', mainUse: '集合住宅' };
    expect((await putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ mark }) }), ids(propertyId))).status).toBe(200);
    const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
    expect(res.status, await res.clone().text()).toBe(201);
    const fresh = await fieldsOf(((await json(res)).data as { id: string }).id);
    expect(fresh.premises).toEqual(mark);
    const unclassified = Object.keys(fresh).filter((key) => !(key in RENEWAL_KEY_SOURCE));
    expect(
      unclassified,
      `新草稿多了沒有分類的鍵：${unclassified.join('、')}。到 src/lib/contracts/renewal-draft.ts 的 RENEWAL_KEY_SOURCE 決定續約時取新草稿的值（new_draft）或上一份的值（previous）`,
    ).toEqual([]);
  });

  it('租賃標的與當事人聯絡資料（#1337）：建號是物件現在的，租賃範圍等約定與兩方的聯絡資料帶上一份的，他項權利與查封每次重新確認', async () => {
    const lessor = { registeredAddress: '出租人戶籍地址', mailingAddress: '出租人通訊地址', phone: '0911000111' };
    const premisesTerms = { scope: 'whole', parkingUse: 'night', otherNote: '另有儲藏室', encumbrance: 'yes', encumbranceKind: '抵押權', seizure: 'no' };
    const source = await activeLease({ patch: { propertyBuildingNo: '舊建號-000', premisesTerms, partyA: lessor } });
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    // 建號取新草稿的（物件現在的建號資料），不是上一份寫的舊值；物件的建號是 5 碼加 3 碼的格式
    expect(draft.propertyBuildingNo).toMatch(/^\d{5}-\d{3}$/);
    expect(draft.premisesTerms).toEqual({ scope: 'whole', parkingUse: 'night', otherNote: '另有儲藏室' });
    expect(draft.partyA).toEqual(lessor);
    expect(draft.partyB).toEqual(PREVIOUS.partyB);
  });

  it('住宅租賃契約 v7 的附件一與附件三（#1492）：內容帶上一份的，填表日期空白、送簽前列為缺漏，其餘業者改得動', async () => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7');
    const repair = { ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '2026-12-24' };
    const source = await activeLease({ patch: { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: repair } });
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    expect(draft).toMatchObject({ templateVersion: 7, conditionAnnex: { ...FILLED_LEASE_CONDITION_ANNEX, filledOn: '' }, tenantRepairAnnex: { ...repair, filledOn: '' } });
    expect((await checkSend(contractId)).reasons.map((r) => r.field)).toContain('現況確認書請填填表日期');
    const edited = { ...draft.conditionAnnex, filledOn: '2099-12-01' };
    expect((await putFields(contractId, { conditionAnnex: edited })).status).toBe(200);
    expect((await fieldsOf(contractId)).conditionAnnex).toEqual(edited);
    // 來源契約沒有被改寫
    expect((await fieldsOf(source.contractId)).conditionAnnex.filledOn).toBe(FILLED_LEASE_CONDITION_ANNEX.filledOn);
  });

  it('設備附件是租賃單位現在使用中的動產，不是上一份合約的舊設備', async () => {
    const source = await activeLease();
    // 上一份合約建好之後，租賃單位新增一件使用中的動產
    const movable = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => placeMovable(tx, source.propertyId, '冷氣'));
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    const annex = (draft.equipmentAnnex ?? []) as { movableId: string }[];
    expect(annex.map((row) => row.movableId)).toContain(movable.id);
    expect(JSON.stringify(annex)).not.toContain('STALE');
    expect(annex.map((row) => row.movableId)).not.toContain('01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  it('房子的標示和同一間房子的新草稿相同', async () => {
    const source = await activeLease();
    const renewed = await fieldsOf((await renew(source.caseId)).contractId);
    // 同一個物件的另一份新草稿：來源案件放棄後，同一間房子可以再開新案件
    await ownerSql(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [source.caseId]);
    const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: source.propertyId, case_kind: 'lease' }) }));
    expect(res.status, await res.clone().text()).toBe(201);
    const fresh = await fieldsOf(((await json(res)).data as { id: string }).id);
    for (const key of ['propertyName', 'propertyAddress', 'propertyType', 'propertySize', 'rightsScope', 'equipmentAnnex']) expect(renewed[key]).toEqual(fresh[key]);
  });
});

describe('不帶入的東西', () => {
  it('草稿沒有審閱交付日、沒有簽署紀錄；來源契約沒有被改寫', async () => {
    const source = await activeLease();
    const before = await rowsOf('SELECT id, status, fields, review_delivered_on, signature_fields FROM org.contracts WHERE id = $1', [source.contractId]);
    const renewed = await renew(source.caseId);
    const draft = await fieldsOf(renewed.contractId);
    for (const key of ['reviewDeliveredOn', 'reviewDeliveredAt', 'review_delivered_on', 'review_delivered_at']) expect(key in draft).toBe(false);
    const [row] = await rowsOf<{ review_delivered_on: string | null; status: string; signature_fields: unknown[] }>('SELECT review_delivered_on, status, signature_fields FROM org.contracts WHERE id = $1', [renewed.contractId]);
    expect(row.review_delivered_on).toBeNull();
    expect(row.status).toBe('draft');
    expect(await rowsOf('SELECT 1 FROM org.contract_events WHERE contract_id = $1 AND type IN (\'sent\', \'signer_signed\', \'tenant_signed\', \'landlord_signed\')', [renewed.contractId])).toEqual([]);
    expect(await rowsOf('SELECT id, status, fields, review_delivered_on, signature_fields FROM org.contracts WHERE id = $1', [source.contractId])).toEqual(before);
  });

  it('現行範本比上一份多出的欄位，草稿維持新草稿的預設值；範本版本取現行的', async () => {
    // 上一份沒有繳款日與條款快照（舊範本沒有）
    const source = await activeLease({ omit: ['payDay', 'clauses', 'templateVersion'], patch: { payDay: undefined } });
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect(draft.payDay).toBe(5);
    expect(draft.templateVersion).toBeGreaterThan(0);
    expect(Array.isArray(draft.clauses)).toBe(true);
  });
});

describe('租期', () => {
  it('上一份 2098-01-01 到 2099-12-31：草稿是 2100-01-01 到 2101-12-31（整月數 24 個月）', async () => {
    const source = await activeLease();
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect([draft.startDate, draft.endDate]).toEqual(['2100-01-01', '2101-12-31']);
  });

  it('非整月：取相同的天數', async () => {
    const source = await activeLease({ startDate: '2098-01-01', endDate: '2098-02-14' });
    const draft = await fieldsOf((await renew(source.caseId)).contractId);
    expect([draft.startDate, draft.endDate]).toEqual(['2098-02-15', '2098-03-31']);
  });
});

describe('起日：存檔當天不晚於來源案件迄日時鎖住，超過迄日得改', () => {
  const SOURCE = { startDate: '2026-01-01', endDate: '2026-12-31' };
  /** 把系統時間撥到指定時刻（只假造 Date）。資料庫的現在跟著撥。 */
  const saveAt = async (contractId: string, when: string, fields: Fields) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(when));
    return putFields(contractId, fields);
  };

  it('到期前存檔：起日被改成別的日期，改回迄日的次日；迄日與其他欄位照存', async () => {
    const source = await activeLease();
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    const res = await putFields(contractId, { ...draft, startDate: '2100-02-01', endDate: '2102-01-31', rent: 40000 });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await fieldsOf(contractId)).toMatchObject({ startDate: '2100-01-01', endDate: '2102-01-31', rent: 40000 });
  });

  it('存檔的回應帶 start_date_reverted_to：起日被改回時是改回的日期，沒被改回或不是續約草稿時是 null', async () => {
    const source = await activeLease();
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    const reverted = await putFields(contractId, { ...draft, startDate: '2100-02-01', endDate: '2102-01-31' });
    expect((await json(reverted)).data).toEqual({ id: contractId, start_date_reverted_to: '2100-01-01' });
    const kept = await putFields(contractId, { ...draft, startDate: '2100-01-01' });
    expect((await json(kept)).data).toEqual({ id: contractId, start_date_reverted_to: null });
    // 請求沒帶起日：存的是原本的起日，沒有「改回」，不提示
    const { startDate: _omitted, ...withoutStart } = draft;
    void _omitted;
    const omitted = await putFields(contractId, withoutStart);
    expect((await json(omitted)).data).toEqual({ id: contractId, start_date_reverted_to: null });
    // 起日是空字串或 null：沒有填起日，存成鎖定的起日，不算改回
    for (const startDate of ['', null]) {
      const blank = await putFields(contractId, { ...draft, startDate });
      expect((await json(blank)).data, String(startDate)).toEqual({ id: contractId, start_date_reverted_to: null });
      expect((await fieldsOf(contractId)).startDate).toBe('2100-01-01');
    }
    const unlocked = await saveAt(contractId, '2100-01-02T04:00:00Z', { ...draft, startDate: '2100-01-20', endDate: '2101-01-19' });
    expect((await json(unlocked)).data).toEqual({ id: contractId, start_date_reverted_to: null });
  });

  it('到期前存檔：請求沒帶起日或帶空字串，也改回迄日的次日', async () => {
    const source = await activeLease();
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    expect((await putFields(contractId, { ...draft, startDate: '' })).status).toBe(200);
    expect((await fieldsOf(contractId)).startDate).toBe('2100-01-01');
  });

  it('迄日當天存檔：鎖住（台灣日期 2026-12-31 的最後一分鐘也算）', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    for (const when of ['2026-12-31T04:00:00Z', '2026-12-31T15:59:59Z']) {
      const res = await saveAt(contractId, when, { ...draft, startDate: '2027-02-01', endDate: '2028-01-31' });
      expect(res.status, `${when}：${await res.clone().text()}`).toBe(200);
      expect((await fieldsOf(contractId)).startDate, when).toBe('2027-01-01');
    }
  });

  it('迄日隔天存檔：不鎖，起日得改', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    const res = await saveAt(contractId, '2027-01-01T04:00:00Z', { ...draft, startDate: '2027-02-01', endDate: '2028-01-31' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await fieldsOf(contractId)).toMatchObject({ startDate: '2027-02-01', endDate: '2028-01-31' });
  });

  it('台灣日期的邊界：UTC 2026-12-31 16:30 是台灣 2027-01-01，迄日 2026-12-31 時不鎖', async () => {
    const source = await activeLease(SOURCE);
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    const res = await saveAt(contractId, '2026-12-31T16:30:00Z', { ...draft, startDate: '2027-03-01', endDate: '2028-02-29' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await fieldsOf(contractId)).startDate).toBe('2027-03-01');
  });

  it('到期前建立、到期後才存檔：起日得改（鎖看存檔當天，不看建立日）', async () => {
    const source = await activeLease(); // 迄日 2099-12-31，現在建立的草稿一定是到期前建立
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    expect(draft.startDate).toBe('2100-01-01');
    const res = await saveAt(contractId, '2100-01-02T04:00:00Z', { ...draft, startDate: '2100-01-20', endDate: '2101-01-19' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await fieldsOf(contractId)).toMatchObject({ startDate: '2100-01-20', endDate: '2101-01-19' });
  });

  it('到期後建立的草稿，到期後存檔：起日預設是迄日的次日，存檔時得改成別的日期', async () => {
    const source = await activeLease({ startDate: '2020-01-01', endDate: '2020-12-31' });
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    expect([draft.startDate, draft.endDate]).toEqual(['2021-01-01', '2021-12-31']);
    const res = await putFields(contractId, { ...draft, startDate: '2026-12-20', endDate: '2027-12-19' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await fieldsOf(contractId)).toMatchObject({ startDate: '2026-12-20', endDate: '2027-12-19' });
  });

  it('不是續約的租賃草稿：起日照樣能改（鎖只對續約草稿），撥到迄日當天也一樣', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
    const id = ((await json(res)).data as { id: string }).id;
    const draft = await fieldsOf(id);
    expect((await putFields(id, { ...draft, startDate: '2030-05-05', endDate: '2031-05-04' })).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ startDate: '2030-05-05' });
    expect((await saveAt(id, '2026-12-31T04:00:00Z', { ...draft, startDate: '2027-05-05', endDate: '2028-05-04' })).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ startDate: '2027-05-05' });
  });
});

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

describe('照一般流程能存檔、能過送簽前檢查', () => {
  it('不改任何欄位照樣存檔；審閱交付日沒填時送簽前檢查擋下，填了之後可以送簽（必填欄位都有）', async () => {
    const source = await activeLease();
    const { contractId } = await renew(source.caseId);
    const draft = await fieldsOf(contractId);
    const saved = await putContract(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: draft, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }), ids(contractId));
    expect(saved.status, await saved.clone().text()).toBe(200);
    const before = await checkSend(contractId, 'online');
    expect(before.sendable).toBe(false);
    expect(before.reasons.map((r) => r.code)).toEqual(['review_not_delivered']);
    await deliverDraft(contractId);
    const after = await checkSend(contractId, 'online');
    expect(after, JSON.stringify(after.reasons)).toMatchObject({ sendable: true, reasons: [] });
  });
});

describe('收款帳號（#1336）', () => {
  const MASKED = '****-****-6789';
  const TERMS = { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'transfer', transferBank: '測試銀行', transferAccountName: '林房東', transferAccountMasked: MASKED, transferAccountRevision: newUlid() };
  const accountOf = async (contractId: string) => (await rowsOf<{ a: string }>('SELECT account_number AS a FROM org.contract_payee_accounts WHERE contract_id = $1', [contractId])).map((r) => r.a);

  it('上一份有帳號：續約草稿讀得到相同的完整帳號，合約欄位沒有明文；改新草稿的帳號不影響上一份', async () => {
    const source = await activeLease({ patch: { paymentTerms: TERMS }, payeeAccount: FAKE_ACCOUNT });
    const draft = await renew(source.caseId);
    expect(await accountOf(draft.contractId)).toEqual([FAKE_ACCOUNT]);
    const fields = await fieldsOf(draft.contractId);
    expect(fields.paymentTerms).toMatchObject({ transferAccountMasked: MASKED, transferBank: '測試銀行' });
    expect(JSON.stringify(fields).replace(/-/g, '')).not.toContain(FAKE_ACCOUNT.replace(/-/g, ''));
    expect((await putFields(draft.contractId, { paymentTerms: { ...TERMS, transferAccount: '9999-0000-1234' } })).status).toBe(200);
    expect(await accountOf(draft.contractId)).toEqual(['9999-0000-1234']);
    expect(await accountOf(source.contractId)).toEqual([FAKE_ACCOUNT]);
  });

  it('上一份沒有帳號：續約草稿沒有帳號，也沒有遮罩與版本號', async () => {
    const source = await activeLease({ patch: { paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'cash' } } });
    const draft = await renew(source.caseId);
    expect(await accountOf(draft.contractId)).toEqual([]);
    expect((await fieldsOf(draft.contractId)).paymentTerms).toEqual({ ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'cash' });
  });

  it('上一份的欄位有遮罩、帳號表沒有那一列（資料不一致）：續約草稿不留遮罩與版本號', async () => {
    const source = await activeLease({ patch: { paymentTerms: TERMS } });
    const draft = await renew(source.caseId);
    expect(await accountOf(draft.contractId)).toEqual([]);
    const terms = (await fieldsOf(draft.contractId)).paymentTerms;
    expect(terms.transferAccountMasked).toBeUndefined();
    expect(terms.transferAccountRevision).toBeUndefined();
    expect(terms).toMatchObject({ transferBank: '測試銀行' });
  });
});
