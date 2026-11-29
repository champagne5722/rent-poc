import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '../ownership/gate';
import { casePropertyOf, createPropertyAt, createVerifiedCaseProperty, lapseOwnership } from '../ownership/test-kit';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { CaseCreationBlocked, createLeaseCase, getCase, listCaseEvents, listCaseSummaries, SOURCE_REQUEST_INVALID_CODE, type NewLeaseCaseInput } from './index';

// 建立租賃、包租、轉租案件的資料層行為（MIL-195，ADR-0030）。連線是 PGlite 的 app_rw，RLS 生效。
// 接縫是 createLeaseCase 與 getCase 的公開介面。包租案件指屋主租給包租業者那一份，
// 轉租案件是包租業者租給承租人那一份。只有租賃案件有業務類型，包租案件與轉租案件的業務類型是 NULL（MIL-203）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

interface Unit {
  unitId: string;
  propertyOf: (orgId: string) => NewLeaseCaseInput['property'];
}

let unit: Unit;
const VERIFIED = { entityStatus: 'verified', hasSignableManager: true } as const;

beforeEach(async () => {
  await kit.reset();
  // 兩個組織共用一個租賃單位（同一間房子）：A 是包租業者，B 是別家公司。
  // 建立案件要求這個組織的物件已通過文件核對（MIL-205）。A 走正式流程核對。
  // B 的物件指向同一個租賃單位，不核對：兩個組織對同一個建號不能都通過（ADR-0028 決議 4），
  // B 只用來驗證「別的組織看不到 A 的案件」，它的案件用 foreignMasterLease 直接備好。
  const a = await createVerifiedCaseProperty(kit, { orgId: kit.orgA, name: '物件' });
  const bPropertyId = newUlid();
  // app_rw 不能在別人的單位上建物件列（0101 的 properties_a_origin_guard），所以用 app_owner 進入 B 的組織脈絡寫入
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgB]);
    try {
      await db.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [bPropertyId, kit.orgB, a.rental_unit_id, '物件', '某地址']);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  unit = {
    unitId: a.rental_unit_id,
    propertyOf: (orgId) => (orgId === kit.orgA ? a : { id: bPropertyId, name: '物件', address: '某地址', rental_unit_id: a.rental_unit_id }),
  };
});

/** 別的組織（B）在同一個租賃單位上已有 active 的包租案件。不經 createLeaseCase：B 的物件沒有通過核對。 */
const foreignMasterLease = async (): Promise<string> => {
  const id = newUlid();
  await withTx({ kind: 'org', orgId: kit.orgB }, (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, kind, state, business_type, case_kind, rental_unit_id, title)
       VALUES ($1, $2, 'lease', 'active', NULL, 'master_lease', $3, '別組織的包租案件')`,
      [id, kit.orgB, unit.unitId],
    ),
  );
  return id;
};

const NOW = new Date('2026-11-10T02:00:00Z');

const practiceInput = (orgId: string, overrides: Partial<NewLeaseCaseInput>): NewLeaseCaseInput => ({
  orgId,
  orgKind: 'practice',
  businessType: null,
  lessorPartyId: TEST_PARTY_ID,
  property: unit.propertyOf(orgId),
  practice: VERIFIED,
  ...overrides,
});

const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);

/**
 * 直接備一個包租案件（app_owner）。包租案件必須來自已接受的申請（MIL-211），申請的建案與成員在 master-lease-owner 的測試驗證，
 * 這裡只需要「這個組織在這個單位上有一個包租案件」當轉租案件的事實。
 * contract：目前的合約狀態。`completed` 時合約帶租期。null 是沒有合約。
 */
async function seedMasterLease(
  orgId: string,
  options: { state?: 'draft' | 'active' | 'closed'; contract?: 'completed' | 'draft' | null; endDate?: string | null } = {},
): Promise<string> {
  const caseId = newUlid();
  const contractStatus = options.contract === undefined ? 'completed' : options.contract;
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      await db.query(
        `INSERT INTO org.cases (id, org_id, kind, state, business_type, case_kind, rental_unit_id, title)
         VALUES ($1, $2, 'lease', $3, NULL, 'master_lease', $4, '包租案件')`,
        [caseId, orgId, options.state ?? 'active', unit.unitId],
      );
      if (contractStatus !== null) {
        const contractId = newUlid();
        await db.query(
          `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id)
           VALUES ($1, $2, NULL, 'master_lease', $3, $5::jsonb, '[]'::jsonb, $4)`,
          [contractId, orgId, contractStatus, caseId, JSON.stringify({ startDate: '2027-01-01', endDate: options.endDate === undefined ? '2029-12-31' : (options.endDate ?? '') })],
        );
        await db.query('UPDATE org.cases SET current_contract_id = $2 WHERE id = $1', [caseId, contractId]);
      }
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return caseId;
}

describe('createLeaseCase：案件種類', () => {
  it('屋主組織建自管案件：歸為租賃案件', async () => {
    const id = await inOrg(kit.orgA, (tx) =>
      createLeaseCase(tx, { orgId: kit.orgA, orgKind: 'owner', businessType: 'self_managed', lessorPartyId: TEST_PARTY_ID, property: unit.propertyOf(kit.orgA) }, NOW),
    );
    const record = await inOrg(kit.orgA, (tx) => getCase(tx, id));
    expect(record).toMatchObject({ kind: 'lease', caseKind: 'lease', businessType: 'self_managed', linkedMasterLeaseCaseId: null });
  });

  it('屋主組織不能主辦包租案件（舊建約路徑的過渡旗標已刪除）：擋下', async () => {
    await expect(
      inOrg(kit.orgA, (tx) =>
        createLeaseCase(tx, { orgId: kit.orgA, orgKind: 'owner', businessType: null, caseKind: 'master_lease', lessorPartyId: TEST_PARTY_ID, property: unit.propertyOf(kit.orgA) }, NOW),
      ),
    ).rejects.toThrow(/執業主體組織建立/);
  });

  it('包租案件帶業務類型：擋下，案件的業務類型只留給租賃案件', async () => {
    await expect(
      inOrg(kit.orgA, (tx) => createLeaseCase(tx, practiceInput(kit.orgA, { caseKind: 'master_lease', businessType: 'self_managed' }), NOW)),
    ).rejects.toThrow(/沒有業務類型/);
  });

  // MIL-211：包租案件必須來自已接受的住宅包租申請。這個組織靠自己的節點持有物件、沒有申請時，一律擋下，什麼都沒寫。
  // 有申請的建案（出租人是屋主、事件記案件種類）在 contracts.master-lease-owner.route.test.ts 驗證
  it('包租業者的組織沒有來源申請：擋下，原因固定，什麼都沒寫', async () => {
    const error = await inOrg(kit.orgA, (tx) => createLeaseCase(tx, practiceInput(kit.orgA, { caseKind: 'master_lease' }), NOW)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CaseCreationBlocked);
    expect((error as CaseCreationBlocked).reasons).toMatchObject([{ code: SOURCE_REQUEST_INVALID_CODE }]);
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toEqual([]);
  });

  it('清單的每一列帶案件種類', async () => {
    await seedMasterLease(kit.orgA, { state: 'draft', contract: null });
    const rows = await inOrg(kit.orgA, (tx) => listCaseSummaries(tx));
    expect(rows.map((r) => r.caseKind)).toEqual(['master_lease']);
  });
});

describe('createLeaseCase：轉租案件必須連到涵蓋這個租賃單位的有效包租案件', () => {
  const sublease = (orgId: string) => practiceInput(orgId, { caseKind: 'sublease' });

  /** active 而且目前的合約已簽完：轉租案件要連到的包租案件（MIL-211）。 */
  const activeMasterLease = (orgId: string): Promise<string> => seedMasterLease(orgId);

  const blockedMessage = async (orgId: string): Promise<string> => {
    try {
      await inOrg(orgId, (tx) => createLeaseCase(tx, sublease(orgId), NOW));
    } catch (error) {
      expect(error).toBeInstanceOf(CaseCreationBlocked);
      return (error as Error).message;
    }
    throw new Error('預期被擋下，但建立成功');
  };

  it('有 active 的包租案件涵蓋這個租賃單位：建立成功，記下連結', async () => {
    const masterId = await activeMasterLease(kit.orgA);
    const id = await inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW));
    const [record, events] = await inOrg(kit.orgA, async (tx) => [await getCase(tx, id), await listCaseEvents(tx, id)] as const);
    expect(record).toMatchObject({ caseKind: 'sublease', businessType: null, linkedMasterLeaseCaseId: masterId });
    expect(events[0].payload).toMatchObject({ caseKind: 'sublease', linkedMasterLeaseCaseId: masterId });
  });

  it('不傳案件種類、也沒有業務類型：當租賃案件，被擋下，不會悄悄建成別種案件', async () => {
    await activeMasterLease(kit.orgA);
    await expect(
      inOrg(kit.orgA, (tx) => createLeaseCase(tx, practiceInput(kit.orgA, {}), NOW)),
    ).rejects.toBeInstanceOf(CaseCreationBlocked);
  });

  it('沒有包租案件：拒絕，沒有留下任何案件', async () => {
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW))).rejects.toThrow(/有效的包租案件/);
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toEqual([]);
  });

  it('包租案件還是草稿（不是 active）：拒絕', async () => {
    await seedMasterLease(kit.orgA, { state: 'draft', contract: 'draft' });
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW))).rejects.toBeInstanceOf(CaseCreationBlocked);
  });

  // 案件狀態在業者自己的表，業者的程式能自己改（MIL-239 已知缺口），所以另外看包租合約已簽完（MIL-211）
  it('包租案件是 active，但目前的合約還沒簽完或沒有合約：拒絕，訊息與沒有包租案件逐字相同', async () => {
    const withNothing = await blockedMessage(kit.orgA);
    for (const contract of ['draft', null] as const) {
      const id = await seedMasterLease(kit.orgA, { state: 'active', contract });
      expect(await blockedMessage(kit.orgA)).toBe(withNothing);
      await kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        await db.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [id]);
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      });
    }
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toHaveLength(2);
  });

  it('合約掛在別的案件下：不算這個包租案件的合約', async () => {
    const masterId = await seedMasterLease(kit.orgA, { state: 'active', contract: 'draft' });
    const otherId = await seedMasterLease(kit.orgA, { state: 'closed', contract: 'completed' });
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET current_contract_id = (SELECT current_contract_id FROM org.cases WHERE id = $2) WHERE id = $1`, [masterId, otherId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW))).rejects.toBeInstanceOf(CaseCreationBlocked);
  });

  // 包租租期的最後一天（lease_end）用台北日期判定：當天能建，隔天起擋下。今天取自傳入的 now，不讀系統時鐘（MIL-211 資料段二乙）
  it('包租到期日當天（台北日期）能建，隔天起擋下，訊息與沒有包租案件逐字相同', async () => {
    const withNothing = await blockedMessage(kit.orgA);
    await seedMasterLease(kit.orgA, { endDate: '2029-12-31' });
    const lastDay = new Date('2029-12-31T15:59:59Z');
    const nextDay = new Date('2029-12-31T16:00:00Z');
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), nextDay))).rejects.toThrow(withNothing);
    // 清單只有備好的包租案件，被擋下的轉租案件沒有寫入
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toHaveLength(1);
    const id = await inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), lastDay));
    expect(await inOrg(kit.orgA, (tx) => getCase(tx, id))).toMatchObject({ caseKind: 'sublease' });
  });

  it('包租合約沒有填迄日：視為已到期，擋下（fail closed）', async () => {
    await seedMasterLease(kit.orgA, { endDate: null });
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW))).rejects.toThrow(/有效的包租案件/);
  });

  it('包租案件涵蓋的是別的租賃單位：拒絕', async () => {
    await activeMasterLease(kit.orgA);
    // 另一個已核對的物件，所以擋下的原因是沒有涵蓋它的包租案件，不是核對
    const other = await createVerifiedCaseProperty(kit, { orgId: kit.orgA, name: '另一物件' });
    const input = { ...sublease(kit.orgA), property: other };
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, input, NOW))).rejects.toThrow(/有效的包租案件/);
  });

  it('別的組織有 active 的包租案件：拒絕，訊息與「沒有包租案件」逐字相同，不洩漏別的組織有沒有', async () => {
    const withNothing = await blockedMessage(kit.orgA);
    await foreignMasterLease();
    const withForeign = await blockedMessage(kit.orgA);
    expect(withForeign).toBe(withNothing);
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toEqual([]);
  });

  it('別的組織的包租案件不能被連結（資料庫的複合外鍵也擋下）', async () => {
    const foreignId = await foreignMasterLease();
    await activeMasterLease(kit.orgA);
    const subId = await inOrg(kit.orgA, (tx) => createLeaseCase(tx, sublease(kit.orgA), NOW));
    await expect(
      inOrg(kit.orgA, (tx) => tx.query(`UPDATE org.cases SET linked_master_lease_case_id = $2 WHERE id = $1`, [subId, foreignId])),
    ).rejects.toThrow(/cases_linked_master_lease_fk|foreign key/);
  });

  it('屋主組織不得建轉租案件', async () => {
    await activeMasterLease(kit.orgA);
    const input = { ...sublease(kit.orgA), orgKind: 'owner' as const };
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, input, NOW))).rejects.toBeInstanceOf(CaseCreationBlocked);
  });

  it('業別未驗證：拒絕', async () => {
    await activeMasterLease(kit.orgA);
    const input = { ...sublease(kit.orgA), practice: { entityStatus: 'pending', hasSignableManager: true } as const };
    await expect(inOrg(kit.orgA, (tx) => createLeaseCase(tx, input, NOW))).rejects.toThrow(/業別/);
  });
});

describe('createLeaseCase：物件通過核對後才能建立案件（MIL-205，ADR-0028 決議 5）', () => {
  // 檢查在 createLeaseCase 裡，呼叫端不能傳入結果。每一種案件種類都一樣，不分屋主組織或執業主體組織
  const KINDS: Array<{ name: string; orgKind: 'owner' | 'practice'; overrides: Partial<NewLeaseCaseInput> }> = [
    { name: '租賃案件（屋主組織）', orgKind: 'owner', overrides: {} },
    { name: '包租案件', orgKind: 'practice', overrides: { caseKind: 'master_lease' } },
    { name: '轉租案件', orgKind: 'practice', overrides: { caseKind: 'sublease' } },
  ];
  const STAGES = ['unsubmitted', 'pending_verification', 'failed', 'lapsed'] as const;

  async function propertyAt(stage: (typeof STAGES)[number]) {
    if (stage === 'lapsed') {
      const id = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
      await lapseOwnership(kit, id, { orgId: kit.orgA });
      return casePropertyOf(kit, id, { orgId: kit.orgA });
    }
    return casePropertyOf(kit, await createPropertyAt(kit, stage, { orgId: kit.orgA }), { orgId: kit.orgA });
  }

  const cases = KINDS.flatMap((kind) => STAGES.map((stage) => ({ ...kind, stage })));

  it.each(cases)('$name，節點 $stage：丟 CaseCreationBlocked，原因固定，什麼都沒寫', async ({ orgKind, overrides, stage }) => {
    const property = await propertyAt(stage);
    const input: NewLeaseCaseInput = {
      orgId: kit.orgA,
      orgKind,
      businessType: 'self_managed',
      lessorPartyId: TEST_PARTY_ID,
      property,
      practice: VERIFIED,
      ...overrides,
    };
    const error = await inOrg(kit.orgA, (tx) => createLeaseCase(tx, input, NOW)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CaseCreationBlocked);
    expect((error as CaseCreationBlocked).reasons).toEqual([{ code: PROPERTY_NOT_VERIFIED_CODE, message: PROPERTY_NOT_VERIFIED_MESSAGE }]);
    expect((error as Error).message).toBe('物件尚未通過平台的文件核對');
    expect(await inOrg(kit.orgA, (tx) => listCaseSummaries(tx))).toEqual([]);
  });

  it('別的組織的租賃單位、不存在的租賃單位：原因與沒有節點相同，不洩漏物件在不在平台上', async () => {
    const mine = await propertyAt('unsubmitted');
    const messages: string[] = [];
    for (const rental_unit_id of [mine.rental_unit_id, newUlid()]) {
      const error = await inOrg(kit.orgB, (tx) =>
        createLeaseCase(tx, { orgId: kit.orgB, orgKind: 'owner', businessType: 'self_managed', lessorPartyId: TEST_PARTY_ID, property: { ...mine, rental_unit_id } }, NOW),
      ).catch((e: unknown) => e as Error);
      expect(error).toBeInstanceOf(CaseCreationBlocked);
      messages.push((error as Error).message);
    }
    expect(new Set(messages)).toEqual(new Set([PROPERTY_NOT_VERIFIED_MESSAGE]));
  });

  it('已驗證：建立成功', async () => {
    const property = await createVerifiedCaseProperty(kit, { orgId: kit.orgA });
    const id = await inOrg(kit.orgA, (tx) =>
      createLeaseCase(tx, { orgId: kit.orgA, orgKind: 'owner', businessType: 'self_managed', lessorPartyId: TEST_PARTY_ID, property }, NOW),
    );
    expect((await inOrg(kit.orgA, (tx) => getCase(tx, id)))?.caseKind).toBe('lease');
  });
});
