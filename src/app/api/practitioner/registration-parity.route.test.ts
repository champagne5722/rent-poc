import { currentNoticeVersion } from '@/lib/consent';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { withTx } from '@/lib/pg/database';
import { actAsContext } from '@/lib/pg/route-test-kit';
import { pdf, setupPracticeKit, type Account, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { POST as consentRoute } from './consent/route';
import { POST as certificateRoute } from './certificates/route';
import { GET as meRoute } from './me/route';

// 業者註冊之後，自己讀得到、做得到的事，不得因為「統編有沒有被別的組織登錄」而不同（ADR-0012 決議 8）。
// 統編已被登錄時，註冊改送認領（registry.claim_practice_entity），組織還沒有執業主體。
// 對照組：同樣剛註冊、統編沒人登錄的組織。兩者在平台核對之前必須逐項相同。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: PracticeKit;
vi.mock('@/lib/practice-entities/deps', () => ({ defaultFlowDeps: () => kit.deps }));

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const TAKEN = '11111111';
const FREE = '22222222';

async function actAsAccount(account: Account) {
  actAsContext(await resolveRequestContext(account.token, new Date(Date.now() + 120_000), 'test'));
}

function certificateRequest(serial: string): Request {
  const form = new FormData();
  const fields = { certificateKind: 'rental_housing_manager', certYear: '112', certWord: '內授營', certSerial: serial, issuedOn: '2024-03-01', validUntil: '2028-03-01' };
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.append('files', new File([pdf().bytes as BlobPart], '證書.pdf', { type: 'application/pdf' }));
  return new Request('http://localhost/api/practitioner/certificates', { method: 'POST', body: form });
}
const consent = () =>
  consentRoute(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('certificate_pii') }) }));

/** 先有一個組織登錄了 TAKEN，再各註冊一個：統編沒人登錄的（fresh），與統編已被登錄的（claimant）。 */
async function twoNewcomers(entityType: 'company' | 'firm' = 'company') {
  await kit.practiceAccount('first@example.com', { taxId: TAKEN, entityType: 'company' });
  const fresh = await kit.practiceAccount('fresh@example.com', { taxId: FREE, entityType, kinds: entityType === 'firm' ? ['brokerage'] : ['management'] });
  const claimant = await kit.practiceAccount('claimant@example.com', { taxId: TAKEN, entityType, kinds: entityType === 'firm' ? ['brokerage'] : ['management'] });
  // 前提：claimant 真的走了認領，沒有自己的執業主體
  const entities = await kit.registry<{ org_id: string }>('SELECT org_id FROM registry.practice_entities WHERE org_id = ANY ($1)', [[fresh.orgId, claimant.orgId]]);
  expect(entities.map((e) => e.org_id)).toEqual([fresh.orgId]);
  return { fresh, claimant };
}

async function meOf(account: Account) {
  await actAsAccount(account);
  const res = await meRoute();
  return { status: res.status, data: ((await res.json()) as { data: Record<string, unknown> }).data };
}

async function submitCertificate(account: Account, serial: string) {
  await actAsAccount(account);
  expect((await consent()).status).toBe(201);
  const res = await certificateRoute(certificateRequest(serial));
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, error: body.error ?? null, code: body.code ?? null };
}

const inOrg = <T,>(account: Account, sql: string) =>
  withTx({ kind: 'org', orgId: account.orgId, partyId: account.partyId }, async (tx) => (await tx.query<T>(sql)).rows);

describe('剛註冊的業者：統編沒人登錄與已被登錄，看到的與做得到的相同', () => {
  it('GET /api/practitioner/me 的 entityRegistered 相同', async () => {
    const { fresh, claimant } = await twoNewcomers();
    const a = await meOf(fresh);
    const b = await meOf(claimant);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.data.entityRegistered).toBe(a.data.entityRegistered);
    // 整份回應除了個人的告知同意時間以外逐項相同
    expect({ ...b.data, today: null }).toEqual({ ...a.data, today: null });
  });

  it('登錄證書的回應相同', async () => {
    const { fresh, claimant } = await twoNewcomers();
    expect(await submitCertificate(claimant, '222222')).toEqual(await submitCertificate(fresh, '111111'));
  });

  it('組織型態的推導相同（公司）', async () => {
    const { fresh, claimant } = await twoNewcomers('company');
    const a = await inOrg<{ r: string }>(fresh, 'SELECT registry.org_form() AS r');
    const b = await inOrg<{ r: string }>(claimant, 'SELECT registry.org_form() AS r');
    expect(b).toEqual(a);
  });

  it('商號不能轉成家庭：兩者的結果相同', async () => {
    const { fresh, claimant } = await twoNewcomers('firm');
    const a = await inOrg(fresh, `SELECT * FROM registry.convert_org_form('family', NULL)`);
    const b = await inOrg(claimant, `SELECT * FROM registry.convert_org_form('family', NULL)`);
    expect(b).toEqual(a);
  });
});

describe('剛註冊的業者：不帶參數、問自己組織的資料庫函式，兩者的結果相同', () => {
  // 每一支都依呼叫者的組織查執業主體。認領方沒有執業主體列，結果不得因此不同。
  // 新增這一類函式時，在 src/lib/pg/practice-entity-lookup.guard.test.ts 登記，能不帶參數呼叫的也加在這裡
  const QUERIES: Record<string, string> = {
    my_registration: `SELECT kind, state, permit_no, phase, last_result, last_note FROM registry.my_registration() ORDER BY kind`,
    my_practitioner: `SELECT registry.my_practitioner() AS r`,
    org_employments: `SELECT registry.org_employments() AS r`,
    org_form: `SELECT registry.org_form() AS r`,
    manager_capability: `SELECT registry.manager_capability() AS r`,
    manager_scope: `SELECT registry.manager_scope() AS r`,
    default_movable_holders: `SELECT titleholder_id FROM registry.default_movable_holders()`,
  };

  it.each(['company', 'firm'] as const)('%s', async (entityType) => {
    const { fresh, claimant } = await twoNewcomers(entityType);
    for (const [name, sql] of Object.entries(QUERIES)) {
      expect(await inOrg(claimant, sql), name).toEqual(await inOrg(fresh, sql));
    }
  });
});

describe('業別通過驗證之後', () => {
  it('登錄者的 entityRegistered 是 true，能登錄證書', async () => {
    const { fresh } = await twoNewcomers();
    await kit.registry(
      `UPDATE registry.practice_licenses SET state = 'verified', permit_no = '測試字第000001號', submitted_at = now()
        WHERE entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
      [fresh.orgId],
    );
    expect((await meOf(fresh)).data.entityRegistered).toBe(true);
    expect((await submitCertificate(fresh, '111111')).status).toBe(201);
  });
});
