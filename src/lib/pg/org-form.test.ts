import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAuditAction } from '../audit/actions';
import { verifyChain } from '../audit/verify';
import { PLATFORM_ORG_ID } from '../auth/config';
import { assignOrgForm, convertOrgForm, readManagerCapability, readManagerScope, readOrgForm } from '../org-form/test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, PAST_MEMBERSHIP_CHECK, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// GitHub #466：組織型態與管理方能力函式（migration 0120_titleholders_and_org_form）。
// 一律以 app_rw 從外部觀察；建資料或看 control.orgs 的值時才用 asRole 換成 app_owner。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const ownerOrg = newUlid(); // 沒有執業主體，型態欄位為空
const familyOrg = newUlid(); // 沒有執業主體，之後轉成家族
const companyOrg = newUlid(); // practice，實體種類公司
const firmOrg = newUlid(); // practice，實體種類商號
const bareOrg = newUlid(); // practice，沒有執業主體
const otherOrg = newUlid(); // owner，用來確認不互相影響
const people = {
  ownerAdmin: { party: newUlid(), user: newUlid() },
  ownerStaff: { party: newUlid(), user: newUlid() },
  ownerViewer: { party: newUlid(), user: newUlid() },
  companyAdmin: { party: newUlid(), user: newUlid() },
  firmAdmin: { party: newUlid(), user: newUlid() },
  bareAdmin: { party: newUlid(), user: newUlid() },
  otherAdmin: { party: newUlid(), user: newUlid() },
  outsider: { party: newUlid(), user: newUlid() },
  operator: { party: newUlid(), user: newUlid() },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
const ownerRows = (sql: string, params: unknown[] = []) => owner(async () => (await db.query<Row>(sql, params)).rows);

async function addEntity(orgId: string, type: 'company' | 'firm', licenses: ReadonlyArray<[string, string]>): Promise<void> {
  const entityId = newUlid();
  const taxId = String(Math.floor(10000000 + Math.random() * 89999999));
  await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '執業主體', $3, $4)`, [entityId, taxId, type, orgId]);
  for (const [kind, state] of licenses) {
    await db.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, $3, $4)`, [newUlid(), entityId, kind, state]);
  }
}

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(
      `INSERT INTO control.orgs (id, name) VALUES ($1, '屋主甲'), ($2, '屋主乙'), ($3, '公司業者'),
                                                         ($4, '商號業者'), ($5, '無主體業者'), ($6, '屋主丙')`,
      [ownerOrg, otherOrg, companyOrg, firmOrg, bareOrg, familyOrg],
    );
    const members: ReadonlyArray<[{ party: string; user: string }, string, [string, string] | null]> = [
      [people.ownerAdmin, '屋主管理員', [ownerOrg, 'admin']],
      [people.ownerStaff, '屋主業務', [ownerOrg, 'staff']],
      [people.ownerViewer, '屋主唯讀', [ownerOrg, 'viewer']],
      [people.companyAdmin, '公司管理員', [companyOrg, 'admin']],
      [people.firmAdmin, '商號管理員', [firmOrg, 'admin']],
      [people.bareAdmin, '無主體管理員', [bareOrg, 'admin']],
      [people.otherAdmin, '屋主乙管理員', [otherOrg, 'admin']],
      [people.outsider, '外人', null],
      [people.operator, '營運者', [PLATFORM_ORG_ID, 'admin']],
    ];
    for (const [p, name, membership] of members) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [p.party, `${p.party.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [p.user, p.party]);
      if (membership) await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), membership[0], p.user, membership[1]]);
    }
    await addEntity(companyOrg, 'company', [['management', 'verified']]);
    await addEntity(firmOrg, 'firm', [['brokerage', 'pending']]);
  });
});

const as = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);
/** 不是這個組織的成員，而且走過了 withTx 的確認：測資料庫函式自己也會擋。 */
const asNonMember = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId, ...PAST_MEMBERSHIP_CHECK }, fn);
const asOwnerAdmin = <T>(fn: (tx: OrgTx) => Promise<T>) => as(ownerOrg, people.ownerAdmin.party, fn);
const asOperatorIn = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId: people.operator.user, orgId, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));
const formEvents = (orgId: string, partyId: string) =>
  as(orgId, partyId, async (tx) => (await tx.query<Row>(`SELECT action, object_type, object_id, payload FROM audit.events WHERE action LIKE 'org_form.%' ORDER BY seq`)).rows);
const orgRow = async (id: string) => (await ownerRows(`SELECT name, is_platform, org_form FROM control.orgs WHERE id = $1`, [id]))[0];

// ---------------------------------------------------------------------------
describe('欄位與權限', () => {
  it('新增的組織沒有型態，平台組織以 is_platform 標示（#855 丙段拿掉 kind）', async () => {
    expect(await orgRow(ownerOrg)).toMatchObject({ is_platform: false, org_form: null });
    expect(await orgRow(PLATFORM_ORG_ID)).toMatchObject({ is_platform: true, org_form: null });
  });

  it('app_rw 直接 UPDATE 型態被拒絕，直接 INSERT 帶型態也被拒絕', async () => {
    await expect(asOwnerAdmin((tx) => tx.query(`UPDATE control.orgs SET org_form = 'family' WHERE id = '${ownerOrg}'`))).rejects.toThrow(/permission denied/);
    await expect(asOwnerAdmin((tx) => tx.query(`UPDATE control.orgs SET name = 'x' WHERE id = '${ownerOrg}'`))).rejects.toThrow(/permission denied/);
    await expect(
      asOwnerAdmin((tx) => tx.query(`INSERT INTO control.orgs (id, name, org_form) VALUES ('${newUlid()}', '新', 'individual')`)),
    ).rejects.toMatchObject({ code: '42501' });
    // 不帶型態的 INSERT 照舊成功
    await asOwnerAdmin((tx) => tx.query(`INSERT INTO control.orgs (id, name) VALUES ('${newUlid()}', '新')`));
  });

  it('型態必須在列舉內，平台組織不得有型態', async () => {
    await expect(owner(() => db.query(`UPDATE control.orgs SET org_form = 'company' WHERE id = $1`, [ownerOrg]))).rejects.toThrow(/orgs_org_form_valid/);
    await expect(owner(() => db.query(`UPDATE control.orgs SET org_form = 'individual' WHERE id = $1`, [PLATFORM_ORG_ID]))).rejects.toThrow(/orgs_platform_has_no_form/);
  });

  it('動作名稱已登記在稽核動作清單', () => {
    expect(isAuditAction('org_form.assign')).toBe(true);
    expect(isAuditAction('org_form.convert')).toBe(true);
  });

  it('內部函式 app_rw 不能執行', async () => {
    for (const sql of [
      `SELECT registry.org_form_of('${ownerOrg}')`,
      `SELECT registry.org_has_manager_capability_of('${companyOrg}')`,
      `SELECT registry.org_manager_kinds_of('${companyOrg}')`,
    ]) {
      await expect(asOwnerAdmin((tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('型態指派', () => {
  it('沒有型態時成功，寫一筆稽核事件，鏈驗證通過', async () => {
    expect(await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'))).toEqual({ outcome: 'assigned', detail: null });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'individual' });
    expect(await asOwnerAdmin((tx) => readOrgForm(tx))).toBe('individual');
    const events = await formEvents(ownerOrg, people.ownerAdmin.party);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'org_form.assign', object_type: 'org', object_id: ownerOrg, payload: { form: 'individual' } });
    const report = await asOwnerAdmin((tx) => verifyChain(tx));
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('第二次被拒絕，值不變，不多寫事件', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'));
    expect(await asOwnerAdmin((tx) => assignOrgForm(tx, 'corporate'))).toEqual({ outcome: 'already_assigned', detail: null });
    expect(await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'))).toEqual({ outcome: 'already_assigned', detail: null });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'individual' });
    expect(await formEvents(ownerOrg, people.ownerAdmin.party)).toHaveLength(1);
  });

  it('型態不在列舉內：回 invalid，不寫任何列', async () => {
    for (const bad of ['company', 'FAMILY', '', null as unknown as string]) {
      expect(await asOwnerAdmin((tx) => assignOrgForm(tx, bad))).toEqual({ outcome: 'invalid', detail: 'form_invalid' });
    }
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: null });
    expect(await formEvents(ownerOrg, people.ownerAdmin.party)).toHaveLength(0);
  });

  it('非管理員、營運者脈絡被拒（42501）', async () => {
    await expect(as(ownerOrg, people.ownerStaff.party, (tx) => assignOrgForm(tx, 'individual'))).rejects.toMatchObject({ code: '42501' });
    await expect(as(ownerOrg, people.ownerViewer.party, (tx) => assignOrgForm(tx, 'individual'))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(ownerOrg, people.outsider.party, (tx) => assignOrgForm(tx, 'individual'))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(ownerOrg, people.otherAdmin.party, (tx) => assignOrgForm(tx, 'individual'))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(ownerOrg, (tx) => assignOrgForm(tx, 'individual'))).rejects.toMatchObject({ code: '42501' });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: null });
  });

  it('平台組織沒有型態：不寫入', async () => {
    expect(await as(PLATFORM_ORG_ID, people.operator.party, (tx) => assignOrgForm(tx, 'individual'))).toEqual({ outcome: 'not_applicable', detail: null });
    expect(await orgRow(PLATFORM_ORG_ID)).toMatchObject({ org_form: null });
  });

  it('只指派自己組織，別的組織不受影響', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'family'));
    expect(await orgRow(otherOrg)).toMatchObject({ org_form: null });
    expect(await as(otherOrg, people.otherAdmin.party, (tx) => assignOrgForm(tx, 'individual'))).toEqual({ outcome: 'assigned', detail: null });
  });
});

// ---------------------------------------------------------------------------
describe('型態轉換', () => {
  it('個人改成家族成功，同時改名稱，稽核事件不放名稱，鏈驗證通過', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'));
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family', '  王家  '))).toEqual({ outcome: 'converted', detail: null });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'family', name: '王家' });
    expect(await asOwnerAdmin((tx) => readOrgForm(tx))).toBe('family');
    const events = await formEvents(ownerOrg, people.ownerAdmin.party);
    expect(events.map((e) => e.action)).toEqual(['org_form.assign', 'org_form.convert']);
    expect(events[1].payload).toEqual({ from: 'individual', to: 'family', name_changed: true });
    expect(JSON.stringify(events)).not.toContain('王家');
    const report = await asOwnerAdmin((tx) => verifyChain(tx));
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('不改名時名稱不變', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'));
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'converted', detail: null });
    expect(await asOwnerAdmin((tx) => readOrgForm(tx))).toBe('family');
    expect(await orgRow(ownerOrg)).toMatchObject({ name: '屋主甲' });
    expect((await formEvents(ownerOrg, people.ownerAdmin.party))[1].payload).toMatchObject({ name_changed: false });
    // 空白名稱視為不改
    expect(await as(otherOrg, people.otherAdmin.party, (tx) => convertOrgForm(tx, 'family', '   '))).toEqual({ outcome: 'converted', detail: null });
    expect(await orgRow(otherOrg)).toMatchObject({ name: '屋主乙', org_form: 'family' });
  });

  it('欄位為空的舊組織，依推導的個人轉換成功', async () => {
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'converted', detail: null });
    expect((await formEvents(ownerOrg, people.ownerAdmin.party))[0].payload).toMatchObject({ from: 'individual', to: 'family' });
  });

  it('家族不得再轉換', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'family'));
    for (const to of ['individual', 'family', 'corporate']) {
      expect(await asOwnerAdmin((tx) => convertOrgForm(tx, to)), to).toEqual({ outcome: 'not_allowed', detail: 'family_locked' });
    }
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'family' });
  });

  it('法人不得轉成其他型態，欄位有值與推導的法人都一樣', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'corporate'));
    for (const to of ['individual', 'family']) {
      expect(await asOwnerAdmin((tx) => convertOrgForm(tx, to)), to).toEqual({ outcome: 'not_allowed', detail: 'corporate_locked' });
    }
    // 公司業者的欄位為空，推導為法人
    expect(await as(companyOrg, people.companyAdmin.party, (tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'not_allowed', detail: 'corporate_locked' });
    expect(await orgRow(companyOrg)).toMatchObject({ org_form: null });
  });

  it('個人只能改成家族', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'));
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'individual'))).toEqual({ outcome: 'not_allowed', detail: 'target_not_allowed' });
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'corporate'))).toEqual({ outcome: 'not_allowed', detail: 'target_not_allowed' });
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'bogus'))).toEqual({ outcome: 'invalid', detail: 'to_invalid' });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'individual' });
  });

  it('執業主體是商號的組織不得改成家族（欄位為空與已指派個人都一樣）', async () => {
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'not_allowed', detail: 'firm_entity' });
    await as(firmOrg, people.firmAdmin.party, (tx) => assignOrgForm(tx, 'individual'));
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'not_allowed', detail: 'firm_entity' });
    expect(await orgRow(firmOrg)).toMatchObject({ org_form: 'individual' });
  });

  it('沒有執業主體的 practice 組織，個人得改成家族', async () => {
    expect(await as(bareOrg, people.bareAdmin.party, (tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'converted', detail: null });
  });

  it('名稱太長或含控制字元：回 invalid，不寫任何列', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'individual'));
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family', 'x'.repeat(101)))).toEqual({ outcome: 'invalid', detail: 'name_invalid' });
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family', '王\n家'))).toEqual({ outcome: 'invalid', detail: 'name_invalid' });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: 'individual', name: '屋主甲' });
    expect(await asOwnerAdmin((tx) => convertOrgForm(tx, 'family', 'x'.repeat(100)))).toEqual({ outcome: 'converted', detail: null });
  });

  it('被拒絕的轉換不寫稽核事件', async () => {
    await asOwnerAdmin((tx) => assignOrgForm(tx, 'corporate'));
    await asOwnerAdmin((tx) => convertOrgForm(tx, 'family'));
    expect((await formEvents(ownerOrg, people.ownerAdmin.party)).map((e) => e.action)).toEqual(['org_form.assign']);
  });

  it('非管理員、營運者脈絡被拒（42501），平台組織不適用', async () => {
    await expect(as(ownerOrg, people.ownerStaff.party, (tx) => convertOrgForm(tx, 'family'))).rejects.toMatchObject({ code: '42501' });
    await expect(as(ownerOrg, people.ownerViewer.party, (tx) => convertOrgForm(tx, 'family'))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(ownerOrg, people.outsider.party, (tx) => convertOrgForm(tx, 'family'))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(ownerOrg, (tx) => convertOrgForm(tx, 'family'))).rejects.toMatchObject({ code: '42501' });
    expect(await as(PLATFORM_ORG_ID, people.operator.party, (tx) => convertOrgForm(tx, 'family'))).toEqual({ outcome: 'not_applicable', detail: null });
    expect(await orgRow(ownerOrg)).toMatchObject({ org_form: null, name: '屋主甲' });
  });

  it('轉換不碰所有權人與持有關係', async () => {
    const before = await ownerRows(`SELECT (SELECT count(*) FROM registry.titleholders)::int AS t, (SELECT count(*) FROM registry.titleholder_versions)::int AS v`);
    await asOwnerAdmin((tx) => convertOrgForm(tx, 'family', '王家'));
    expect(await ownerRows(`SELECT (SELECT count(*) FROM registry.titleholders)::int AS t, (SELECT count(*) FROM registry.titleholder_versions)::int AS v`)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
describe('讀取型態', () => {
  it('欄位為空時依執業主體推導', async () => {
    expect(await as(ownerOrg, people.ownerAdmin.party, (tx) => readOrgForm(tx))).toBe('individual'); // 沒有執業主體
    expect(await as(companyOrg, people.companyAdmin.party, (tx) => readOrgForm(tx))).toBe('corporate'); // 執業主體是公司
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => readOrgForm(tx))).toBe('individual'); // 執業主體是商號
    expect(await as(bareOrg, people.bareAdmin.party, (tx) => readOrgForm(tx))).toBe('individual'); // 沒有執業主體
    expect(await as(PLATFORM_ORG_ID, people.operator.party, (tx) => readOrgForm(tx))).toBeNull(); // platform
  });

  it('欄位有值時回欄位，不管執業主體', async () => {
    await as(companyOrg, people.companyAdmin.party, (tx) => assignOrgForm(tx, 'individual'));
    expect(await as(companyOrg, people.companyAdmin.party, (tx) => readOrgForm(tx))).toBe('individual');
    await as(bareOrg, people.bareAdmin.party, (tx) => assignOrgForm(tx, 'corporate'));
    expect(await as(bareOrg, people.bareAdmin.party, (tx) => readOrgForm(tx))).toBe('corporate');
  });

  it('任一角色的成員讀得到，營運者脈絡與非成員被拒（42501）', async () => {
    for (const p of [people.ownerAdmin, people.ownerStaff, people.ownerViewer]) {
      expect(await as(ownerOrg, p.party, (tx) => readOrgForm(tx))).toBe('individual');
    }
    await expect(asNonMember(ownerOrg, people.outsider.party, (tx) => readOrgForm(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(ownerOrg, people.otherAdmin.party, (tx) => readOrgForm(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(ownerOrg, (tx) => readOrgForm(tx))).rejects.toMatchObject({ code: '42501' });
  });
});

// ---------------------------------------------------------------------------
describe('管理方能力與動作範圍', () => {
  const asCompany = <T>(fn: (tx: OrgTx) => Promise<T>) => as(companyOrg, people.companyAdmin.party, fn);
  const setState = (orgId: string, kind: string, state: string) =>
    owner(() =>
      db.query(`UPDATE registry.practice_licenses SET state = $3 WHERE kind = $2 AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`, [orgId, kind, state]),
    );
  const addLicense = (orgId: string, kind: string, state: string) =>
    owner(() =>
      db.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) SELECT $3, id, $2, $4 FROM registry.practice_entities WHERE org_id = $1`, [orgId, kind, newUlid(), state]),
    );

  it('業別已驗證時有能力，範圍是已驗證的業別', async () => {
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(true);
    expect(await asCompany((tx) => readManagerScope(tx))).toEqual(['management']);
  });

  it('兼營時範圍列出所有已驗證的業別，待驗證的不算', async () => {
    await addLicense(companyOrg, 'brokerage', 'verified');
    await addLicense(companyOrg, 'master_lease', 'pending');
    expect(await asCompany((tx) => readManagerScope(tx))).toEqual(['brokerage', 'management']);
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(true);
  });

  it('一個業別失效不影響另一個，全部失效時能力同時失效', async () => {
    await addLicense(companyOrg, 'brokerage', 'verified');
    await setState(companyOrg, 'management', 'lapsed');
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(true);
    expect(await asCompany((tx) => readManagerScope(tx))).toEqual(['brokerage']);
    await setState(companyOrg, 'brokerage', 'lapsed');
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(false);
    expect(await asCompany((tx) => readManagerScope(tx))).toEqual([]);
  });

  it('失效後重新驗證，能力恢復', async () => {
    await setState(companyOrg, 'management', 'lapsed');
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(false);
    await setState(companyOrg, 'management', 'verified');
    expect(await asCompany((tx) => readManagerCapability(tx))).toBe(true);
  });

  it('只有待驗證的業別：沒有能力', async () => {
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => readManagerCapability(tx))).toBe(false);
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => readManagerScope(tx))).toEqual([]);
  });

  it('商號的動作範圍只有經紀', async () => {
    await addLicense(firmOrg, 'management', 'verified');
    await addLicense(firmOrg, 'master_lease', 'verified');
    await setState(firmOrg, 'brokerage', 'verified');
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => readManagerScope(tx))).toEqual(['brokerage']);
    expect(await as(firmOrg, people.firmAdmin.party, (tx) => readManagerCapability(tx))).toBe(true);
  });

  it('沒有執業主體的組織與平台組織：沒有能力，範圍是空的', async () => {
    expect(await asOwnerAdmin((tx) => readManagerCapability(tx))).toBe(false);
    expect(await asOwnerAdmin((tx) => readManagerScope(tx))).toEqual([]);
    expect(await as(bareOrg, people.bareAdmin.party, (tx) => readManagerCapability(tx))).toBe(false);
    expect(await as(PLATFORM_ORG_ID, people.operator.party, (tx) => readManagerCapability(tx))).toBe(false);
  });

  it('別的組織的業別不影響自己', async () => {
    expect(await as(otherOrg, people.otherAdmin.party, (tx) => readManagerCapability(tx))).toBe(false);
  });

  it('任一角色的成員讀得到，營運者脈絡與非成員被拒（42501）', async () => {
    await expect(asNonMember(companyOrg, people.outsider.party, (tx) => readManagerCapability(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asNonMember(companyOrg, people.outsider.party, (tx) => readManagerScope(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(companyOrg, (tx) => readManagerCapability(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(asOperatorIn(companyOrg, (tx) => readManagerScope(tx))).rejects.toMatchObject({ code: '42501' });
  });
});

// ---------------------------------------------------------------------------
describe('既有函式不受影響', () => {
  it('平台組織的成員與稽核鏈照常運作', async () => {
    const report = await as(PLATFORM_ORG_ID, people.operator.party, (tx) => verifyChain(tx));
    expect(report.ok).toBe(true);
    expect(await ownerRows(`SELECT count(*)::int AS n FROM control.orgs WHERE is_platform`)).toEqual([{ n: 1 }]);
  });
});
