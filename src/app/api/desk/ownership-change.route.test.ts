import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { POST as deskPreview } from '@/app/api/desk/ownership/[id]/preview/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { POST as postConsent } from '@/app/api/properties/[id]/ownership/consent/route';
import { GET as getRoster } from '@/app/api/properties/[id]/ownership-roster/route';
import { POST as postOwnership } from '@/app/api/properties/[id]/ownership/route';
import { GET as getOne } from '@/app/api/properties/[id]/route';
import { GET as getList, POST as postProperty } from '@/app/api/properties/route';
import { GET as getRegistrations } from '@/app/api/registrations/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { LAPSED_NOTIFICATION } from '@/lib/ownership/messages';
import { HALF, row, roster, twoHalves } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-225 資料段二：規則 3（所有權變更）的 route。預覽的兩個數字、第二道確認、兩方各自看到的回應（安全驗收：滲透測試）。
// 資料庫函式本身的案例在 src/lib/pg/ownership-change.test.ts。
//
// 甲組織是王先生（A），乙組織是弟弟（B），丙組織是陳先生（C）。三邊登錄同一個建號。
// 王先生與弟弟各二分之一，弟弟把他的二分之一賣給陳先生，新謄本的列印日期比較新。

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '21700', subNo: '' };
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const PARTY = '00000000000000000000000004';

let orgC: string;

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  orgC = newUlid();
  await kit.kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'C 組織', 'owner')`, [orgC]));
  actAs(kit.kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) => new Request('http://localhost/x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: PARTY }, fn);

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

async function createProperty(name: string): Promise<string> {
  const res = await postProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name, address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key: KEY } }),
    }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

async function consentAndUpload(propertyId: string) {
  expect((await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }) }), ctx(propertyId))).status).toBe(200);
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  expect((await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(propertyId))).status).toBe(201);
}

const openItemOf = async (orgId: string): Promise<string> => {
  const rows = await kit.kit.asOwner(async (db) =>
    (await db.query<{ id: string; payload: Record<string, string> }>(`SELECT id, payload FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' ORDER BY created_at`)).rows,
  );
  return rows.find((r) => r.payload.claimant_org_id === orgId)!.id;
};

interface Party {
  orgId: string;
  propertyId: string;
  itemId: string;
}

/** 這個組織登錄同一個建號並送出謄本，等營運者判定。 */
async function submitted(orgId: string): Promise<Party> {
  actAs(orgId);
  const propertyId = await createProperty('大安區溫馨兩房');
  await consentAndUpload(propertyId);
  return { orgId, propertyId, itemId: await openItemOf(orgId) };
}

const HALF_SOLD = roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
const ALL_SOLD = roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26');

const decideBody = (input: unknown, over: Record<string, unknown> = {}) => ({ key_match: true, holder_match: true, reason: '謄本相符', roster: input, ...over });
const decide = (itemId: string, input: unknown, over: Record<string, unknown> = {}) => deskDecision(req(decideBody(input, over)), ctx(itemId));
const preview = (itemId: string, input: unknown) => deskPreview(req({ key_match: true, holder_match: true, roster: input }), ctx(itemId));

/** 王先生先通過（甲，第 1 列），弟弟加入（乙，第 2 列，謄本列印日期 11-25）。陳先生登錄，等判定。 */
async function brotherSold() {
  const a = await submitted(kit.kit.orgA);
  await actAsOperator();
  expect((await decide(a.itemId, twoHalves(1))).status).toBe(200);
  const b = await submitted(kit.kit.orgB);
  await actAsOperator();
  expect((await decide(b.itemId, twoHalves(2, '2026-11-25'))).status).toBe(200);
  const c = await submitted(orgC);
  await actAsOperator();
  return { a, b, c };
}

/** 一個組織從外面能觀察到的輸出：物件列表與詳情、所有權部、通知、申請列表，加上資料庫裡自己組織的通知、email 與稽核事件。 */
async function observe(party: Party) {
  actAs(party.orgId);
  const get = async (res: Response) => ({ status: res.status, body: await json(res) });
  const property = await get(await getOne(new NextRequest('http://localhost/x'), ctx(party.propertyId)));
  const list = await get(await getList(new NextRequest('http://localhost/api/properties')));
  const grouped = await get(await getList(new NextRequest('http://localhost/api/properties?group=object')));
  const rosterRes = await get(await getRoster(new NextRequest('http://localhost/x'), ctx(party.propertyId)));
  const notifications = await get(await getNotifications(new NextRequest('http://localhost/api/notifications')));
  const registrations = await get(await getRegistrations());
  const rows = await asOrg(party.orgId, async (tx) => ({
    notificationRows: (await tx.query('SELECT kind, title, body, link_path, read_at FROM org.notifications ORDER BY id')).rows,
    emailRows: (await tx.query('SELECT kind, to_email, from_name, subject, body_text FROM org.notification_emails ORDER BY id')).rows,
    events: (await tx.query('SELECT actor_type, actor_id, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows,
    nodes: (await tx.query('SELECT id, anchor_id, status, key_match, holder_match, holder_masked FROM org.ownership_nodes ORDER BY created_at')).rows,
  }));
  return { property, list, grouped, roster: rosterRes, notifications, registrations, ...rows };
}

const ULID = /[0-9A-HJKMNP-TV-Z]{26}/g;
/** 把 ID 與時間換成固定樣本，留下形狀。同一個 ID 在同一份內容換成同一個樣本。 */
function shape(value: unknown): unknown {
  const seen = new Map<string, string>();
  const text = JSON.stringify(value, (_k, v) => (v instanceof Date ? '<t>' : v)).replace(ULID, (m) => {
    if (!seen.has(m)) seen.set(m, `<id${seen.size}>`);
    return seen.get(m)!;
  });
  return JSON.parse(
    text
      .replace(/"display_code":"[A-Z]\d{2}-[0-9A-Z]+"/g, '"display_code":"<code>"')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<t>')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}/g, '<t>'),
  );
}

/** 判定寫了什麼。兩個查詢共用同一條連線，必須依序執行。 */
async function writes(itemId: string, orgIds: string[]) {
  const registry = await kit.kit.asOwner(async (db) =>
    (
      await db.query(
        `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.ownership_conflicts) AS conflicts,
                (SELECT count(*) FROM registry.ownership_roster_drafts) AS drafts, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
                (SELECT count(*) FROM registry.ownership_roster_links) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
                (SELECT status FROM registry.review_items WHERE id = $1) AS item`,
        [itemId],
      )
    ).rows[0],
  );
  const own: Record<string, unknown> = {};
  for (const orgId of orgIds) {
    own[orgId] = await asOrg(orgId, async (tx) => ({
      events: (await tx.query<{ n: string }>('SELECT count(*) AS n FROM audit.events')).rows[0].n,
      nodes: (await tx.query('SELECT id, status FROM org.ownership_nodes ORDER BY id')).rows,
      notifications: (await tx.query<{ n: string }>('SELECT count(*) AS n FROM org.notifications')).rows[0].n,
    }));
  }
  return { registry, own };
}

describe('預覽 route：規則 3 多回兩個數字', () => {
  it('所有權變更：outcome 與 lapsing_org_count、active_case_count。只有總數，沒有任何 ID', async () => {
    const { b, c } = await brotherSold();
    // 弟弟有兩件進行中的案件
    const unit = (await asOrg(kit.kit.orgB, async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [b.propertyId])).rows))[0].rental_unit_id;
    for (const state of ['active', 'signing', 'aborted']) {
      await asOrg(kit.kit.orgB, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, rental_unit_id, title) VALUES ($1, $2, 'lease', $3, 'self_managed', $4, '案件')`, [newUlid(), kit.kit.orgB, state, unit]),
      );
    }
    await actAsOperator();
    const half = await json(await preview(c.itemId, HALF_SOLD));
    expect(half).toEqual({ data: { outcome: 'ownership_change', lapsing_org_count: 1, active_case_count: 2 } });
    const all = await json(await preview(c.itemId, ALL_SOLD));
    expect(all).toEqual({ data: { outcome: 'ownership_change', lapsing_org_count: 2, active_case_count: 2 } });
    expect(JSON.stringify([half, all])).not.toMatch(ULID);
  });

  it('其他結果沒有這兩個欄位；無法分辨回 conflict，不顯示數字', async () => {
    const { c } = await brotherSold();
    await actAsOperator();
    const ambiguous = roster('common', [row('王○明', '0001', [1, 3], true), row('陳○生', '0003', [2, 3])], '2026-11-26');
    expect(await json(await preview(c.itemId, ambiguous))).toEqual({ data: { outcome: 'conflict' } });
    const older = roster('sole', [row('陳○生', '0001', null, true)], '2026-11-01');
    expect(await json(await preview(c.itemId, older))).toEqual({ data: { outcome: 'conflict' } });
    const failed = await deskPreview(req({ key_match: false, holder_match: true, holder_masked: '陳○生' }), ctx(c.itemId));
    expect(await json(failed)).toEqual({ data: { outcome: 'failed' } });
  });

  it('預覽什麼都不寫：判定、個案、鍵、對應、所有權部、節點、通知與三方的鏈都不變', async () => {
    const { c } = await brotherSold();
    const orgs = [kit.kit.orgA, kit.kit.orgB, orgC];
    const before = await writes(c.itemId, orgs);
    await actAsOperator();
    await preview(c.itemId, HALF_SOLD);
    await preview(c.itemId, ALL_SOLD);
    expect(await writes(c.itemId, orgs)).toEqual(before);
  });
});

describe('第二道確認：沒有帶確認就什麼都不寫', () => {
  it('回 409 與 ownership_change_unconfirmed。三方的資料與鏈都不變，陳先生的鏈也沒有存取事件', async () => {
    const { c } = await brotherSold();
    const orgs = [kit.kit.orgA, kit.kit.orgB, orgC];
    const before = await writes(c.itemId, orgs);
    await actAsOperator();
    const res = await decide(c.itemId, HALF_SOLD);
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.code).toBe('ownership_change_unconfirmed');
    expect(typeof body.error).toBe('string');
    expect(body.error).not.toMatch(ULID);
    expect(await writes(c.itemId, orgs)).toEqual(before);
  });

  it('只有布林值 true 算確認：字串 "true"、數字 1、false 都被擋', async () => {
    const { c } = await brotherSold();
    await actAsOperator();
    for (const value of ['true', 1, false, null]) {
      const res = await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: value });
      expect(res.status).toBe(409);
    }
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);
  });

  it('結果不是所有權變更時，確認欄位不影響任何事', async () => {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    const res = await decide(a.itemId, twoHalves(1), { confirm_ownership_change: true });
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ outcome: 'verified' });
  });

  it('無法分辨時，即使帶了確認也開個案，什麼都沒失效', async () => {
    const { c } = await brotherSold();
    await actAsOperator();
    const ambiguous = roster('common', [row('王○明', '0001', [1, 3], true), row('陳○生', '0003', [2, 3])], '2026-11-26');
    const res = await decide(c.itemId, ambiguous, { confirm_ownership_change: true });
    expect(res.status).toBe(200);
    expect((await json(res)).data.outcome).toBe('held');
    expect((await kit.kit.asOwner((db) => db.query(`SELECT 1 FROM registry.verified_ownership_keys`))).rows).toHaveLength(2);
  });
});

describe('規則 3：確認後兩方看到什麼', () => {
  it('王先生的物件列表、物件詳情、通知、申請列表、email 與稽核鏈，在陳先生登錄、預覽、擋下、通過前後逐位元相同。所有權部是唯一會變的回應', async () => {
    const { a, c } = await brotherSold();
    const before = await observe(a);
    expect(before.roster.body.data.rows).toHaveLength(2);
    expect(before.notificationRows.length).toBeGreaterThan(0);

    await actAsOperator();
    expect(await json(await preview(c.itemId, HALF_SOLD))).toMatchObject({ data: { outcome: 'ownership_change' } });
    expect(await observe(a)).toEqual(before);
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD)).status).toBe(409);
    expect(await observe(a)).toEqual(before);
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);

    const after = await observe(a);
    // 所有權部以外的每一項都逐位元相同。物件詳情裡所有權部以外的部分也一樣
    const { roster: beforeRoster, ...beforeRest } = before;
    const { roster: afterRoster, ...afterRest } = after;
    expect(afterRest).toEqual(beforeRest);
    expect(JSON.stringify(afterRest)).toBe(JSON.stringify(beforeRest));
    // 王先生讀到最新核對過的遮罩名單：自己的列仍是第 1 列，列印日期是 null
    expect(afterRoster.status).toBe(200);
    expect(afterRoster.body.data.rows.map((r: { row_no: number; holder_masked: string; is_mine: boolean }) => [r.row_no, r.holder_masked, r.is_mine])).toEqual([
      [1, '王○明', true],
      [2, '陳○生', false],
    ]);
    expect(afterRoster.body.data.printed_on).toBeNull();
    expect(beforeRoster.body.data.printed_on).toBe('2026-11-20');
  });

  it('王先生讀到的所有權部不含誰交的、何時交的、陳先生的組織或節點 ID、陳先生的列印日期', async () => {
    const { a, c } = await brotherSold();
    const chenNode = (await asOrg(orgC, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.ownership_nodes')).rows))[0].id;
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);
    const seen = await observe(a);
    const text = JSON.stringify(seen.roster);
    for (const id of [orgC, chenNode, c.propertyId, c.itemId]) expect(text).not.toContain(id);
    expect(text).not.toContain('2026-11-26');
    expect(text).not.toMatch(ULID);
    for (const key of Object.keys(seen.roster.body.data)) expect(['ownership_type', 'printed_on', 'recorded', 'row_count', 'rows']).toContain(key);
    // 通知列表與稽核鏈沒有提到陳先生，也沒有新增任何一筆
    const full = JSON.stringify([seen.notifications, seen.notificationRows, seen.events]);
    for (const id of [orgC, chenNode, c.propertyId, c.itemId]) expect(full).not.toContain(id);
  });

  it('規則 2（加入）不影響王先生：他的所有權部回應在弟弟加入前後逐位元相同', async () => {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    expect((await decide(a.itemId, twoHalves(1))).status).toBe(200);
    const before = await observe(a);
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await decide(b.itemId, twoHalves(2, '2026-11-25'))).status).toBe(200);
    expect(await observe(a)).toEqual(before);
    expect(before.roster.body.data.printed_on).toBe('2026-11-20');
  });

  it('陳先生通過（規則 3）與陳先生單獨通過（規則 1），同樣的輸入：讀取面的回應逐位元相同', async () => {
    // 規則 3：王先生與弟弟在，陳先生買下弟弟的二分之一
    const { c } = await brotherSold();
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);
    const changed = await observe(c);

    // 規則 1：只有陳先生一個人，同樣的輸入，同樣通過
    await kit.reset();
    await kit.kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'C 組織', 'owner')`, [orgC]));
    const alone = await submitted(orgC);
    await actAsOperator();
    expect((await decide(alone.itemId, HALF_SOLD)).status).toBe(200);
    const baseline = await observe(alone);

    for (const key of Object.keys(baseline) as Array<keyof typeof baseline>) expect(shape(changed[key]), key).toEqual(shape(baseline[key]));
    // 確認比對有東西：站內通知一則、email 一封、所有權部兩列、列印日期是陳先生自己的
    expect(changed.notificationRows).toHaveLength(1);
    expect(changed.emailRows).toHaveLength(1);
    expect(changed.roster.body.data.rows.map((r: { holder_masked: string; is_mine: boolean }) => [r.holder_masked, r.is_mine])).toEqual([
      ['王○明', false],
      ['陳○生', true],
    ]);
    expect(changed.roster.body.data.printed_on).toBe('2026-11-26');
    expect(baseline.roster.body.data.printed_on).toBe('2026-11-26');
  });

  it('弟弟收到固定文字的站內通知，不提到任何人，也沒有 email。物件詳情與通知列表都不洩漏別人', async () => {
    const { b, c } = await brotherSold();
    const before = await observe(b);
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);
    const after = await observe(b);
    expect(after.notificationRows).toHaveLength(before.notificationRows.length + 1);
    expect(after.notificationRows.at(-1)).toEqual({
      kind: LAPSED_NOTIFICATION.kind,
      title: LAPSED_NOTIFICATION.title,
      body: LAPSED_NOTIFICATION.body,
      link_path: `/properties/${b.propertyId}`,
      read_at: null,
    });
    expect(after.emailRows).toEqual(before.emailRows);
    expect(after.notifications.body.data.items.map((n: { body: string }) => n.body)).toContain(LAPSED_NOTIFICATION.body);
    expect(LAPSED_NOTIFICATION.body).not.toMatch(/其他|另一|別人|別的|有人|已有|占用|取得|新的所有權人|共有|陳|王/);
    // 弟弟的物件不再有已核對的節點，所有權部讀不到
    expect(after.nodes.map((n) => n.status)).toEqual(['lapsed']);
    expect(after.roster.body.data?.rows ?? []).toEqual([]);
    // 回應與稽核事件都不含別人的組織、物件與審核項目的 ID
    const text = JSON.stringify(after);
    for (const id of [kit.kit.orgA, orgC, c.propertyId, c.itemId]) expect(text).not.toContain(id);
  });

  it('買下整間：王先生與弟弟都失效，各收到固定文字。陳先生讀到單獨所有', async () => {
    const { a, b, c } = await brotherSold();
    await actAsOperator();
    expect((await decide(c.itemId, ALL_SOLD, { confirm_ownership_change: true })).status).toBe(200);
    for (const party of [a, b]) {
      const seen = await observe(party);
      expect(seen.notificationRows.at(-1)).toMatchObject({ kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body });
      expect(seen.nodes.map((n) => n.status)).toEqual(['lapsed']);
    }
    const chen = await observe(c);
    expect(chen.roster.body.data.rows.map((r: { holder_masked: string; is_mine: boolean }) => [r.holder_masked, r.is_mine])).toEqual([['陳○生', true]]);
    expect(chen.roster.body.data.ownership_type).toBe('sole');
  });

  it('物件只有一筆已成立的，陳先生通過之後不再有個案', async () => {
    const { c } = await brotherSold();
    await actAsOperator();
    expect((await decide(c.itemId, HALF_SOLD, { confirm_ownership_change: true })).status).toBe(200);
    expect((await kit.kit.asOwner((db) => db.query(`SELECT 1 FROM registry.anchors WHERE established_at IS NOT NULL`))).rows).toHaveLength(1);
    expect((await kit.kit.asOwner((db) => db.query(`SELECT 1 FROM registry.ownership_conflicts`))).rows).toHaveLength(0);
  });
});
