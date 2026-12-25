import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { findClause, snapshotClauses } from '@/lib/clause-library';
import { CONTRACT_SENDING_CODE } from '@/lib/contract-sending';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT as putPremises } from '../properties/[id]/premises/route';
import { POST as recordDelivery } from './[id]/review-delivery/route';
import { PUT } from './[id]/route';
import { POST as upgrade } from './[id]/template-upgrade/route';
import { POST } from './route';
import { checkSend } from './send-check-test-kit';

// #1492：住宅租賃草稿升到新草稿現在會綁的範本版本。接縫：POST /api/contracts/[id]/template-upgrade。
// v7 還沒開放，測試用環境變數 NEW_DRAFT_TEMPLATE_VERSIONS 指定（unopened-template.ts）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const sql = <T,>(text: string, params: unknown[]) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(text, params)).rows);
const row = async (id: string) => (await sql<{ fields: Json; review_delivered_on: string | null }>('SELECT fields, review_delivered_on FROM org.contracts WHERE id = $1', [id]))[0];
const openV7 = () => vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7');
const upgradeOf = async (id: string) => {
  const res = await upgrade(req('POST'), ctx(id));
  return { status: res.status, body: await json(res) };
};
const audits = (id: string) =>
  kit.asAudit(async (db) => (await db.query<{ payload: Json }>(`SELECT payload FROM audit.events WHERE action = 'contract.template_upgrade' AND object_id = $1`, [id])).rows.map((r) => r.payload));

const FIELDS = { tenantName: '王租客', tenantEmail: 'tenant@example.com', startDate: '2027-02-01', endDate: '2028-01-31', rent: 21000, deposit: 42000, extra: '測試約定' };
async function draft(fields: Json = {}): Promise<{ id: string; propertyId: string }> {
  const propertyId = await createVerifiedProperty(kit);
  const res = await POST(req('POST', { property_id: propertyId, case_kind: 'lease' }));
  expect(res.status, await res.clone().text()).toBe(201);
  const id = (await json(res)).data.id as string;
  const saved = await PUT(req('PUT', { fields: { ...FIELDS, ...fields } }), ctx(id));
  expect(saved.status, await saved.clone().text()).toBe(200);
  return { id, propertyId };
}

describe('升到新草稿現在會綁的版本', () => {
  it('v6 升到 v7：拿掉停用的選用條款並列出來，寵物飼養換成最新條文，其他欄位不變', async () => {
    const { id } = await draft({ payDay: 10, clauses: [{ ...findClause('pet')!, body: '舊版條文', version: 1 }, ...snapshotClauses(['sublet', 'early-exit', 'utilities'])] });
    const before = (await row(id)).fields;
    expect(before.templateVersion).toBe(6);
    openV7();
    const removed = [
      { id: 'sublet', title: '禁止轉租' },
      { id: 'early-exit', title: '提前解約違約金' },
      { id: 'utilities', title: '水電費分擔' },
    ];
    const { status, body } = await upgradeOf(id);
    expect([status, body]).toEqual([200, { data: { id, template_id: 'residential-lease', template_version: 7, previous_template_version: 6, removed_clauses: removed, pay_day_cleared: false } }]);
    const { fields } = await row(id);
    expect(fields).toEqual({ ...before, templateVersion: 7, clauses: [{ ...findClause('pet')! }] });
    // 操作紀錄只有版本與拿掉的條款的代號、標題，沒有條文
    expect(await audits(id)).toEqual([{ from: 6, to: 7, removedClauses: removed, payDayCleared: false }]);
  });

  it('沒有停用的條款時，拿掉的清單是空的；內容改動清空交付日', async () => {
    const { id } = await draft({ clauses: snapshotClauses(['pet']) });
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    expect((await recordDelivery(req('POST', { delivered_on: today }), ctx(id))).status).toBe(200);
    expect((await row(id)).review_delivered_on).not.toBeNull();
    openV7();
    expect((await upgradeOf(id)).body.data.removed_clauses).toEqual([]);
    expect((await row(id)).review_delivered_on).toBeNull();
  });

  it('每月繳款日還是 v6 的預填值 5 日：清空、回應與操作紀錄註明，並列入送簽前還差（#1492）', async () => {
    const { id } = await draft();
    expect((await row(id)).fields.payDay).toBe(5);
    openV7();
    expect((await upgradeOf(id)).body.data.pay_day_cleared).toBe(true);
    expect((await row(id)).fields.payDay).toBeNull();
    expect(await audits(id)).toEqual([{ from: 6, to: 7, removedClauses: [], payDayCleared: true }]);
    expect((await checkSend(id)).reasons.map((reason) => reason.field)).toContain('每月繳款日');
  });

  it('每月繳款日改過（10 日）：保留，不列入送簽前還差（#1492）', async () => {
    const { id } = await draft({ payDay: 10 });
    openV7();
    expect((await upgradeOf(id)).body.data.pay_day_cleared).toBe(false);
    expect((await row(id)).fields.payDay).toBe(10);
    expect((await checkSend(id)).reasons.map((reason) => reason.field)).not.toContain('每月繳款日');
  });

  it('登記標示照建立草稿的規則，換成物件現在的那一份', async () => {
    const { id, propertyId } = await draft();
    expect((await row(id)).fields).not.toHaveProperty('premises');
    const mark = { landSection: '測試段', landLotNos: '123-4', hasParking: false };
    const written = await putPremises(req('PUT', { mark }), ctx(propertyId));
    expect(written.status, await written.clone().text()).toBe(200);
    openV7();
    expect((await upgradeOf(id)).status).toBe(200);
    expect((await row(id)).fields.premises).toEqual(mark);
  });
});

describe('擋下', () => {
  const refused = async (id: string, code: string, message: RegExp) => {
    const before = await row(id);
    const { status, body } = await upgradeOf(id);
    expect([status, body.code]).toEqual([409, code]);
    expect(body.error).toMatch(message);
    expect(await row(id)).toEqual(before);
    expect(await audits(id)).toEqual([]);
  };

  it('已是最新版本：v7 還沒開放時的 v6，與已經升到 v7 的', async () => {
    const { id } = await draft();
    await refused(id, 'template_already_latest', /已是最新版本/);
    openV7();
    expect((await upgradeOf(id)).status).toBe(200);
    const { status, body } = await upgradeOf(id);
    expect([status, body.code]).toEqual([409, 'template_already_latest']);
    // 草稿綁的版本比現在會綁的新時，不往下降
    vi.unstubAllEnvs();
    expect((await upgradeOf(id)).body.code).toBe('template_already_latest');
    expect((await row(id)).fields.templateVersion).toBe(7);
  });

  it('已送簽：回 409，請先撤回', async () => {
    const { id } = await draft();
    await sql(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [id]);
    openV7();
    await refused(id, 'template_upgrade_not_draft', /已送簽.*撤回/);
  });

  it('送出途中：回正在送簽', async () => {
    const { id } = await draft();
    await sql(
      `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, updated_at) VALUES ($1, $2, 'create_sign_task', 'contract', $3, 'sending', 1, now())`,
      [newUlid(), kit.orgA, id],
    );
    openV7();
    await refused(id, CONTRACT_SENDING_CODE, /正在送簽/);
  });

  it('其他合約類型：寫明不提供', async () => {
    const owner = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-tu@example.com', '王大明') ON CONFLICT DO NOTHING`, [owner]));
    await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker-tu@example.com', name: '周經紀' } });
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: owner });
    const res = await POST(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7,master_lease:6');
    await refused((await json(res)).data.id, 'template_upgrade_unsupported', /只有住宅租賃契約/);
  });

  it('別的組織的、不存在的、格式錯誤的 ID：回找不到', async () => {
    const { id } = await draft();
    openV7();
    actAs(kit.orgB);
    for (const target of [id, newUlid(), 'x']) expect((await upgradeOf(target)).status).toBe(404);
    actAs(kit.orgA);
    expect((await row(id)).fields.templateVersion).toBe(6);
  });
});
