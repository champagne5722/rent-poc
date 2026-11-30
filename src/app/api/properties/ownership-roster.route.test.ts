import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as deskDetail } from '@/app/api/desk/ownership/[id]/route';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { POST as deskPreview } from '@/app/api/desk/ownership/[id]/preview/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, nextAnchorKey } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { GET as getRoster } from './[id]/ownership-roster/route';
import { POST as postConsent } from './[id]/ownership/consent/route';
import { POST as postOwnership } from './[id]/ownership/route';
import { POST as postProperty } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-223 資料段：審核台帶所有權部核對，屋主在物件頁讀到共有的類型、人數、自己是哪一列。
// 主要 seam：route handler 直接呼叫，配 PGlite 與切換組織。資料庫函式本身的案例在 src/lib/pg/ownership-roster.test.ts。

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');

async function createProperty(key = nextAnchorKey(), name = '大安區溫馨兩房'): Promise<string> {
  const res = await postProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name, address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key } }),
    }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

async function consentAndUpload(id: string) {
  expect((await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }) }), ctx(id))).status).toBe(200);
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  expect((await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id))).status).toBe(201);
}

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
  return op;
}

const openItems = () =>
  kit.kit.asOwner(async (db) => (await db.query<{ id: string; payload: Record<string, any> }>(`SELECT id, payload FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' ORDER BY created_at`)).rows); // eslint-disable-line @typescript-eslint/no-explicit-any

const decide = (itemId: string, body: Record<string, unknown>) =>
  deskDecision(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ key_match: true, holder_match: true, reason: '謄本相符', ...body }) }), ctx(itemId));

const TWO_HALVES = {
  printed_on: '2026-11-20',
  ownership_type: 'common',
  rows: [
    { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
    { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2 },
  ],
};

const readRoster = (id: string) => getRoster(new NextRequest('http://localhost/x'), ctx(id));
const asOrg = <T>(orgId: string, fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: '00000000000000000000000004' }, fn);

/** A 建物件、交謄本，營運者帶所有權部核對。回傳物件 ID 與項目 ID。 */
async function verifyWithRoster(roster: unknown = TWO_HALVES, key = nextAnchorKey()) {
  const id = await createProperty(key);
  await consentAndUpload(id);
  const item = (await openItems()).find((i) => i.payload.claimant_org_id === kit.kit.orgA)!.id;
  await actAsOperator();
  const res = await decide(item, { roster });
  expect(res.status).toBe(200);
  expect((await json(res)).data).toEqual({ outcome: 'verified' });
  actAs(kit.kit.orgA);
  return { id, item };
}

describe('審核台：兩項都相符時必須帶所有權部', () => {
  it('沒帶：400，欄位是 roster，錯誤碼 roster_required，項目仍待處理', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    const res = await decide(itemId, { holder_masked: '王○明' });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'roster', code: 'roster_required' });
    expect((await openItems()).map((i) => i.id)).toEqual([itemId]);
  });

  it('不合格：400 帶錯誤碼與出錯的列（從 0 起），什麼都不寫', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    const bad = { ...TWO_HALVES, rows: [TWO_HALVES.rows[0], { holder_masked: 'A123456789', share_num: 1, share_den: 2 }] };
    const res = await decide(itemId, { roster: bad });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'roster', code: 'holder_masked_invalid', row_index: 1 });

    const sum = { ...TWO_HALVES, rows: [TWO_HALVES.rows[0], { holder_masked: '王○華', share_num: 1, share_den: 3 }] };
    expect(await json(await decide(itemId, { roster: sum }))).toMatchObject({ field: 'roster', code: 'shares_sum' });
    expect(await kit.kit.asOwner(async (db) => (await db.query('SELECT 1 FROM registry.ownership_rosters')).rows)).toEqual([]);
    expect((await openItems()).map((i) => i.id)).toEqual([itemId]);
  });

  it('holder_masked 與申請人那一列不同：400，欄位是 holderMasked', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    const res = await decide(itemId, { roster: TWO_HALVES, holder_masked: '王○華' });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'holderMasked', code: 'holder_masked_mismatch' });
  });

  it('holder_masked 可以不送，也可以送與申請人那一列相同的值', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    expect((await decide(itemId, { roster: TWO_HALVES, holder_masked: '王○明' })).status).toBe(200);
  });

  it('任一項不符：不要求所有權部，holder_masked 必填，不記錄所有權部', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    expect((await json(await decide(itemId, { key_match: false }))).error).toContain('登記名義人');
    expect((await json(await decide(itemId, { key_match: false, holder_masked: '王○明' }))).data).toEqual({ outcome: 'failed' });
    expect(await kit.kit.asOwner(async (db) => (await db.query('SELECT 1 FROM registry.ownership_rosters')).rows)).toEqual([]);
  });
});

describe('屋主讀取：GET /api/properties/[id]/ownership-roster', () => {
  it('分別共有，兩人各 1/2：類型、列印日期、共有人數、每一列、自己是哪一列', async () => {
    const { id } = await verifyWithRoster();
    const res = await readRoster(id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({
      ownership_type: 'common',
      printed_on: '2026-11-20',
      recorded: true,
      row_count: 2,
      rows: [
        { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
        { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
      ],
    });
  });

  it('回應沒有任何組織、節點、送件、營運者或物件以外的 ID', async () => {
    const { id, item } = await verifyWithRoster();
    const text = JSON.stringify(await json(await readRoster(id)));
    const nodeAndSub = await asOrg(kit.kit.orgA, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.ownership_nodes UNION SELECT id FROM org.ownership_submissions')).rows);
    expect(nodeAndSub).toHaveLength(2);
    const op = await kit.operatorAccount();
    for (const secret of [kit.kit.orgA, kit.kit.orgB, item, op.userId, ...nodeAndSub.map((r) => r.id)]) expect(text).not.toContain(secret);
  });

  it('單獨所有：一列 1/1，自己是那一列', async () => {
    const { id } = await verifyWithRoster({ printed_on: '2026-11-20', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] });
    expect((await json(await readRoster(id))).data).toMatchObject({ ownership_type: 'sole', row_count: 1, rows: [{ share_num: 1, share_den: 1, is_mine: true }] });
  });

  it('公同共有沒填比例：推定均等，share_presumed 為 true', async () => {
    const { id } = await verifyWithRoster({ printed_on: '2026-11-20', ownership_type: 'joint', rows: [{ holder_masked: '王○明', is_applicant: true }, { holder_masked: '王○華' }, { holder_masked: '王○珍' }] });
    const { data } = await json(await readRoster(id));
    expect(data.ownership_type).toBe('joint');
    expect(data.rows.map((r: Record<string, unknown>) => [r.share_num, r.share_den, r.share_presumed])).toEqual([[1, 3, true], [1, 3, true], [1, 3, true]]);
  });

  it('沒有所有權部的已核對物件：單獨所有，未記錄', async () => {
    const id = await createVerifiedProperty(kit.kit);
    expect((await json(await readRoster(id))).data).toEqual({
      ownership_type: 'sole',
      printed_on: null,
      recorded: false,
      row_count: 1,
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null }],
    });
  });

  it('還沒通過核對的物件、別的組織的物件、不存在的物件、格式錯誤的 ID：回應逐位元相同', async () => {
    const { id: verified } = await verifyWithRoster();
    const pending = await createProperty();
    await consentAndUpload(pending);
    const ghost = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const snapshot = async (id: string) => {
      const res = await readRoster(id);
      return { status: res.status, body: await res.text() };
    };
    const ownPending = await snapshot(pending);
    expect(ownPending.status).toBe(404);
    expect(ownPending).toEqual(await snapshot(ghost));
    expect(await snapshot('not-a-ulid')).toEqual(ownPending);

    actAs(kit.kit.orgB);
    expect(await snapshot(verified)).toEqual(ownPending);
    expect(await snapshot(pending)).toEqual(ownPending);
  });
});

describe('審核台詳情與稽核', () => {
  it('詳情帶出已記錄的所有權部，申請人那一列有標記，沒有任何 ID', async () => {
    const { item } = await verifyWithRoster();
    await actAsOperator();
    const detail = (await json(await deskDetail(new Request('http://localhost/x'), ctx(item)))).data;
    expect(detail.roster).toEqual({
      status: 'recorded',
      ownership_type: 'common',
      printed_on: '2026-11-20',
      rows: [
        { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_applicant: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
        { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_applicant: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
      ],
    });
  });

  it('還沒判定的項目沒有所有權部', async () => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    expect((await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)))).data.roster).toBeNull();
  });

  it('被個案擋住：詳情讀得到草稿，登錄的一方什麼都讀不到', async () => {
    const key = nextAnchorKey();
    await verifyWithRoster(TWO_HALVES, key);
    actAs(kit.kit.orgB);
    const b = await createProperty(key, 'B 的物件');
    await consentAndUpload(b);
    const bItem = (await openItems()).find((i) => i.payload.claimant_org_id === kit.kit.orgB)!.id;
    await actAsOperator();
    const held = await decide(bItem, { roster: { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ holder_masked: '李○安', is_applicant: true }] } });
    expect((await json(held)).data).toMatchObject({ outcome: 'held' });

    const detail = (await json(await deskDetail(new Request('http://localhost/x'), ctx(bItem)))).data;
    expect(detail.roster).toMatchObject({ status: 'draft', ownership_type: 'sole', rows: [{ holder_masked: '李○安', is_applicant: true }] });
    // 草稿沒有套用：B 讀不到，A 的所有權部不變
    actAs(kit.kit.orgB);
    expect((await readRoster(b)).status).toBe(404);
    actAs(kit.kit.orgA);
    expect((await json(await readRoster((await openOrVerifiedPropertyOf(kit.kit.orgA))))).data.rows).toHaveLength(2);
  });

  it('核對通過寫稽核事件 ownership.roster.record：只有類型、列數與列印日期，不放遮罩姓名', async () => {
    await verifyWithRoster();
    const events = await asOrg(kit.kit.orgA, async (tx) =>
      (await tx.query<{ actor_type: string; payload: Record<string, unknown> }>(`SELECT actor_type, payload FROM audit.events WHERE action = 'ownership.roster.record'`)).rows,
    );
    expect(events).toEqual([{ actor_type: 'operator', payload: { ownership_type: 'common', row_count: 2, printed_on: '2026-11-20' } }]);
    expect(JSON.stringify(events)).not.toContain('王');
  });
});

/** 組織在物件列表裡第一個物件的 ID（測試用）。 */
async function openOrVerifiedPropertyOf(orgId: string): Promise<string> {
  const rows = await asOrg(orgId, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties ORDER BY created_at LIMIT 1')).rows);
  return rows[0].id;
}

// ---------------------------------------------------------------------------
// MIL-237 資料段：登記日期、原因發生日期、登記原因

const WITH_REASON = {
  printed_on: '2026-11-20',
  ownership_type: 'common',
  rows: [
    { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true, registered_on: '2026-11-10', cause_occurred_on: '2026-10-20', registration_reason: '買賣' },
    { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, registered_on: '2025-03-04', cause_occurred_on: '2025-03-01', registration_reason: '其他', registration_reason_other: '法院和解' },
  ],
};

describe('MIL-237：核對時記錄登記日期、原因發生日期與登記原因', () => {
  it('帶三項核對：200。營運者在審核台讀得到每一列，屋主只讀得到自己那一列', async () => {
    const { id, item } = await verifyWithRoster(WITH_REASON);
    const { data } = await json(await readRoster(id));
    expect(data.rows).toEqual([
      { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_mine: true, registered_on: '2026-11-10', cause_occurred_on: '2026-10-20', registration_reason: '買賣', registration_reason_other: null },
      { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    ]);
    const text = JSON.stringify(data);
    for (const hidden of ['2025-03-04', '2025-03-01', '法院和解']) expect(text).not.toContain(hidden);

    await actAsOperator();
    const detail = (await json(await deskDetail(new Request('http://localhost/x'), ctx(item)))).data;
    expect(detail.roster.rows.map((r: Record<string, unknown>) => [r.row_no, r.registered_on, r.cause_occurred_on, r.registration_reason, r.registration_reason_other])).toEqual([
      [1, '2026-11-10', '2026-10-20', '買賣', null],
      [2, '2025-03-04', '2025-03-01', '其他', '法院和解'],
    ]);
  });

  it('舊的 body（沒有新欄位）照舊成功，回應的新欄位是 null', async () => {
    const { id, item } = await verifyWithRoster(TWO_HALVES);
    const rows = (await json(await readRoster(id))).data.rows;
    expect(rows.every((r: Record<string, unknown>) => r.registered_on === null && r.registration_reason === null && r.registration_reason_other === null)).toBe(true);
    await actAsOperator();
    const detail = (await json(await deskDetail(new Request('http://localhost/x'), ctx(item)))).data;
    expect(detail.roster.rows.every((r: Record<string, unknown>) => 'registered_on' in r && r.cause_occurred_on === null)).toBe(true);
  });

  it('別的組織讀不到：與沒有通過核對的物件逐位元相同', async () => {
    const { id } = await verifyWithRoster(WITH_REASON);
    actAs(kit.kit.orgB);
    const res = await readRoster(id);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toMatch(/2026-11-10|買賣/);
  });

  it.each([
    ['登記原因不在選單', { registration_reason: '買賣移轉' }, 'registration_reason_invalid'],
    ['登記原因不是其他卻填了文字', { registration_reason: '買賣', registration_reason_other: '法院和解' }, 'registration_reason_other_not_allowed'],
    ['其他的文字含證號', { registration_reason: '其他', registration_reason_other: 'A123456789' }, 'registration_reason_other_invalid'],
    ['登記日期晚於列印日期', { registered_on: '2026-11-21' }, 'registered_on_after_printed'],
    ['登記日期不是有效日期', { registered_on: '2026-02-30' }, 'registered_on_invalid'],
    ['原因發生日期晚於登記日期', { registered_on: '2026-11-10', cause_occurred_on: '2026-11-11' }, 'cause_on_after_registered'],
    ['沒有登記日期時，原因發生日期晚於列印日期', { cause_occurred_on: '2026-11-21' }, 'cause_on_after_printed'],
    ['原因發生日期格式錯誤', { cause_occurred_on: '115-11-10' }, 'cause_on_invalid'],
  ])('%s：400 帶錯誤碼與出錯的列，什麼都不寫，預覽也擋', async (_name, extra, code) => {
    const id = await createProperty();
    await consentAndUpload(id);
    const [{ id: itemId }] = await openItems();
    await actAsOperator();
    const bad = { ...TWO_HALVES, rows: [TWO_HALVES.rows[0], { ...TWO_HALVES.rows[1], ...extra }] };
    const res = await decide(itemId, { roster: bad });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body).toMatchObject({ field: 'roster', code, row_index: 1 });
    // 錯誤訊息不回顯使用者填的證號
    expect(JSON.stringify(body)).not.toContain('A123456789');
    const preview = await deskPreview(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ key_match: true, holder_match: true, roster: bad }) }), ctx(itemId));
    expect(preview.status).toBe(400);
    expect(await json(preview)).toMatchObject({ field: 'roster', code, row_index: 1 });
    expect(await kit.kit.asOwner(async (db) => (await db.query('SELECT 1 FROM registry.ownership_rosters')).rows)).toEqual([]);
    expect((await openItems()).map((i) => i.id)).toEqual([itemId]);
  });

  it('稽核事件 ownership.roster.record 沒有三項的值', async () => {
    await verifyWithRoster(WITH_REASON);
    const events = await asOrg(kit.kit.orgA, async (tx) =>
      (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'ownership.roster.record'`)).rows,
    );
    expect(events).toEqual([{ payload: { ownership_type: 'common', row_count: 2, printed_on: '2026-11-20' } }]);
  });
});
