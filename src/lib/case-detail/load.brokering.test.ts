import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { readCaseDetail } from './load';

// 委託租賃案件的仲介成交區（#1048）。租約在別的組織，讀取走資料庫函式（brokering/index.ts），完整資料流由 brokered-lease.route.test.ts 驗證；
// 這裡只驗「誰、在哪種案件會帶這一區」，所以把讀取函式換成替身。
vi.mock('../brokering', () => ({
  listBrokeringTasks: vi.fn(),
  brokerCandidates: vi.fn(async () => [{ employmentId: 'E1', name: '周經紀' }]),
}));
import { listBrokeringTasks } from '../brokering';

let testDb: TestDb;
let withTx: WithTx;
let orgA: string;
let orgB: string;
const NOW = new Date();
const TASK = { leaseCaseId: newUlid(), state: 'draft', brokerEmploymentId: null, brokerName: null, disclosureStatus: null, disclosureFileName: null } as const;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  vi.mocked(listBrokeringTasks).mockReset().mockResolvedValue([TASK]);
  const db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲經紀公司'), ($2, '乙公司')`, [orgA, orgB]));
});

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
const inB = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgB }, fn);
async function newCase(tx: OrgTx, caseKind: string): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, current_setting('app.org_id', true), $2, 'active', NULL, '臺北市大安區測試路 1 號')`, [id, caseKind]);
  return id;
}

describe('委託租賃案件的仲介成交區（#1048）', () => {
  it('主辦的經紀業者、有權限：帶租約的狀態與可簽章的經紀人，可編輯', async () => {
    const id = await inA((tx) => newCase(tx, 'letting_mandate'));
    const detail = await inA((tx) => readCaseDetail(tx, { caseId: id, now: NOW, can: { brokering: true } }));
    expect(detail?.brokering).toEqual({
      tasks: [{ leaseCaseId: TASK.leaseCaseId, label: TASK.leaseCaseId.slice(-6), draft: true, brokerEmploymentId: null, brokerName: null, disclosureStatus: null, disclosureFileName: null }],
      candidates: [{ employmentId: 'E1', name: '周經紀' }],
      canEdit: true,
    });
  });

  it('呼叫端沒說有權限：仍看得到狀態，但不能編輯', async () => {
    const id = await inA((tx) => newCase(tx, 'letting_mandate'));
    const detail = await inA((tx) => readCaseDetail(tx, { caseId: id, now: NOW }));
    expect(detail?.brokering?.canEdit).toBe(false);
  });

  it('還沒有成交的租約：不帶這一區', async () => {
    vi.mocked(listBrokeringTasks).mockResolvedValue([]);
    const id = await inA((tx) => newCase(tx, 'letting_mandate'));
    expect((await inA((tx) => readCaseDetail(tx, { caseId: id, now: NOW, can: { brokering: true } })))?.brokering).toBeUndefined();
  });

  it('不是委託租賃案件：不帶，也不去讀租約', async () => {
    const id = await inA((tx) => newCase(tx, 'management'));
    expect((await inA((tx) => readCaseDetail(tx, { caseId: id, now: NOW, can: { brokering: true } })))?.brokering).toBeUndefined();
    expect(listBrokeringTasks).not.toHaveBeenCalled();
  });

  it('別的組織讀不到這件案件，更沒有這一區', async () => {
    const id = await inA((tx) => newCase(tx, 'letting_mandate'));
    expect(await inB((tx) => readCaseDetail(tx, { caseId: id, now: NOW, can: { brokering: true } }))).toBeNull();
  });
});
