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
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, actAsError } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { Unauthenticated } from '@/lib/request-context';
import type { OrgTx } from '@/lib/pg/with-tx';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-225 資料段一：預覽 route，以及弟弟加入同一筆物件時兩方看得到的回應（安全驗收：滲透測試）。
// 主要 seam：route handler 直接呼叫，配 PGlite 與切換組織。資料庫函式本身的案例在 src/lib/pg/ownership-join.test.ts。
//
// 甲組織是先通過核對的王先生（A），乙組織是弟弟（B）。兩邊登錄同一個建號，謄本寫兩人各二分之一。

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '21500', subNo: '' };
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) => new Request('http://localhost/x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: '00000000000000000000000004' }, fn);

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

const body = (applicant: number, over: Record<string, unknown> = {}) => ({ key_match: true, holder_match: true, reason: '謄本相符', roster: twoHalves(applicant), ...over });
const decide = (itemId: string, applicant: number, over: Record<string, unknown> = {}) => deskDecision(req(body(applicant, over)), ctx(itemId));
const preview = (itemId: string, applicant: number, over: Record<string, unknown> = {}) => deskPreview(req(body(applicant, over)), ctx(itemId));

/** 王先生先通過核對，所有權部是兩人各二分之一。 */
async function wangEstablished(): Promise<Party> {
  const a = await submitted(kit.kit.orgA);
  await actAsOperator();
  const res = await decide(a.itemId, 1);
  expect(res.status).toBe(200);
  expect((await json(res)).data).toEqual({ outcome: 'verified' });
  return a;
}

/** 一個組織從外面能觀察到的輸出：物件列表與詳情、所有權部、通知、申請列表，加上資料庫裡自己組織的通知、email 與稽核事件。 */
async function observe(party: Party) {
  actAs(party.orgId);
  const get = async (res: Response) => ({ status: res.status, body: await json(res) });
  const property = await get(await getOne(new NextRequest('http://localhost/x'), ctx(party.propertyId)));
  const list = await get(await getList(new NextRequest('http://localhost/api/properties')));
  const grouped = await get(await getList(new NextRequest('http://localhost/api/properties?group=object')));
  const roster = await get(await getRoster(new NextRequest('http://localhost/x'), ctx(party.propertyId)));
  const notifications = await get(await getNotifications(new NextRequest('http://localhost/api/notifications')));
  const registrations = await get(await getRegistrations());
  const rows = await asOrg(party.orgId, async (tx) => ({
    notificationRows: (await tx.query('SELECT kind, title, body, link_path, read_at FROM org.notifications ORDER BY id')).rows,
    emailRows: (await tx.query('SELECT kind, to_email, from_name, subject, body_text FROM org.notification_emails ORDER BY id')).rows,
    events: (await tx.query('SELECT actor_type, actor_id, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows,
    nodes: (await tx.query('SELECT id, anchor_id, status, key_match, holder_match, holder_masked FROM org.ownership_nodes ORDER BY created_at')).rows,
  }));
  return { property, list, grouped, roster, notifications, registrations, ...rows };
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

// 兩個查詢共用同一條連線，必須依序執行
async function writes(itemId: string, orgId: string) {
  const registry = await kit.kit.asOwner(async (db) =>
    (
      await db.query(
        `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.ownership_conflicts) AS conflicts,
                (SELECT count(*) FROM registry.ownership_roster_drafts) AS drafts, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
                (SELECT count(*) FROM registry.ownership_roster_links) AS links, (SELECT status FROM registry.review_items WHERE id = $1) AS item`,
        [itemId],
      )
    ).rows[0],
  );
  const own = await asOrg(orgId, async (tx) => ({
    events: (await tx.query<{ n: string }>('SELECT count(*) AS n FROM audit.events')).rows[0].n,
    nodes: (await tx.query('SELECT id, status FROM org.ownership_nodes ORDER BY id')).rows,
  }));
  return { registry, own };
}

describe('預覽 route：只有平台營運者，只讀', () => {
  it('沒登入 401，組織成員 403，不是 ULID 的 ID 404', async () => {
    const a = await submitted(kit.kit.orgA);
    actAsError(new Unauthenticated('未登入'));
    expect((await preview(a.itemId, 1)).status).toBe(401);
    actAs(kit.kit.orgA);
    expect((await preview(a.itemId, 1)).status).toBe(403);
    await actAsOperator();
    expect((await deskPreview(req(body(1)), ctx('不是-ULID'))).status).toBe(404);
  });

  it('項目不存在 404，已經判定過 409', async () => {
    const a = await wangEstablished();
    expect((await preview(a.itemId, 1)).status).toBe(409);
    await actAsOperator();
    expect((await preview('01ARZ3NDEKTSV4RRFFQ69G5FAV', 1)).status).toBe(404);
  });

  it('驗證與判定相同：兩項都相符時必須帶所有權部，不合格的所有權部回 400 與錯誤碼', async () => {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    const missing = await deskPreview(req({ key_match: true, holder_match: true, holder_masked: '王○明' }), ctx(a.itemId));
    expect(missing.status).toBe(400);
    expect(await json(missing)).toMatchObject({ field: 'roster', code: 'roster_required' });
    const bad = await deskPreview(req({ key_match: true, holder_match: true, roster: { ...twoHalves(1), rows: [twoHalves(1).rows[0], { ...twoHalves(1).rows[1], share_den: 3 }] } }), ctx(a.itemId));
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ field: 'roster', code: 'shares_sum' });
    const notBool = await deskPreview(req({ key_match: 'yes', holder_match: true }), ctx(a.itemId));
    expect(notBool.status).toBe(400);
    expect(await json(notBool)).toMatchObject({ field: 'keyMatch' });
  });

  it('沒有已成立的物件：establish。任一項不符：failed，不需要所有權部', async () => {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    expect(await json(await preview(a.itemId, 1))).toEqual({ data: { outcome: 'establish' } });
    const failed = await deskPreview(req({ key_match: true, holder_match: false, holder_masked: '王○明' }), ctx(a.itemId));
    expect(await json(failed)).toEqual({ data: { outcome: 'failed' } });
  });

  it('王先生已成立：弟弟的所有權部相同而且那一列沒人是 join，申請人的列已有人是 conflict，謄本不同而且較新是 ownership_change', async () => {
    await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect(await json(await preview(b.itemId, 2))).toEqual({ data: { outcome: 'join' } });
    expect(await json(await preview(b.itemId, 1))).toEqual({ data: { outcome: 'conflict' } });
    const newer = { printed_on: '2026-11-26', ownership_type: 'sole', rows: [{ holder_masked: '陳○生', is_applicant: true }] };
    expect(await json(await deskPreview(req({ key_match: true, holder_match: true, roster: newer }), ctx(b.itemId)))).toEqual({
      data: { outcome: 'ownership_change', lapsing_org_count: 1, active_case_count: 0 },
    });
    const older = { ...newer, printed_on: '2026-11-01' };
    expect(await json(await deskPreview(req({ key_match: true, holder_match: true, roster: older }), ctx(b.itemId)))).toEqual({ data: { outcome: 'conflict' } });
  });

  it('預覽什麼都不寫：判定、個案、草稿、已驗證的鍵、對應、項目狀態與登錄方的鏈都不變', async () => {
    await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    const before = await writes(b.itemId, kit.kit.orgB);
    await actAsOperator();
    for (const applicant of [1, 2]) await preview(b.itemId, applicant);
    await deskPreview(req({ key_match: true, holder_match: false, holder_masked: '王○明' }), ctx(b.itemId));
    expect(await writes(b.itemId, kit.kit.orgB)).toEqual(before);
  });

  it('項目已有未決的個案：held', async () => {
    await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await json(await decide(b.itemId, 1))).data.outcome).toBe('held');
    expect(await json(await preview(b.itemId, 2))).toEqual({ data: { outcome: 'held' } });
  });
});

describe('規則 2：弟弟按下通過就加入同一筆物件', () => {
  it('預覽是 join，通過回 verified，弟弟讀到的所有權部第 2 列是自己的', async () => {
    const a = await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect(await json(await preview(b.itemId, 2))).toEqual({ data: { outcome: 'join' } });
    const res = await decide(b.itemId, 2);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ outcome: 'verified' });
    expect((await observe(b)).roster.body.data.rows.map((r: { row_no: number; is_mine: boolean }) => [r.row_no, r.is_mine])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect((await observe(a)).roster.body.data.rows.map((r: { row_no: number; is_mine: boolean }) => [r.row_no, r.is_mine])).toEqual([
      [1, true],
      [2, false],
    ]);
    // 物件只有一筆已成立的，沒有個案
    expect((await kit.kit.asOwner(async (db) => (await db.query('SELECT 1 FROM registry.anchors WHERE established_at IS NOT NULL')).rows)).length).toBe(1);
    expect((await kit.kit.asOwner(async (db) => (await db.query('SELECT 1 FROM registry.ownership_conflicts')).rows)).length).toBe(0);
  });

  it('通過後再預覽、再判定：409，什麼都不再寫', async () => {
    await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await decide(b.itemId, 2)).status).toBe(200);
    expect((await preview(b.itemId, 2)).status).toBe(409);
    expect((await decide(b.itemId, 2)).status).toBe(409);
  });

  it('第三個組織的謄本不同而且列印日期比較舊：仍然走個案，回 held（較新的是規則 3，見 ownership-change.route.test.ts）', async () => {
    await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    const chen = { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ holder_masked: '陳○生', is_applicant: true }] };
    const res = await deskDecision(req({ key_match: true, holder_match: true, reason: '謄本相符', roster: chen }), ctx(b.itemId));
    expect((await json(res)).data.outcome).toBe('held');
  });

  it('既有的所有權部是單獨所有，弟弟的是兩人：內容不同而且列印日期相同，開個案', async () => {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    const sole = { printed_on: '2026-11-20', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] };
    expect((await deskDecision(req({ key_match: true, holder_match: true, reason: '相符', roster: sole }), ctx(a.itemId))).status).toBe(200);
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect(await json(await preview(b.itemId, 2))).toEqual({ data: { outcome: 'conflict' } });
  });
});

describe('不洩漏：弟弟加入前後（驗收：滲透測試）', () => {
  it('王先生的物件列表、物件詳情、所有權部、通知、申請列表、email 與稽核鏈，在弟弟登錄、預覽、通過前後逐位元相同', async () => {
    const a = await wangEstablished();
    const before = await observe(a);
    expect(before.roster.body.data.rows).toHaveLength(2);
    expect(before.notificationRows.length).toBeGreaterThan(0);

    const b = await submitted(kit.kit.orgB);
    expect(await observe(a)).toEqual(before);
    await actAsOperator();
    expect(await json(await preview(b.itemId, 2))).toEqual({ data: { outcome: 'join' } });
    expect(await observe(a)).toEqual(before);
    await actAsOperator();
    expect((await decide(b.itemId, 2)).status).toBe(200);

    const after = await observe(a);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });

  it('弟弟被個案擋住（不是加入）時，王先生的輸出同樣不變', async () => {
    const a = await wangEstablished();
    const before = await observe(a);
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await json(await decide(b.itemId, 1))).data.outcome).toBe('held');
    expect(await observe(a)).toEqual(before);
  });

  it('弟弟通過（規則 2）與弟弟單獨通過（規則 1），同樣的輸入：讀取面的回應逐位元相同', async () => {
    // 弟弟的謄本列印日期（11-25）與王先生的（11-20）不同。他讀到的必須是自己謄本的日期
    const brotherRoster = twoHalves(2, '2026-11-25');
    // 規則 2：王先生先通過，弟弟加入
    await wangEstablished();
    const brother = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await decide(brother.itemId, 2, { roster: brotherRoster })).status).toBe(200);
    const joined = await observe(brother);

    // 規則 1：只有弟弟一個人，同樣的輸入，同樣通過
    await kit.reset();
    const alone = await submitted(kit.kit.orgB);
    await actAsOperator();
    expect((await decide(alone.itemId, 2, { roster: brotherRoster })).status).toBe(200);
    const baseline = await observe(alone);

    // 物件列表、詳情（階段、單位、所有權的區塊）、分組列表、所有權部、登錄申請列表、通知列表、email、稽核事件、節點，全部相同
    expect(shape(joined)).toEqual(shape(baseline));
    for (const key of Object.keys(baseline) as Array<keyof typeof baseline>) expect(shape(joined[key]), key).toEqual(shape(baseline[key]));
    // 確認比對有東西：站內通知一則、email 一封、所有權部兩列、列印日期是弟弟自己的
    expect(joined.notificationRows).toHaveLength(1);
    expect(joined.emailRows).toHaveLength(1);
    expect(joined.notificationRows).toEqual(baseline.notificationRows.map((r) => ({ ...r, link_path: expect.any(String) })));
    expect(joined.emailRows).toEqual(baseline.emailRows);
    expect(joined.roster.body.data.rows).toHaveLength(2);
    expect(joined.roster.body.data.printed_on).toBe('2026-11-25');
    expect(baseline.roster.body.data.printed_on).toBe('2026-11-25');
    expect(joined.property.body.data.stage).toBe(baseline.property.body.data.stage);
  });

  it('任何新的回應都不含另一方的組織、節點、物件 ID', async () => {
    const a = await wangEstablished();
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    const previewed = await json(await preview(b.itemId, 2));
    await decide(b.itemId, 2);
    const seenByB = await observe(b);
    const seenByA = await observe(a);
    expect(JSON.stringify(previewed)).not.toMatch(ULID);
    const idsOfA = [kit.kit.orgA, a.propertyId, a.itemId];
    const idsOfB = [kit.kit.orgB, b.propertyId, b.itemId];
    for (const id of idsOfA) expect(JSON.stringify([seenByB.roster, seenByB.notifications, seenByB.notificationRows, seenByB.emailRows])).not.toContain(id);
    for (const id of idsOfB) expect(JSON.stringify(seenByA)).not.toContain(id);
  });
});
