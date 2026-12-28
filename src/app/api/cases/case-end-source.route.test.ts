import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { CASE_END_SOURCES } from '@/lib/case-end-source';
import { loadCaseListRows } from '@/lib/case-list/db-rows';
import { insertCaseMember } from '@/lib/case-store';
import { placeMovable } from '@/lib/movables/test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getCases } from './route';
import { GET as getCase } from './[id]/route';
import { POST as postStart } from './[id]/move-out/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';

// 結案時記下結束的來源（#1556，規格 #1553「結束的來源」）。
// 接縫是案件詳情（loadCaseDetailNext 與 GET /api/cases/[id]）、案件列表（GET /api/cases）與租賃單位履歷（GET /api/properties/[id]/case-history）的回應。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const PAST = new Date('2026-01-01T00:00:00.000Z');
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

type Kind = 'lease' | 'master_lease';

/** orgA 的案件，出租人是 actAs 的帳號，掛在一個租賃單位上（履歷要用）。租期 20 天後到期：到期前 30 天起才能以到期發起退租（#1603）。 */
async function seedCase(opts: { kind?: Kind; state?: string } = {}): Promise<{ caseId: string; propertyId: string }> {
  const propertyId = await createVerifiedProperty(kit);
  const placed = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => placeMovable(tx, propertyId, '冷氣'));
  const caseId = newUlid();
  const kind = opts.kind ?? 'lease';
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end, rental_unit_id)
       VALUES ($1, $2, $3, $4, $5, '某某路 3 樓', '2026-01-01', (now() AT TIME ZONE 'Asia/Taipei')::date + 20, $6)`,
      [caseId, kit.orgA, kind, opts.state ?? 'active', kind === 'lease' ? 'self_managed' : null, placed.rental_unit_id],
    );
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
  });
  return { caseId, propertyId };
}

/**
 * 發起退租、進結算中、記錄結算結案。
 * 不帶結束原因時是 #1603 之前發起退租的舊案件：現在的 route 一定要有原因，所以直接寫成當時的事件（endReason 是 null）。
 */
async function closeViaMoveOut(caseId: string, startBody?: unknown): Promise<void> {
  if (startBody === undefined) {
    await ownerSql(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', '{"endReason": null}'::jsonb, now())`,
      [newUlid(), kit.orgA, caseId],
    );
  } else {
    expect((await postStart(jsonReq('POST', startBody), ids(caseId))).status).toBe(200);
  }
  await ownerSql(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [caseId]);
  const res = await postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(caseId));
  expect(res.status, await res.clone().text()).toBe(201);
}

const EXPIRY = { endReason: 'expiry' };
const taipeiDay = (offset: number) => new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
/** 雙方同意提前終止（#1603：一方通知終止要登記終止通知，那條路的來源與依據在 case-termination-notice 的測試）。 */
const EARLY = { endReason: 'mutual_termination', terminationDate: taipeiDay(10), reason: '承租人工作調動', agreedOn: taipeiDay(0) };

const detailSource = async (caseId: string) => {
  const loaded = await loadCaseDetailNext(caseId);
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return (loaded.detail as { endSource?: unknown }).endSource;
};
const apiDetailSource = async (caseId: string) => (await json(await getCase(jsonReq('GET'), ids(caseId)))).data.case.endSource;
const listSource = async (caseId: string) => {
  const rows = (await json(await getCases(new NextRequest('http://localhost/api/cases')))).data as { id: string; endSource?: unknown }[];
  return rows.find((r) => r.id === caseId)?.endSource;
};
const historyOf = async (propertyId: string) => (await json(await getCaseHistory(jsonReq('GET'), ids(propertyId)))).data as { endReason: string }[];

describe('結案時記下結束的來源', () => {
  it('值有四種，名稱固定', () => {
    expect([...CASE_END_SOURCES]).toEqual(['expiry', 'early_termination', 'renewal', 'before_start_cancellation']);
  });

  it.each([
    ['到期', EXPIRY, 'expiry'],
    ['提前終止', EARLY, 'early_termination'],
  ])('%s退租結案：案件詳情與列表各回正確的來源', async (_label, body, expected) => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, body);
    expect(await detailSource(caseId)).toBe(expected);
    expect(await apiDetailSource(caseId)).toBe(expected);
    expect(await listSource(caseId)).toBe(expected);
  });

  it('結案事件的內容記下來源', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EARLY);
    const [row] = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [caseId])).rows);
    expect(row.payload.endSource).toBe('early_termination');
  });

  it('#1603 之前發起退租、沒有填原因的案件：來源是空值（不猜）', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId);
    expect(await detailSource(caseId)).toBeNull();
    expect(await apiDetailSource(caseId)).toBeNull();
    expect(await listSource(caseId)).toBeNull();
  });

  it('還沒結案的案件：來源是空值', async () => {
    const { caseId } = await seedCase();
    expect((await postStart(jsonReq('POST', EXPIRY), ids(caseId))).status).toBe(200);
    expect(await detailSource(caseId)).toBeNull();
    expect(await listSource(caseId)).toBeNull();
  });

  it('已經結案的舊案件照同一個規則回答：結案事件沒有來源時，取發起退租那一筆；兩邊都沒有時是空值', async () => {
    // 舊案件的樣子：結案事件的內容沒有來源。案件事件寫入後不能改，所以直接寫成這個形狀
    const legacyClosed = async (moveOut: Record<string, string> | null) => {
      const { caseId } = await seedCase({ state: 'active' });
      if (moveOut) {
        await ownerSql(
          `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
           VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4::jsonb, now() - interval '1 minute')`,
          [newUlid(), kit.orgA, caseId, JSON.stringify(moveOut)],
        );
      }
      await ownerSql(
        `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
         VALUES ($1, $2, $3, 'closed', 'settling', 'closed', '{"unsettledReason": null}'::jsonb, now())`,
        [newUlid(), kit.orgA, caseId],
      );
      await ownerSql(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
      return caseId;
    };
    const early = await legacyClosed({ endReason: 'early_termination', endReasonText: '原因' });
    expect(await detailSource(early)).toBe('early_termination');
    expect(await listSource(early)).toBe('early_termination');
    const expired = await legacyClosed({ endReason: 'expiry' });
    expect(await listSource(expired)).toBe('expiry');
    const unspecified = await legacyClosed({ endReason: '' });
    expect(await listSource(unspecified)).toBeNull();
    const none = await legacyClosed(null);
    expect(await detailSource(none)).toBeNull();
    expect(await listSource(none)).toBeNull();
  });
});

describe('租賃單位的履歷和案件的來源一致', () => {
  it.each([
    ['到期', EXPIRY, 'expiry'],
    ['提前終止', EARLY, 'early_termination'],
  ])('%s：履歷的結束原因等於案件的來源', async (_label, body, expected) => {
    const { caseId, propertyId } = await seedCase();
    await closeViaMoveOut(caseId, body);
    expect((await historyOf(propertyId)).map((h) => h.endReason)).toEqual([expected]);
    expect(await detailSource(caseId)).toBe(expected);
  });

  it('#1603 之前沒有填原因的案件：履歷維持 unspecified，案件的來源是空值', async () => {
    const { caseId, propertyId } = await seedCase();
    await closeViaMoveOut(caseId);
    expect((await historyOf(propertyId)).map((h) => h.endReason)).toEqual(['unspecified']);
  });

  it('來源是續約：履歷多一個值 renewal（由續約結案的那一張票寫入，這裡直接寫結案事件驗資料庫的對應）', async () => {
    const { caseId, propertyId } = await seedCase({ state: 'active' });
    await ownerSql(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
       VALUES ($1, $2, $3, 'closed', 'active', 'closed', '{"endSource":"renewal"}'::jsonb, now())`,
      [newUlid(), kit.orgA, caseId],
    );
    await ownerSql(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
    expect((await historyOf(propertyId)).map((h) => h.endReason)).toEqual(['renewal']);
    expect(await detailSource(caseId)).toBe('renewal');
    expect(await listSource(caseId)).toBe('renewal');
  });

  it('包租案件屋主記錄結束：履歷的結束原因仍是 owner_release，案件沒有來源', async () => {
    const { caseId, propertyId } = await seedCase({ kind: 'master_lease', state: 'active' });
    await ownerSql(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
       VALUES ($1, $2, $3, 'closed', 'active', 'closed', '{"via":"owner_release"}'::jsonb, now())`,
      [newUlid(), kit.orgA, caseId],
    );
    await ownerSql(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
    expect((await historyOf(propertyId)).map((h) => h.endReason)).toEqual(['owner_release']);
    expect(await listSource(caseId)).toBeNull();
  });
});

describe('別的組織讀不到結束的來源', () => {
  it('沒有關係的組織：列表沒有這件案件，詳情與不存在的案件逐位元相同', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EARLY);
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: newUlid(), role: 'admin', requestId: 't' });
    expect(await listSource(caseId)).toBeUndefined();
    const other = await getCase(jsonReq('GET'), ids(caseId));
    const missing = await getCase(jsonReq('GET'), ids(newUlid()));
    expect(other.status).toBe(missing.status);
    expect(await other.text()).toBe(await missing.text());
  });

  it('是成員、但案件由別的組織主辦：列表與詳情的來源是空值', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EARLY);
    // 同一位使用者在 orgB 的身分：他是這件案件的出租人成員，讀得到案件，讀不到來源
    actAs(kit.orgB);
    expect(await listSource(caseId)).toBeNull();
    expect(await apiDetailSource(caseId)).toBeNull();
    expect((await detailSource(caseId)) ?? null).toBeNull();
  });
});

describe('審查後補的三項（#1556）', () => {
  const asMemberInB = async <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, fn);

  it('/cases 列表頁的資料（loadCaseListRows）：主辦組織有來源，別組織的成員是空值', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EARLY);
    const host = (await inA((tx) => loadCaseListRows(tx, new Date()))).find((r) => r.id === caseId);
    expect(host?.endSource).toBe('early_termination');
    const member = (await asMemberInB((tx) => loadCaseListRows(tx, new Date()))).find((r) => r.id === caseId);
    expect(member, '成員讀得到案件').toBeDefined();
    expect(member?.endSource ?? null).toBeNull();
  });

  it('結案之後再寫狀態不變的事件：來源不變', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EXPIRY);
    for (const type of ['lessor_notified', 'input_rejected']) {
      await ownerSql(
        `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
         VALUES ($1, $2, $3, $4, 'closed', 'closed', '{}'::jsonb, now())`,
        [newUlid(), kit.orgA, caseId, type],
      );
    }
    expect(await detailSource(caseId)).toBe('expiry');
    expect(await listSource(caseId)).toBe('expiry');
  });

  it('別組織的成員讀到的事件內容沒有 endSource；主辦組織照舊有', async () => {
    const { caseId } = await seedCase();
    await closeViaMoveOut(caseId, EARLY);
    const closedPayload = async () => {
      const events = (await json(await getCase(jsonReq('GET'), ids(caseId)))).data.events as { type: string; payload: Record<string, unknown> }[];
      return events.find((e) => e.type === 'closed')?.payload;
    };
    expect(await closedPayload()).toMatchObject({ endSource: 'early_termination' });
    actAs(kit.orgB);
    const memberView = await closedPayload();
    expect(memberView).toBeDefined();
    expect(memberView).not.toHaveProperty('endSource');
  });
});
