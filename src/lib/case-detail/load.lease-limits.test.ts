import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDraftSigningMethod } from '../contracts';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { loadLeasingAuthorityFacts } from '../ownership/send-facts';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { DEFAULT_TEMPLATE, bindTemplate } from '../clause-library';
import { readCaseDetail } from './load';

// 案件詳情的可送簽判斷（load.ts 的 isSendable）和送簽 API 用同一組欄位檢查：
// 住宅租賃 v6 的草稿押金超過二個月租金、租期少於三十日時，合約項目不是待送簽（#1335）。
// 這裡不替換欄位檢查（load.test.ts 替換了它），用真的 missingFieldsForSendOf。

vi.mock('../ownership/send-facts', () => ({ loadLeasingAuthorityFacts: vi.fn(async () => undefined) }));
vi.mock('../contracts/owner-name', async (original) => ({
  ...(await original<typeof import('../contracts/owner-name')>()),
  resolveContractOwnerName: vi.fn(async () => ({ ok: true, name: '王大明' })),
}));

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let orgA: string;
const NOW = new Date();

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  vi.mocked(loadLeasingAuthorityFacts).mockReset().mockResolvedValue(undefined);
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  orgA = newUlid();
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲管理公司')`, [orgA]));
});

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

const V6_FIELDS = {
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  rent: 30000,
  deposit: 60000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  ...bindTemplate([], { template: DEFAULT_TEMPLATE }),
};

async function leaseItemStatus(over: Record<string, unknown>) {
  const caseId = await inA(async (tx) => {
    const unitId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '臺北市大安區測試路 1 號']);
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, current_setting('app.org_id', true), 'lease', 'draft', 'self_managed', '臺北市大安區測試路 1 號', $2)`,
      [id, unitId],
    );
    const contractId = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, current_setting('app.org_id', true), 'lease', $2::jsonb, '[]'::jsonb, $3)`, [contractId, JSON.stringify({ ...V6_FIELDS, ...over }), id]);
    await tx.query(ATTACH_CONTRACT_SQL, [id, contractId]);
    await setDraftSigningMethod(tx, contractId, 'paper');
    for (const relation of ['lessor', 'lessee']) {
      const partyId = newUlid();
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${relation}-${newUlid().toLowerCase()}@example.com`, relation]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [newUlid(), id, partyId, relation]);
    }
    return id;
  });
  const requester = (await inA((tx) => tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 LIMIT 1`, [caseId]))).rows[0].party_id;
  await withTx({ kind: 'org', orgId: orgA, partyId: requester }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = '2026-12-01' WHERE case_id = $1`, [caseId]));
  const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { contractActions: async () => ({ canWrite: true, canVoid: true, canSign: true, canRefetch: false }) } })))!;
  return view.signingItems.find((i) => i.requirementKey === 'lease.contract')!;
}

describe('案件詳情的可送簽判斷：住宅租賃 v6 草稿的押金與租期限制（#1335）', () => {
  it('押金剛好二個月租金、租期滿三十日：待送簽', async () => {
    expect(await leaseItemStatus({})).toMatchObject({ status: 'ready', next: '可以送簽' });
  });

  it('押金超過二個月租金：不是待送簽', async () => {
    const item = await leaseItemStatus({ deposit: 90000 });
    expect(item.status).not.toBe('ready');
    expect(item.next).not.toBe('可以送簽');
  });

  it('租期少於三十日：不是待送簽', async () => {
    const item = await leaseItemStatus({ endDate: '2027-02-20' });
    expect(item.status).not.toBe('ready');
    expect(item.next).not.toBe('可以送簽');
  });
});
