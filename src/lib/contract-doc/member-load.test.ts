import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as createContractRoute } from '@/app/api/contracts/route';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { signCaseContract } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getAuditTrail } from '@/app/api/contracts/[id]/audit-trail/route';
import { GET as getContractRoute } from '@/app/api/contracts/[id]/route';
import { GET as getSignedPdf } from '@/app/api/contracts/[id]/signed-pdf/route';
import { loadContractAnnex } from '@/lib/contract-annex/load';
import { loadContractDoc } from './load';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 案件成員讀文件頁的縮減檢視（#952，規格 #992，ADR-0117）。接縫是 loadContractDoc，連線是 PGlite 的 app_rw，RLS 生效。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主或委託人（王大明）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const STRANGER_PARTY = newUlid();
// 這些字串放進測試資料；縮減檢視的序列化結果一個都不能出現
const SECRET_NAME = '陳秘密名';
const SECRET_EMAIL = 'secret-signer@example.com';
const SECRET_REASON = '拒簽原因含敏感字';

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明'), ($2, 'stranger@example.com', '路人') ON CONFLICT DO NOTHING`, [OWNER_PARTY, STRANGER_PARTY]);
  });
  actAsPractice();
});

function actAsPractice(): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
}
function actAsOwner(party = OWNER_PARTY, orgId = kit.orgB, role: 'admin' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: party, role, requestId: 't' });
}
const post = (body: Record<string, unknown>) => createContractRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

type Kind = 'master_lease' | 'management' | 'letting_mandate';

interface Seeded {
  caseId: string;
  contractId: string;
  propertyId: string;
}

/** 業者替屋主（或委託人）建案件與草稿合約。 */
async function seed(kind: Kind): Promise<Seeded> {
  actAsPractice();
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER_PARTY });
  const created = await post(kind === 'letting_mandate' ? { case_kind: kind, request_id: g.requestId } : { property_id: g.propertyId, case_kind: kind, request_id: g.requestId });
  expect(created.status).toBe(201);
  const body = (await created.json()).data;
  return { caseId: body.case_id, contractId: body.id, propertyId: g.propertyId };
}

type Status = 'draft' | 'awaiting_tenant' | 'awaiting_practitioner' | 'awaiting_landlord' | 'completed' | 'declined' | 'voided';

/** 把合約改成指定狀態，並放一份簽署任務：第一位簽署人已簽，第二位待簽。簽署人的名稱與 email 是不能外流的內容。 */
async function setStatus(s: Seeded, status: Status, options: { updateContract?: boolean } = {}): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    if (options.updateContract !== false) await db.query(`UPDATE org.contracts SET status = $2, declined_reason = $3 WHERE id = $1`, [s.contractId, status, status === 'declined' ? SECRET_REASON : null]);
    if (status !== 'draft') {
      const taskId = newUlid();
      await db.query(
        `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, status) VALUES ($1, $2, 'mock', $3, 'contract', $4, $5)`,
        [taskId, kit.orgA, `ref-${taskId}`, s.contractId, status === 'completed' ? 'completed' : 'in_progress'],
      );
      const second = status === 'completed' ? 'signed' : status === 'declined' ? 'declined' : 'pending';
      await db.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email, status, signed_at)
         VALUES ($1, $2, $3, 0, 'party_b', $4, $5, 'signed', now()), ($6, $2, $3, 1, 'party_a', $7, $8, $9, $10)`,
        [newUlid(), kit.orgA, taskId, SECRET_NAME, SECRET_EMAIL, newUlid(), '林小華', 'second@example.com', second, second === 'signed' ? new Date().toISOString() : null],
      );
    }
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

const NOT_FOUND = { kind: 'not_found' } as const;

describe('案件成員的縮減檢視', () => {
  it.each(['master_lease', 'management', 'letting_mandate'] as const)('%s：簽署中的合約，成員得到縮減檢視：稱謂與簽署進度，沒有名稱', async (kind) => {
    const s = await seed(kind);
    await setStatus(s, 'awaiting_landlord');
    actAsOwner();
    const result = await loadContractDoc(s.contractId);
    expect(result.kind).toBe('member');
    if (result.kind !== 'member') return;
    const doc = result.doc;
    expect(Object.keys(doc).sort()).toEqual(['caseId', 'caseTitle', 'contractDate', 'documentName', 'id', 'nextStep', 'parties', 'signedPdfHref', 'signing', 'statusLabel']);
    expect(doc.id).toBe(s.contractId);
    expect(doc.caseId).toBe(s.caseId);
    expect(doc.parties.length).toBeGreaterThan(0);
    expect(doc.signing).toHaveLength(2);
    expect(doc.signing[0]).toMatchObject({ order: 1, status: 'signed' });
    expect(doc.signing[0].signedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(doc.signing[1]).toMatchObject({ order: 2, status: 'current', signedOn: null });
    expect(doc.nextStep.headline).toBe(`輪到${doc.signing[1].role}簽署`);
    const json = JSON.stringify(result);
    for (const secret of [SECRET_NAME, SECRET_EMAIL, '林小華', 'second@example.com', '王大明', 'A 組織']) expect(json, secret).not.toContain(secret);
  });

  it('已拒簽：下一步只寫稱謂，不含拒簽原因', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'declined');
    actAsOwner();
    const result = await loadContractDoc(s.contractId);
    if (result.kind !== 'member') throw new Error('應該是縮減檢視');
    expect(result.doc.statusLabel).toBe('已拒簽');
    expect(result.doc.nextStep.headline).toMatch(/已拒簽$/);
    expect(JSON.stringify(result)).not.toContain(SECRET_REASON);
  });

  it('包租案件完成後給已簽 PDF 的下載連結（沿用屋主的下載 route）；簽署中沒有；案件結案後仍讀得到', async () => {
    const s = await seed('master_lease');
    // activateCase 把合約改成已完成；內容送簽之後不得改寫，所以簽署任務另放，不再改合約
    await activateCase(kit, kit.orgA, s.caseId);
    await setStatus(s, 'completed', { updateContract: false });
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [s.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsOwner();
    const done = await loadContractDoc(s.contractId);
    expect(done.kind === 'member' && done.doc.signedPdfHref).toBe(`/api/cases/${s.caseId}/master-lease-contract`);
    expect(done.kind === 'member' && done.doc.nextStep.headline).toBe('已完成，所有簽署人都已簽署');
    const pending = await seed('master_lease');
    await setStatus(pending, 'awaiting_landlord');
    actAsOwner();
    const signing = await loadContractDoc(pending.contractId);
    expect(signing.kind === 'member' && signing.doc.signedPdfHref).toBeNull();
  });

  // 文件頁寫的簽約日和登錄入帳用的下限是同一個來源（#1793）
  it.each([
    ['每位都有自己的簽署事件', true],
    ['更新之前只收到全部完成、簽署時間填的是完成時間', false],
  ])('包租契約的簽約日和帳務相同，業者與屋主看到同一個值：%s', async (_label, events) => {
    const s = await seed('master_lease');
    const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
    await inPractice((tx) => signCaseContract(tx, s.caseId, { events }));
    const ledger = (await inPractice((tx) => tx.query<{ d: string | null }>(`SELECT to_char(signed_on, 'YYYY-MM-DD') AS d FROM org.case_receipt_floor($1)`, [s.caseId]))).rows[0].d;
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
    expect(ledger).toBe(events ? today : null);
    actAsPractice();
    const full = await loadContractDoc(s.contractId);
    actAsOwner();
    const member = await loadContractDoc(s.contractId);
    if (full.kind !== 'ok' || member.kind !== 'member') throw new Error('應該讀得到');
    expect([full.doc.contractDate, member.doc.contractDate]).toEqual([ledger, ledger]);
  });

  it('案件目前的合約不是這一份時（舊的已完成合約），不給下載連結：下載 route 取的是目前那份', async () => {
    const s = await seed('master_lease');
    await activateCase(kit, kit.orgA, s.caseId);
    await setStatus(s, 'completed', { updateContract: false });
    actAsOwner();
    const before = await loadContractDoc(s.contractId);
    expect(before.kind === 'member' && before.doc.signedPdfHref).toBe(`/api/cases/${s.caseId}/master-lease-contract`);
    // 案件改以另一份合約為目前的合約
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      const newer = newUlid();
      await db.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, $2, 'master_lease', '{}'::jsonb, '[]'::jsonb, $3)`, [newer, kit.orgA, s.caseId]);
      await db.query(ATTACH_CONTRACT_SQL, [s.caseId, newer]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const after = await loadContractDoc(s.contractId);
    expect(after.kind).toBe('member');
    expect(after.kind === 'member' && after.doc.signedPdfHref).toBeNull();
  });

  it('委託管理案件完成後沒有成員可用的下載 route，不給連結', async () => {
    const s = await seed('management');
    await setStatus(s, 'completed');
    actAsOwner();
    const result = await loadContractDoc(s.contractId);
    expect(result.kind === 'member' && result.doc.signedPdfHref).toBeNull();
  });

  it('viewer 角色的屋主組織人員看到的縮減檢視與其他人員相同', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'awaiting_landlord');
    actAsOwner(OWNER_PARTY, kit.orgB, 'admin');
    const admin = await loadContractDoc(s.contractId);
    actAsOwner(OWNER_PARTY, kit.orgB, 'viewer');
    expect(await loadContractDoc(s.contractId)).toEqual(admin);
  });

  it('主辦組織的人員仍是完整的文件頁', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'awaiting_landlord');
    actAsPractice();
    const result = await loadContractDoc(s.contractId);
    expect(result.kind).toBe('ok');
  });
});

describe('找不到：與合約不存在逐位元相同', () => {
  const ghost = async () => loadContractDoc(newUlid());

  it('草稿合約', async () => {
    const s = await seed('master_lease');
    actAsOwner();
    expect(await ghost()).toEqual(NOT_FOUND);
    expect(await loadContractDoc(s.contractId)).toEqual(await ghost());
  });

  it('非成員、別的組織的人員、關係已結束的成員', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'awaiting_landlord');
    actAsOwner(STRANGER_PARTY);
    expect(await loadContractDoc(s.contractId)).toEqual(NOT_FOUND);
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    expect(await loadContractDoc(s.contractId)).toEqual(NOT_FOUND);
    // 關係已結束
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE case_id = $1 AND party_id = $2`, [s.caseId, OWNER_PARTY]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsOwner();
    expect(await loadContractDoc(s.contractId)).toEqual(NOT_FOUND);
  });

  it('其他關係（承租人、經紀業者）即使是成員也不給：只有屋主與委託人', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'awaiting_landlord');
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.case_members SET relation = 'broker' WHERE case_id = $1 AND party_id = $2`, [s.caseId, OWNER_PARTY]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsOwner();
    expect(await loadContractDoc(s.contractId)).toEqual(NOT_FOUND);
  });

  it('轉租案件的屋主（owner）', async () => {
    const master = await seed('master_lease');
    await activateCase(kit, kit.orgA, master.caseId);
    actAsPractice();
    const sub = await post({ property_id: master.propertyId, case_kind: 'sublease' });
    expect(sub.status).toBe(201);
    const { id: subContractId, case_id: subCaseId } = (await sub.json()).data as { id: string; case_id: string };
    await setStatus({ caseId: subCaseId, contractId: subContractId, propertyId: master.propertyId }, 'awaiting_landlord');
    // 屋主在轉租案件是有效的 owner 成員（建案時帶入），讀不到合約
    const relations = await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      const { rows } = await db.query<{ relation: string }>(`SELECT relation FROM org.case_members WHERE case_id = $1 AND party_id = $2 AND valid_period @> now()`, [subCaseId, OWNER_PARTY]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      return rows.map((r) => r.relation);
    });
    expect(relations).toEqual(['owner']);
    actAsOwner();
    expect(await loadContractDoc(subContractId)).toEqual(NOT_FOUND);
  });

  it('屬於別案件的合約 ID：成員只讀得到自己案件的合約', async () => {
    const mine = await seed('master_lease');
    await setStatus(mine, 'awaiting_landlord');
    // 同一個業者另有一件別人的案件，合約簽署中
    const other = await seed('master_lease');
    await setStatus(other, 'awaiting_landlord');
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`DELETE FROM org.case_members WHERE case_id = $1 AND party_id = $2`, [other.caseId, OWNER_PARTY]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsOwner();
    expect((await loadContractDoc(mine.contractId)).kind).toBe('member');
    expect(await loadContractDoc(other.contractId)).toEqual(NOT_FOUND);
  });

  it('格式錯誤與不存在的 ID', async () => {
    actAsOwner();
    expect(await loadContractDoc('L-05b')).toEqual(NOT_FOUND);
    expect(await ghost()).toEqual(NOT_FOUND);
  });
});

describe('成員路徑只讀：附件頁與寫入、讀取 route 對成員維持找不到', () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const req = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
  const snap = async (res: Response) => ({ status: res.status, body: await res.text() });

  it('附件頁、稽核軌跡、已簽 PDF 與合約本體的 route：成員得到和不存在的合約相同的回應', async () => {
    const s = await seed('master_lease');
    await setStatus(s, 'awaiting_landlord');
    actAsOwner();
    expect((await loadContractDoc(s.contractId)).kind).toBe('member');
    expect(await loadContractAnnex(s.contractId, 'condition')).toEqual(NOT_FOUND);
    expect(await loadContractAnnex(s.contractId, 'repair')).toEqual(NOT_FOUND);
    for (const route of [getAuditTrail, getSignedPdf, getContractRoute]) {
      const ghost = await snap(await route(req(), ctx(newUlid())));
      expect(ghost.status).toBe(404);
      expect(await snap(await route(req(), ctx(s.contractId)))).toEqual(ghost);
    }
  });
});
